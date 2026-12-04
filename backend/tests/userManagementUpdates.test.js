import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import bcrypt from 'bcryptjs';
import http from 'http';
import app from '../server.js';
import { supabase } from '../config/supabase';

function testRequest(method, path, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = server.address().port;
      const payload = body ? JSON.stringify(body) : null;

      const req = http.request({
        hostname: 'localhost',
        port,
        path,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers
        }
      }, (res) => {
        let resBody = '';
        res.on('data', chunk => { resBody += chunk; });
        res.on('end', () => {
          server.close();
          try {
            resolve({ status: res.statusCode, data: JSON.parse(resBody || '{}') });
          } catch {
            resolve({ status: res.statusCode, text: resBody });
          }
        });
      });

      req.on('error', (err) => {
        server.close();
        reject(err);
      });

      if (payload) req.write(payload);
      req.end();
    });
  });
}

describe('User Management: Bulk Approve Pending & Edit Officer/Password', () => {
  const adminHeaders = {
    'x-user-id': 'demo-admin-id',
    'x-user-role': 'registrar_admin',
    'x-user-name': 'System Administrator'
  };

  const staffHeaders = {
    'x-user-id': 'demo-staff-id',
    'x-user-role': 'registrar_staff',
    'x-user-name': 'Maria Santos'
  };

  const ts = Date.now().toString().slice(-6);
  const testStaffId = `staff-edit-test-${ts}`;
  const testStaffUsername = `editstaff_${ts}`;
  const testStaffEmail = `${testStaffUsername}@gct.edu.ph`;

  const testAdminId = `admin-edit-test-${ts}`;
  const testAdminUsername = `editadmin_${ts}`;
  const testAdminEmail = `${testAdminUsername}@gct.edu.ph`;

  const pendingStudent1 = `GCT-BULK1-${ts}`;
  const pendingStudent2 = `GCT-BULK2-${ts}`;

  beforeAll(async () => {
    const initialHash = await bcrypt.hash('InitialPass123!', 10);

    await supabase.from('accounts').insert([
      {
        id: testStaffId,
        username: testStaffUsername,
        password_hash: initialHash,
        role: 'registrar_staff',
        status: 'approved'
      },
      {
        id: testAdminId,
        username: testAdminUsername,
        password_hash: initialHash,
        role: 'registrar_admin',
        status: 'approved'
      }
    ]);

    await supabase.from('profiles').insert([
      {
        id: testStaffId,
        email: testStaffEmail,
        full_name: 'Editable Staff User',
        role: 'registrar_staff',
        approval_status: 'approved'
      },
      {
        id: testAdminId,
        email: testAdminEmail,
        full_name: 'Editable Admin User',
        role: 'registrar_admin',
        approval_status: 'approved'
      }
    ]);

    await supabase.from('students').insert([
      {
        id: `s-${pendingStudent1}`,
        student_id: pendingStudent1,
        full_name: 'Bulk Test Student One',
        email: `${pendingStudent1.toLowerCase()}@student.gct.edu.ph`,
        program: 'BSIT',
        year_level: 1,
        verified: false,
        status: 'pending'
      },
      {
        id: `s-${pendingStudent2}`,
        student_id: pendingStudent2,
        full_name: 'Bulk Test Student Two',
        email: `${pendingStudent2.toLowerCase()}@student.gct.edu.ph`,
        program: 'BSCS',
        year_level: 1,
        verified: false,
        status: 'pending'
      }
    ]);

    await supabase.from('accounts').insert([
      {
        id: `acc-${pendingStudent1}`,
        student_id: pendingStudent1,
        username: pendingStudent1,
        password_hash: initialHash,
        role: 'student',
        status: 'pending'
      },
      {
        id: `acc-${pendingStudent2}`,
        student_id: pendingStudent2,
        username: pendingStudent2,
        password_hash: initialHash,
        role: 'student',
        status: 'pending'
      }
    ]);

    await supabase.from('profiles').insert([
      {
        id: `acc-${pendingStudent1}`,
        email: `${pendingStudent1.toLowerCase()}@student.gct.edu.ph`,
        full_name: 'Bulk Test Student One',
        role: 'student',
        approval_status: 'pending'
      },
      {
        id: `acc-${pendingStudent2}`,
        email: `${pendingStudent2.toLowerCase()}@student.gct.edu.ph`,
        full_name: 'Bulk Test Student Two',
        role: 'student',
        approval_status: 'pending'
      }
    ]);
  });

  afterAll(async () => {
    await supabase.from('accounts').delete().in('id', [
      testStaffId,
      testAdminId,
      `acc-${pendingStudent1}`,
      `acc-${pendingStudent2}`
    ]);
    await supabase.from('profiles').delete().in('id', [
      testStaffId,
      testAdminId,
      `acc-${pendingStudent1}`,
      `acc-${pendingStudent2}`
    ]);
    await supabase.from('students').delete().in('student_id', [pendingStudent1, pendingStudent2]);
  });

  it('rejects short passwords (< 6 chars) when editing a registrar officer', async () => {
    const res = await testRequest('PUT', `/api/staff/${testStaffId}`, adminHeaders, {
      full_name: 'Editable Staff User',
      password: '123'
    });
    expect(res.status).toBe(400);
    expect(res.data.error).toContain('at least 6 characters');
  });

  it('blocks registrar_staff from editing registrar officer passwords (RBAC)', async () => {
    const res = await testRequest('PUT', `/api/staff/${testStaffId}`, staffHeaders, {
      password: 'NewSecurePass123!'
    });
    expect(res.status).toBe(403);
  });

  it('allows registrar_admin to edit staff profile and rotate password', async () => {
    const newPassword = 'UpdatedStaffPass2026!';
    const res = await testRequest('PUT', `/api/staff/${testStaffId}`, adminHeaders, {
      full_name: 'Updated Staff Name',
      email: `updated_${testStaffEmail}`,
      password: newPassword
    });

    expect(res.status).toBe(200);
    expect(res.data.passwordChanged).toBe(true);
    expect(res.data.account.name).toBe('Updated Staff Name');

    const { data: accRows } = await supabase
      .from('accounts')
      .select('password_hash')
      .eq('id', testStaffId)
      .limit(1);

    expect(accRows?.length).toBe(1);
    const matches = await bcrypt.compare(newPassword, accRows[0].password_hash);
    expect(matches).toBe(true);
  });

  it('allows registrar_admin to rotate password on an admin account', async () => {
    const newAdminPassword = 'UpdatedAdminPass2026!';
    const res = await testRequest('PUT', `/api/staff/${testAdminId}`, adminHeaders, {
      full_name: 'Updated Admin Name',
      password: newAdminPassword
    });

    expect(res.status).toBe(200);
    expect(res.data.passwordChanged).toBe(true);
    expect(res.data.account.role).toBe('registrar_admin');

    const { data: accRows } = await supabase
      .from('accounts')
      .select('password_hash')
      .eq('id', testAdminId)
      .limit(1);

    const matches = await bcrypt.compare(newAdminPassword, accRows[0].password_hash);
    expect(matches).toBe(true);
  });

  it('approves all specified pending students in one request via /api/students/approve-all', async () => {
    const res = await testRequest('PUT', '/api/students/approve-all', adminHeaders, {
      student_ids: [pendingStudent1, pendingStudent2]
    });

    expect(res.status).toBe(200);
    expect(res.data.approvedCount).toBe(2);
    expect(res.data.failedCount).toBe(0);

    const { data: studentRows } = await supabase
      .from('students')
      .select('student_id, verified, status')
      .in('student_id', [pendingStudent1, pendingStudent2]);

    expect(studentRows?.length).toBe(2);
    studentRows.forEach(s => {
      expect(s.verified).toBe(true);
      expect(s.status).toBe('approved');
    });

    const { data: accRows } = await supabase
      .from('accounts')
      .select('student_id, status')
      .in('student_id', [pendingStudent1, pendingStudent2]);

    expect(accRows?.length).toBe(2);
    accRows.forEach(a => {
      expect(a.status).toBe('approved');
    });
  }, 20000);
});
