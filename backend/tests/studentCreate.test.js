import { describe, it, expect, vi, beforeEach } from 'vitest';

describe('createStudent controller non-null id handling', () => {
  let upsertedPayloads;

  beforeEach(() => {
    upsertedPayloads = [];
    vi.resetModules();

    const supaPath = require.resolve('../config/supabase');
    const mockSupabase = {
      from: (table) => ({
        select: () => ({
          eq: () => ({ limit: async () => ({ data: [], error: null }) }),
          or: () => ({ limit: async () => ({ data: [], error: null }) })
        }),
        upsert: (rows) => {
          upsertedPayloads.push({ table, rows });
          return {
            select: () => ({
              single: async () => ({ data: rows[0], error: null })
            }),
            then: (resolve) => resolve({ data: rows, error: null })
          };
        }
      })
    };

    require.cache[supaPath] = {
      id: supaPath,
      filename: supaPath,
      loaded: true,
      exports: { supabase: mockSupabase }
    };
  });

  it('supplies non-null id when inserting a new student into students and accounts', async () => {
    const { createStudent } = require('../controllers/studentController');
    let statusCode = 200;
    let body = null;
    const req = {
      body: {
        student_id: '14001',
        full_name: 'Dela Cruz, Juan',
        program: 'BSIT',
        year_level: 1
      }
    };
    const res = {
      status(code) { statusCode = code; return this; },
      json(data) { body = data; return this; }
    };

    await createStudent(req, res);

    expect(statusCode).toBe(201);
    const studentUpsert = upsertedPayloads.find(p => p.table === 'students');
    const accountUpsert = upsertedPayloads.find(p => p.table === 'accounts');
    expect(studentUpsert).toBeDefined();
    expect(studentUpsert.rows[0].id).toBe('student-14001');
    expect(studentUpsert.rows[0].student_id).toBe('14001');
    expect(accountUpsert).toBeDefined();
    expect(accountUpsert.rows[0].id).toBe('acc-14001');
    expect(body.student.id).toBe('student-14001');
  });
});
