import { describe, it, expect } from 'vitest';
const {
  queryChatbot,
  isTagalogQuery,
  hasRecordForAcademicTerm,
  isEnrollmentEligibilityQuery,
  buildEnrollmentEligibilityResponse
} = require('../controllers/chatbotController');

describe('Enrollment eligibility term checks', () => {
  const activeTerm = { academicYear: '2026-2027', semester: '2' };

  it('recognizes Tagalog questions about enrolling in the next year', () => {
    expect(isEnrollmentEligibilityQuery('Applicable naba akong mag enroll for 3rd year?')).toBe(true);
    expect(isTagalogQuery('Applicable naba akong mag enroll for 3rd year?')).toBe(true);
    expect(isEnrollmentEligibilityQuery('Ano ang schedule ng enrollment?')).toBe(false);
  });

  it('does not treat previous-semester grades as completion of the active semester', () => {
    const records = [{ term: '2026-2027 First Sem', status: 'passed' }];
    expect(hasRecordForAcademicTerm(records, activeTerm.academicYear, activeTerm.semester)).toBe(false);

    const answer = buildEnrollmentEligibilityResponse(
      'Applicable naba akong mag enroll for 3rd year?',
      { year_level: 2 },
      records,
      activeTerm,
      true
    );
    expect(answer).toContain('Hindi pa makukumpirma');
    expect(answer).toContain('2026-2027 2nd semester');
    expect(answer).toContain('wala pang grade record');
    expect(answer).toContain('2026-2027 First Sem');
  });

  it('still requires Registrar confirmation when current-semester grades exist', () => {
    const records = [{ term: '2026-2027 Second Sem', status: 'passed' }];
    expect(hasRecordForAcademicTerm(records, activeTerm.academicYear, activeTerm.semester)).toBe(true);

    const answer = buildEnrollmentEligibilityResponse(
      'Pwede na ba akong mag-enroll sa 3rd year?',
      { year_level: 2 },
      records,
      activeTerm,
      true
    );
    expect(answer).toContain('hindi pa rin sapat');
    expect(answer).toContain('Ipa-verify');
  });
});

function createMockRes() {
  return {
    statusCode: 200,
    data: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.data = payload;
      return this;
    }
  };
}

describe('GCT AI Chatbot Role-Based Access Control & Record Generation', { timeout: 25000 }, () => {
  it('Guest: blocks confidential student inquiries with login-required warning', async () => {
    const req = {
      body: { query: 'Show me grades of student 10526' },
      user: { id: 'guest', role: 'guest', full_name: 'Visitor' }
    };
    const res = createMockRes();
    await queryChatbot(req, res);

    expect(res.data.response).toContain('Access Restricted');
    expect(res.data.response).toContain('Login Required');
    expect(res.data.file_export).toBeNull();
    expect(res.data.student_action).toBeNull();
  });

  it('Guest: allows general admissions and registration questions', async () => {
    const req = {
      body: { query: 'How do I create a student account?' },
      user: { id: 'guest', role: 'guest', full_name: 'Visitor' }
    };
    const res = createMockRes();
    await queryChatbot(req, res);

    expect(res.data.response).toContain('Create Student Account');
    expect(res.data.file_export).toBeNull();
  });

  it('Student: denies querying records of another student', async () => {
    const req = {
      body: { query: 'Can I see the grades of 10526?' },
      user: { id: '10094', student_id: '10094', role: 'student', full_name: 'CYRA MAE ABAYON' }
    };
    const res = createMockRes();
    await queryChatbot(req, res);

    expect(res.data.response).toContain('Access Denied');
    expect(res.data.response).toContain('Privacy Protection');
    expect(res.data.file_export).toBeNull();
  });

  it('Student: provides own standing and downloadable CSV', async () => {
    const req = {
      body: { query: 'What is my GWA and standing?' },
      user: { id: '10526', student_id: '10526', role: 'student', full_name: 'CHIN-CHIN ABAYON' }
    };
    const res = createMockRes();
    await queryChatbot(req, res);

    expect(res.data.response.toLowerCase()).toContain('chin-chin abayon');
    expect(res.data.file_export).not.toBeNull();
    expect(res.data.file_export.filename).toContain('10526');
  });

  it('Admin/Staff: retrieves specific student record with CSV and action links', async () => {
    const req = {
      body: { query: 'Record of 10094' },
      user: { id: 'admin-1', role: 'registrar_admin', full_name: 'System Administrator' }
    };
    const res = createMockRes();
    await queryChatbot(req, res);

    expect(res.data.response).toContain('10094');
    expect(res.data.file_export).not.toBeNull();
    expect(res.data.file_export.filename).toBe('10094_Academic_Record.csv');
    expect(res.data.student_action).not.toBeNull();
    expect(res.data.student_action.student_id).toBe('10094');
  });

  it('Admin/Staff: generates Microsoft Word document (.doc) when Word format is requested', async () => {
    const req = {
      body: { query: 'Please generate a Word document of student 10094' },
      user: { id: 'admin-1', role: 'registrar_admin', full_name: 'System Administrator' }
    };
    const res = createMockRes();
    await queryChatbot(req, res);

    expect(res.data.file_export).not.toBeNull();
    expect(res.data.file_export.filename).toBe('10094_Academic_Record.doc');
    expect(res.data.file_export.format).toBe('word');
    expect(res.data.file_export.data).toContain('GARCIA COLLEGE OF TECHNOLOGY');
  });

  it('Student: generates Word file when student asks for Word format', async () => {
    const req = {
      body: { query: 'Can you give me a Word doc of my record?' },
      user: { id: '10526', student_id: '10526', role: 'student', full_name: 'CHIN-CHIN ABAYON' }
    };
    const res = createMockRes();
    await queryChatbot(req, res);

    expect(res.data.file_export).not.toBeNull();
    expect(res.data.file_export.filename).toBe('10526_My_Academic_Record.doc');
    expect(res.data.file_export.format).toBe('word');
  });

  it('Scope Guardrail: apologizes and rejects out-of-scope questions (e.g. weather, sports)', async () => {
    const req = {
      body: { query: 'What is the weather today?' },
      user: { id: '10526', student_id: '10526', role: 'student', full_name: 'CHIN-CHIN ABAYON' }
    };
    const res = createMockRes();
    await queryChatbot(req, res);

    expect(res.data.response.toLowerCase()).toContain('outside my scope');
    expect(res.data.response).toContain('Garcia College of Technology');
    expect(res.data.file_export).toBeNull();
  });

  it('Academic Opinion: provides structured advising opinion when student asks for advice or opinion', async () => {
    const req = {
      body: { query: 'Can you give me an opinion on my grades and what I should do?' },
      user: { id: '10526', student_id: '10526', role: 'student', full_name: 'CHIN-CHIN ABAYON' }
    };
    const res = createMockRes();
    await queryChatbot(req, res);

    expect(res.data.response).toContain('Academic Advising Opinion');
    expect(res.data.response).toContain('Strategic Recommendations');
  });

  it('Zero Emojis: ensures chatbot responses contain no decorative emojis', async () => {
    const req = {
      body: { query: 'Hello po' },
      user: { id: 'admin-1', role: 'registrar_admin', full_name: 'System Administrator' }
    };
    const res = createMockRes();
    await queryChatbot(req, res);

    // Verify no emoji unicode ranges exist in response
    const emojiRegex = /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1FA00}-\u{1FAFF}🔒👉🎓⛔👋📥✅❌📋⏳👥🔍📊⚙️✨💡]/u;
    expect(emojiRegex.test(res.data.response)).toBe(false);
  });
});

describe('Student Privacy Check vs Academic Year Term Selection (Offline Mock)', () => {
  function createStudentMockSupabase() {
    const mockStudent = {
      id: 'stu-12718',
      student_id: '12718',
      name: 'Arevalo, Mark Lester Palmon',
      program: 'BSIT',
      year_level: 2,
      section: 'A',
      schedule: 'Schedule 1'
    };
    const mockSubjects = [
      { id: 'sub-1', code: 'IT 101', title: 'Introduction to Computing', units: 3, year_level: 1, semester: 1, program: 'BSIT' },
      { id: 'sub-2', code: 'IT 102', title: 'Computer Programming 1', units: 3, year_level: 1, semester: 2, program: 'BSIT' },
      { id: 'sub-3', code: 'IT 201', title: 'Data Structures & Algorithms', units: 3, year_level: 2, semester: 1, program: 'BSIT' }
    ];
    const mockGradeRecords = [
      { id: 'gr-1', student_id: '12718', subject: 'IT 101', description: 'Introduction to Computing', units: 3, grade: 1.5, academic_year: '2025-2026', semester: '1st Sem', year_level: 1 },
      { id: 'gr-2', student_id: '12718', subject: 'IT 102', description: 'Computer Programming 1', units: 3, grade: 1.75, academic_year: '2025-2026', semester: '2nd Sem', year_level: 1 },
      { id: 'gr-3', student_id: '12718', subject: 'IT 201', description: 'Data Structures & Algorithms', units: 3, grade: 1.25, academic_year: '2026-2027', semester: '1st Sem', year_level: 2 }
    ];

    const dataByTable = {
      students: [mockStudent],
      subjects: mockSubjects,
      grade_records: mockGradeRecords,
      academic_records: [],
      settings: [{ key: 'activeAcademicYear', value: '2026-2027' }, { key: 'activeSemester', value: '1st Sem' }],
      chatbot_logs: []
    };

    const makeBuilder = (table) => {
      const rows = dataByTable[table] || [];
      const builder = {
        data: rows,
        error: null,
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        or: () => builder,
        ilike: () => builder,
        order: () => builder,
        limit: () => builder,
        single: () => ({ data: rows[0] || null, error: null }),
        insert: () => ({ data: [], error: null })
      };
      return builder;
    };

    return { from: (table) => makeBuilder(table) };
  }

  it('Student: selecting academic year term like "2026-2027 1st Sem" or "2025-2026 2nd Sem" returns own grades instead of Access Denied', async () => {
    const mockDb = createStudentMockSupabase();
    const user = { id: 'stu-12718', student_id: '12718', role: 'student', full_name: 'Arevalo, Mark Lester Palmon' };

    // Step 1: Student asks for grades -> bot prompts for term selection
    const res1 = createMockRes();
    await queryChatbot({ body: { query: 'give me my grade', history: [] }, user }, res1, mockDb);
    expect(res1.data.response).not.toContain('Access Denied');
    expect(res1.data.student_action?.pending_action).toBe('clarify_grades_term');
    expect(res1.data.student_action?.available_terms).toContain('2026-2027 1st Sem');

    // Step 2: Student replies with "2026-2027 1st Sem"
    const res2 = createMockRes();
    await queryChatbot({
      body: {
        query: '2026-2027 1st Sem',
        history: [
          { sender: 'user', text: 'give me my grade' },
          { sender: 'bot', text: res1.data.response, studentAction: res1.data.student_action }
        ]
      },
      user
    }, res2, mockDb);

    expect(res2.data.response).not.toContain('Access Denied');
    expect(res2.data.response).not.toContain('Privacy Protection');
    expect(res2.data.response).toContain('IT 201');
    expect(res2.data.response).not.toContain('IT 101');
    expect(res2.data.file_export).not.toBeNull();
    expect(res2.data.file_export.filename).toContain('12718');

    // Step 3: Student replies with "2025-2026 2nd Sem"
    const res3 = createMockRes();
    await queryChatbot({
      body: {
        query: '2025-2026 2nd Sem',
        history: [
          { sender: 'user', text: 'Download my official academic record' },
          { sender: 'bot', text: res1.data.response, studentAction: res1.data.student_action }
        ]
      },
      user
    }, res3, mockDb);

    expect(res3.data.response).not.toContain('Access Denied');
    expect(res3.data.response).toContain('IT 102');
    expect(res3.data.response).not.toContain('IT 201');
    expect(res3.data.file_export).not.toBeNull();
  });

  it('Student: still denies querying another student ID including hyphenated IDs (e.g. 10526 or 2024-0001)', async () => {
    const mockDb = createStudentMockSupabase();
    const user = { id: 'stu-12718', student_id: '12718', role: 'student', full_name: 'Arevalo, Mark Lester Palmon' };

    for (const q of ['Can I see the grades of 10526?', 'Show grades of 2024-0001', 'grades of GCT-10526', '2026-2027 1st Sem of 10526']) {
      const res = createMockRes();
      await queryChatbot({ body: { query: q, history: [] }, user }, res, mockDb);
      expect(res.data.response).toContain('Access Denied');
      expect(res.data.response).toContain('Privacy Protection');
      expect(res.data.file_export).toBeNull();
    }
  });

  it('Guest: asking about public admissions/programs for 2026-2027 is not treated as a student ID query', async () => {
    const mockDb = createStudentMockSupabase();
    const res = createMockRes();
    await queryChatbot({
      body: { query: 'What programs are open for 2026-2027?', history: [] },
      user: { role: 'guest' }
    }, res, mockDb);
    expect(res.data.response).not.toContain('Access Denied');
  });
});
