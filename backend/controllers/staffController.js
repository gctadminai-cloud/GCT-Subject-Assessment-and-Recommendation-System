const bcrypt = require('bcryptjs');
const { supabase } = require('../config/supabase');

async function getStaffAccounts(req, res) {
  try {
    const { data: staffAccounts, error: aErr } = await supabase
      .from('accounts')
      .select('*')
      .or('role.eq.registrar_staff,role.eq.registrar_admin')
      .order('created_at', { ascending: false });

    const { data: staffProfiles } = await supabase
      .from('profiles')
      .select('*')
      .or('role.eq.registrar_staff,role.eq.registrar_admin');

    const profileMap = new Map();
    (staffProfiles || []).forEach(p => {
      if (p.id) profileMap.set(p.id, p);
      if (p.email) profileMap.set(p.email.toLowerCase(), p);
    });

    const combined = (staffAccounts || []).map(a => {
      const email = a.username.includes('@') ? a.username : `${a.username}@gct.edu.ph`;
      const prof = profileMap.get(a.id) || profileMap.get(email.toLowerCase());
      return {
        id: a.id,
        username: a.username,
        email: prof?.email || email,
        name: prof?.full_name || (a.role === 'registrar_admin' ? 'System Administrator' : a.username),
        role: a.role,
        status: a.status === 'approved' || a.status === 'active' ? 'active' : 'inactive',
        created_at: a.created_at
      };
    });

    res.json(combined);
  } catch (error) {
    console.error('Get Staff Accounts Error:', error);
    res.status(500).json({ error: error.message });
  }
}

async function createStaffAccount(req, res) {
  try {
    const { username, password, email, full_name, name, role } = req.body;
    const staffName = (full_name || name || '').trim();

    if (!staffName) {
      return res.status(400).json({ error: 'Full name is required' });
    }

    const cleanUsername = (username || (email ? email.split('@')[0] : '')).trim().toLowerCase();
    if (!cleanUsername) {
      return res.status(400).json({ error: 'Username is required' });
    }

    const rawPassword = (password || '').trim();
    if (!rawPassword) {
      return res.status(400).json({ error: 'Password is required' });
    }

    const staffEmail = (email || `${cleanUsername}@gct.edu.ph`).trim().toLowerCase();
    const assignedRole = (role === 'registrar_admin') ? 'registrar_admin' : 'registrar_staff';

    // 1. Check if username already exists in accounts table
    const { data: existingAccounts } = await supabase
      .from('accounts')
      .select('id, username')
      .or(`username.ilike.${cleanUsername},student_id.ilike.${cleanUsername}`)
      .limit(1);

    if (existingAccounts && existingAccounts.length > 0) {
      return res.status(400).json({
        error: `Username '${cleanUsername}' is already taken. Please choose a different username.`
      });
    }

    const password_hash = await bcrypt.hash(rawPassword, 10);
    const staffId = require('crypto').randomUUID();
    const now = new Date().toISOString();

    // 2. Insert into accounts table
    const { error: accErr } = await supabase
      .from('accounts')
      .upsert([{
        id: staffId,
        username: cleanUsername,
        password_hash: password_hash,
        role: assignedRole,
        status: 'approved',
        created_at: now
      }], { onConflict: 'username' });

    if (accErr) throw accErr;

    // 3. Insert into profiles table with matching ID and email
    await supabase
      .from('profiles')
      .upsert([{
        id: staffId,
        email: staffEmail,
        role: assignedRole,
        full_name: staffName,
        approval_status: 'approved',
        created_at: now
      }], { onConflict: 'email' });

    res.status(201).json({
      message: 'New Registrar staff account provisioned successfully!',
      account: {
        id: staffId,
        username: cleanUsername,
        email: staffEmail,
        name: staffName,
        role: assignedRole,
        status: 'active'
      }
    });
  } catch (error) {
    console.error('Create Staff Account Error:', error);
    res.status(500).json({ error: error.message });
  }
}

async function updateStaffAccount(req, res) {
  try {
    const { id } = req.params;
    const { full_name, name, username, email, role, password, newPassword } = req.body;

    const { data: accRows, error: findErr } = await supabase
      .from('accounts')
      .select('*')
      .or(`id.eq.${id},username.eq.${id}`)
      .in('role', ['registrar_staff', 'registrar_admin'])
      .limit(1);

    if (findErr) throw findErr;
    const accountRow = accRows?.[0];
    if (!accountRow) {
      return res.status(404).json({ error: 'Registrar officer account not found.' });
    }

    const oldUsername = accountRow.username;
    const oldEmail = oldUsername.includes('@') ? oldUsername : `${oldUsername}@gct.edu.ph`;

    const accountUpdates = {};
    const profileUpdates = {};

    const trimmedName = (full_name ?? name);
    if (trimmedName !== undefined) {
      const cleanName = String(trimmedName).trim();
      if (!cleanName) {
        return res.status(400).json({ error: 'Full name cannot be empty.' });
      }
      profileUpdates.full_name = cleanName;
    }

    let nextUsername = oldUsername;
    if (username !== undefined) {
      const cleanUsername = String(username).trim().toLowerCase();
      if (!cleanUsername) {
        return res.status(400).json({ error: 'Username cannot be empty.' });
      }
      if (cleanUsername !== oldUsername.toLowerCase()) {
        const { data: conflict } = await supabase
          .from('accounts')
          .select('id, username')
          .or(`username.ilike.${cleanUsername},student_id.ilike.${cleanUsername}`)
          .neq('id', accountRow.id)
          .limit(1);

        if (conflict && conflict.length > 0) {
          return res.status(400).json({
            error: `Username '${cleanUsername}' is already taken. Please choose a different username.`
          });
        }
        accountUpdates.username = cleanUsername;
        nextUsername = cleanUsername;
      }
    }

    if (email !== undefined) {
      const cleanEmail = String(email).trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        return res.status(400).json({ error: 'Please provide a valid email address.' });
      }
      profileUpdates.email = cleanEmail;
    }

    const isPrimaryAdmin =
      accountRow.id === 'acc-admin-main' ||
      oldUsername.toLowerCase() === 'admin' ||
      oldUsername.toLowerCase() === 'registrar_admin';

    if (role !== undefined) {
      const normalizedRole = role === 'registrar_admin' ? 'registrar_admin' : 'registrar_staff';
      if (normalizedRole !== accountRow.role) {
        if (isPrimaryAdmin || (req.user?.id && req.user.id === accountRow.id && normalizedRole !== 'registrar_admin')) {
          return res.status(400).json({
            error: 'Cannot change the role of the primary System Administrator or your own active administrator account.'
          });
        }
        accountUpdates.role = normalizedRole;
        profileUpdates.role = normalizedRole;
      }
    }

    const rawPassword = password !== undefined ? password : newPassword;
    let passwordChanged = false;
    if (rawPassword !== undefined && String(rawPassword).trim() !== '') {
      const cleanPassword = String(rawPassword).trim();
      if (cleanPassword.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
      }
      const passwordHash = await bcrypt.hash(cleanPassword, 10);
      accountUpdates.password_hash = passwordHash;
      passwordChanged = true;
    }

    if (Object.keys(accountUpdates).length === 0 && Object.keys(profileUpdates).length === 0) {
      return res.status(400).json({ error: 'No changes provided to update.' });
    }

    if (Object.keys(accountUpdates).length > 0) {
      const { error: updateAccErr } = await supabase
        .from('accounts')
        .update(accountUpdates)
        .eq('id', accountRow.id);
      if (updateAccErr) throw updateAccErr;
    }

    // Find existing profile by id or email
    const { data: existingProfiles } = await supabase
      .from('profiles')
      .select('*')
      .or(`id.eq.${accountRow.id},email.ilike.${oldEmail}`)
      .limit(1);

    const existingProfile = existingProfiles?.[0] || null;
    if (existingProfile) {
      if (Object.keys(profileUpdates).length > 0) {
        const { error: updateProfErr } = await supabase
          .from('profiles')
          .update(profileUpdates)
          .eq('id', existingProfile.id);
        if (updateProfErr) throw updateProfErr;
      }
    } else {
      await supabase.from('profiles').upsert([{
        id: accountRow.id,
        email: profileUpdates.email || (nextUsername.includes('@') ? nextUsername : `${nextUsername}@gct.edu.ph`),
        role: accountUpdates.role || accountRow.role,
        full_name: profileUpdates.full_name || (accountRow.role === 'registrar_admin' ? 'System Administrator' : nextUsername),
        approval_status: 'approved',
        created_at: accountRow.created_at || new Date().toISOString()
      }], { onConflict: 'id' });
    }

    res.json({
      message: passwordChanged
        ? 'Registrar officer account and password updated successfully.'
        : 'Registrar officer account updated successfully.',
      passwordChanged,
      account: {
        id: accountRow.id,
        username: nextUsername,
        email: profileUpdates.email || existingProfile?.email || oldEmail,
        name: profileUpdates.full_name || existingProfile?.full_name || nextUsername,
        role: accountUpdates.role || accountRow.role,
        status: accountRow.status === 'approved' || accountRow.status === 'active' ? 'active' : 'inactive'
      }
    });
  } catch (error) {
    console.error('Update Staff Account Error:', error);
    res.status(500).json({ error: error.message });
  }
}

async function updateStaffStatus(req, res) {
  try {
    const { id } = req.params;
    const { status } = req.body; // 'active' or 'inactive'

    // Prevent deactivating the System Administrator account
    const { data: acc } = await supabase
      .from('accounts')
      .select('id, username, role')
      .or(`id.eq.${id},username.eq.${id}`)
      .limit(1);

    const accountRow = acc?.[0];
    if (accountRow && (accountRow.role === 'registrar_admin' || accountRow.username === 'admin') && status === 'inactive') {
      return res.status(400).json({ error: 'System Administrator account cannot be deactivated.' });
    }

    const dbStatus = (status === 'active' || status === 'approved') ? 'approved' : 'inactive';

    await supabase
      .from('accounts')
      .update({ status: dbStatus })
      .or(`id.eq.${id},username.eq.${id}`);

    res.json({ message: `Staff status updated to ${status}` });
  } catch (error) {
    console.error('Update Staff Status Error:', error);
    res.status(500).json({ error: error.message });
  }
}

async function deleteStaffAccount(req, res) {
  try {
    const { id } = req.params;
    if (!id) {
      return res.status(400).json({ error: 'Staff ID is required for deletion.' });
    }

    const lowerId = String(id).toLowerCase().trim();
    if (lowerId === 'admin' || lowerId === 'registrar_admin') {
      return res.status(400).json({ error: 'System Administrator account cannot be deleted.' });
    }

    const { data: acc } = await supabase
      .from('accounts')
      .select('*')
      .or(`id.eq.${id},username.eq.${id}`)
      .limit(1);

    const accountRow = acc?.[0];
    if (accountRow && (accountRow.role === 'registrar_admin' || accountRow.username === 'admin' || accountRow.username === 'registrar_admin')) {
      return res.status(400).json({ error: 'System Administrator account cannot be deleted.' });
    }

    if (accountRow) {
      const email = accountRow.username.includes('@') ? accountRow.username : `${accountRow.username}@gct.edu.ph`;
      // Delete associated profile by id or email
      await supabase
        .from('profiles')
        .delete()
        .or(`id.eq.${accountRow.id},id.eq.${id},email.eq.${email},email.ilike.${accountRow.username}@%`);

      // Delete from accounts
      await supabase
        .from('accounts')
        .delete()
        .or(`id.eq.${id},username.eq.${id},id.eq.${accountRow.id}`);
    } else {
      await supabase.from('accounts').delete().or(`id.eq.${id},username.eq.${id}`);
      await supabase.from('profiles').delete().or(`id.eq.${id},email.ilike.${id}@%`);
    }

    res.json({ message: 'Staff account deleted successfully from Supabase' });
  } catch (error) {
    console.error('Delete Staff Error:', error);
    res.status(500).json({ error: error.message });
  }
}

module.exports = {
  getStaffAccounts,
  createStaffAccount,
  updateStaffAccount,
  updateStaffStatus,
  deleteStaffAccount
};
