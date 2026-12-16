import test from 'node:test';
import assert from 'node:assert/strict';
import type { RoleStoreAdapter, VerifiedCallerToken } from './firebaseAdmin.ts';
import type { UserAccount } from '../src/types/quiz.ts';
import {
  validateAiGenerateInput,
  isQuestionRelevantToSubjectAndTopic,
  parseAndValidateGeminiQuestions,
  parseAndValidateGeminiPayload,
  mapGeminiErrorToHttp,
  executeGenerateQuestions,
  isGeminiQuestionGenerationEnabled
} from './geminiQuestionService.ts';

function createEducatorStore(role: 'student' | 'teacher' | 'admin', approval: 'None' | 'Pending' | 'Approved'): RoleStoreAdapter {
  const uid = 'uid-edu-1';
  const now = new Date().toISOString();
  const userDoc: UserAccount = {
    uid,
    id: uid,
    name: 'Test Educator',
    displayName: 'Test Educator',
    email: 'teacher@example.com',
    role,
    accountStatus: 'Active',
    teacherApprovalStatus: approval,
    createdAt: now,
    updatedAt: now
  };
  const users = new Map<string, UserAccount>([[uid, userDoc]]);

  return {
    mode: 'admin_sdk',
    customClaimsSupported: false,
    async getUser(id) {
      return users.get(id) || null;
    },
    async listAllUsers() {
      return Array.from(users.values());
    },
    async getTeacherProfile(id) {
      if (role !== 'teacher') return null;
      return {
        id,
        name: 'Test Educator',
        email: 'teacher@example.com',
        photoURL: '',
        qualification: 'M.A.',
        specialization: 'Polity',
        status: approval === 'Approved' ? 'Approved' : 'Pending',
        testsCreated: 0,
        joinedDate: now
      };
    },
    async setCustomClaims() {
      return false;
    },
    async commitChanges() {}
  };
}

const callerToken: VerifiedCallerToken = {
  uid: 'uid-edu-1',
  email: 'teacher@example.com',
  emailVerified: true,
  name: 'Test Educator',
  claims: {}
};

test('Gemini question generation is disabled unless explicitly enabled', async () => {
  const previousFlag = process.env.GEMINI_QUESTION_GENERATION_ENABLED;
  delete process.env.GEMINI_QUESTION_GENERATION_ENABLED;
  try {
    assert.equal(isGeminiQuestionGenerationEnabled(), false);
    assert.equal(isGeminiQuestionGenerationEnabled('false'), false);
    assert.equal(isGeminiQuestionGenerationEnabled(' TRUE '), true);

    let providerCalled = false;
    await assert.rejects(
      () =>
        executeGenerateQuestions({
          callerToken,
          store: createEducatorStore('teacher', 'Approved'),
          body: { subject: 'Physics', topic: 'Optics', count: 1 },
          generateFn: async () => {
            providerCalled = true;
            return '[]';
          }
        }),
      (err: unknown) => (err as { status?: number }).status === 503
    );
    assert.equal(providerCalled, false);
  } finally {
    if (previousFlag === undefined) delete process.env.GEMINI_QUESTION_GENERATION_ENABLED;
    else process.env.GEMINI_QUESTION_GENERATION_ENABLED = previousFlag;
  }
});

test('validateAiGenerateInput enforces subject, topic, and 1..50 count bounds', () => {
  assert.throws(() => validateAiGenerateInput({ subject: '', topic: 'Optics', count: 5 }));
  assert.throws(() => validateAiGenerateInput({ subject: 'Physics', topic: '', count: 5 }));
  assert.throws(() => validateAiGenerateInput({ subject: 'Physics', topic: 'Optics', count: 0 }));
  assert.throws(() => validateAiGenerateInput({ subject: 'Physics', topic: 'Optics', count: 51 }));

  const valid = validateAiGenerateInput({
    subject: 'Indian Polity & Governance',
    topic: 'Fundamental Rights & Directive Principles',
    count: 5,
    difficulty: 'Hard',
    language: 'Both',
    instructionsOrSource: 'Focus on Articles 14-32'
  });
  assert.equal(valid.subject, 'Indian Polity & Governance');
  assert.equal(valid.count, 5);
  assert.equal(valid.difficulty, 'Hard');
  assert.equal(valid.language, 'Both');
  assert.equal(valid.defaultMarks, 1);

  assert.throws(() =>
    validateAiGenerateInput({ subject: 'Physics', topic: 'Optics', count: 5, defaultMarks: 0 })
  );
  assert.throws(() =>
    validateAiGenerateInput({ subject: 'Physics', topic: 'Optics', count: 5, defaultMarks: -2 })
  );
  const customMarks = validateAiGenerateInput({
    subject: 'Physics',
    topic: 'Optics',
    count: 5,
    defaultMarks: 2.5
  });
  assert.equal(customMarks.defaultMarks, 2.5);
});

test('parseAndValidateGeminiQuestions strips markdown fences, validates 4 distinct options, and deduplicates statements', () => {
  const raw = '```json\n' + JSON.stringify({
    questions: [
      {
        statement: 'Which Article guarantees equality before law?',
        statementHindi: 'कौन सा अनुच्छेद विधि के समक्ष समता की गारंटी देता है?',
        options: { A: 'Article 14', B: 'Article 17', C: 'Article 19', D: 'Article 21' },
        correctAnswer: 'A',
        explanation: 'Article 14 ensures equality before law and equal protection of laws.',
        subject: 'Indian Polity & Governance',
        topic: 'Fundamental Rights',
        difficulty: 'Medium'
      },
      {
        statement: 'Which Article guarantees equality before law?',
        statementHindi: 'कौन सा अनुच्छेद विधि के समक्ष समता की गारंटी देता है?',
        options: { A: 'Article 14', B: 'Article 17', C: 'Article 19', D: 'Article 21' },
        correctAnswer: 'A',
        explanation: 'Duplicate statement should be filtered out.'
      },
      {
        statement: 'Bad duplicate option question on Constitution',
        statementHindi: 'संविधान पर गलत विकल्प प्रश्न',
        options: { A: 'Same', B: 'Same', C: 'Other', D: 'Another' },
        correctAnswer: 'A',
        explanation: 'Should be rejected because options are not 4 distinct choices.'
      }
    ]
  }) + '\n```';

  const parsed = parseAndValidateGeminiQuestions(raw, {
    subject: 'Indian Polity & Governance',
    topic: 'Fundamental Rights',
    difficulty: 'Medium',
    language: 'Both'
  });

  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].correctAnswer, 'A');
  assert.ok(parsed[0].statementHindi?.includes('अनुच्छेद'));
});

test('Task 1: rejects Quantitative Aptitude train speed drift during Indian Polity generation (422)', async () => {
  const previousFlag = process.env.GEMINI_QUESTION_GENERATION_ENABLED;
  process.env.GEMINI_QUESTION_GENERATION_ENABLED = 'true';
  try {
    await assert.rejects(
      () =>
        executeGenerateQuestions({
          callerToken,
          store: createEducatorStore('teacher', 'Approved'),
          body: {
            subject: 'Indian Polity & Governance',
            topic: 'Fundamental Rights & Directive Principles',
            count: 5,
            difficulty: 'Medium',
            language: 'Both',
            instructionsOrSource:
              'The Constitution of India guarantees Fundamental Rights under Part III (Articles 12 to 35) and Directive Principles of State Policy under Part IV (Articles 36 to 51).'
          },
          generateFn: async () =>
            JSON.stringify({
              questions: [
                {
                  statement: 'A train running at 72 km/h crosses a 200 m platform in 20 seconds. What is the length of the train?',
                  statementHindi: '72 किमी/घंटा की चाल से चलती एक रेलगाड़ी 200 मीटर प्लेटफॉर्म को 20 सेकंड में पार करती है। रेलगाड़ी की लंबाई क्या है?',
                  options: { A: '150 m', B: '200 m', C: '250 m', D: '300 m' },
                  correctAnswer: 'B',
                  explanation: 'Speed = 72 * 5/18 = 20 m/s, distance = 400 m.',
                  subject: 'Quantitative Aptitude',
                  topic: 'Time Speed Distance',
                  difficulty: 'Medium'
                }
              ]
            })
        }),
      err => err instanceof Error && /Off-topic AI questions blocked/i.test(err.message)
    );
  } finally {
    if (previousFlag === undefined) delete process.env.GEMINI_QUESTION_GENERATION_ENABLED;
    else process.env.GEMINI_QUESTION_GENERATION_ENABLED = previousFlag;
  }
});

test('Task 1: filters partial off-topic drift while retaining valid Polity questions with warning', async () => {
  const previousFlag = process.env.GEMINI_QUESTION_GENERATION_ENABLED;
  process.env.GEMINI_QUESTION_GENERATION_ENABLED = 'true';
  try {
    const res = await executeGenerateQuestions({
      callerToken,
      store: createEducatorStore('teacher', 'Approved'),
      body: {
        subject: 'Indian Polity & Governance',
        topic: 'Fundamental Rights & Directive Principles',
        count: 5,
        difficulty: 'Medium',
        language: 'Both',
        instructionsOrSource: 'Articles 12 to 51 of the Indian Constitution cover Fundamental Rights and DPSP.'
      },
      generateFn: async () =>
        JSON.stringify({
          questions: [
            {
              statement: 'A train travelling at 60 km/hr covers a distance in 3 hours. Find the average speed.',
              statementHindi: '60 किमी/घंटा से चलने वाली रेलगाड़ी की औसत चाल ज्ञात कीजिए।',
              options: { A: '50 km/h', B: '60 km/h', C: '70 km/h', D: '80 km/h' },
              correctAnswer: 'B',
              explanation: 'Average speed formula.',
              subject: 'Indian Polity & Governance',
              topic: 'Fundamental Rights',
              difficulty: 'Medium'
            },
            {
              statement: 'Which Part of the Indian Constitution enshrines the Directive Principles of State Policy?',
              statementHindi: 'भारतीय संविधान का कौन सा भाग राज्य के नीति निर्देशक तत्वों से संबंधित है?',
              options: { A: 'Part II', B: 'Part III', C: 'Part IV', D: 'Part V' },
              correctAnswer: 'C',
              explanation: 'Part IV (Articles 36–51) contains the Directive Principles of State Policy.',
              subject: 'Indian Polity & Governance',
              topic: 'Fundamental Rights & Directive Principles',
              difficulty: 'Medium'
            }
          ]
        })
    });

    assert.equal(res.generatedCount, 1);
    assert.equal(res.rejectedOffTopicCount, 1);
    assert.equal(res.warnings.length, 1);
    assert.equal(res.questions[0].subject, 'Indian Polity & Governance');
    assert.equal(res.questions[0].topic, 'Fundamental Rights & Directive Principles');
    assert.equal(res.questions[0].correctAnswer, 'C');
  } finally {
    if (previousFlag === undefined) delete process.env.GEMINI_QUESTION_GENERATION_ENABLED;
    else process.env.GEMINI_QUESTION_GENERATION_ENABLED = previousFlag;
  }
});

test('Task 1: rejects Option E leakage and missing Hindi statement in Both mode, and surfaces insufficientContext (422)', () => {
  const optECheck = isQuestionRelevantToSubjectAndTopic(
    {
      statement: 'Which Article abolishes Untouchability under Fundamental Rights?',
      statementHindi: 'कौन सा अनुच्छेद अस्पृश्यता का अंत करता है?',
      options: { A: 'Article 14', B: 'Article 17', C: 'Article 18', D: 'Option E - Unattempted' },
      explanation: 'Article 17 abolishes untouchability.',
      subject: 'Indian Polity'
    },
    { subject: 'Indian Polity', topic: 'Fundamental Rights', language: 'Both' }
  );
  assert.equal(optECheck.valid, false);

  const missingHindiCheck = isQuestionRelevantToSubjectAndTopic(
    {
      statement: 'Which Article abolishes Untouchability?',
      options: { A: 'Article 14', B: 'Article 17', C: 'Article 18', D: 'Article 21' },
      explanation: 'Article 17 abolishes untouchability.'
    },
    { subject: 'Indian Polity', topic: 'Fundamental Rights', language: 'Both' }
  );
  assert.equal(missingHindiCheck.valid, false);

  assert.throws(
    () =>
      parseAndValidateGeminiPayload(
        JSON.stringify({
          insufficientContext: true,
          insufficiencyReason: 'Reference material only contains greetings with no Polity facts.',
          questions: []
        }),
        {
          subject: 'Indian Polity & Governance',
          topic: 'Fundamental Rights',
          difficulty: 'Medium',
          language: 'Both'
        }
      ),
    /Greetings|sufficient|पर्याप्त|Reference material/i
  );
});

test('executeGenerateQuestions allows approved teacher and rejects pending student', async () => {
  const previousFlag = process.env.GEMINI_QUESTION_GENERATION_ENABLED;
  process.env.GEMINI_QUESTION_GENERATION_ENABLED = 'true';
  try {
    await assert.rejects(
    () =>
      executeGenerateQuestions({
        callerToken,
        store: createEducatorStore('student', 'Pending'),
        body: { subject: 'Science', topic: 'Optics', count: 1 },
        generateFn: async () => '[]'
      }),
    /403|Forbidden|denied|teacher/i
  );

  const res = await executeGenerateQuestions({
    callerToken,
    store: createEducatorStore('teacher', 'Approved'),
    body: { subject: 'Physics', topic: 'Optics', count: 2, difficulty: 'Easy', language: 'English' },
    generateFn: async () =>
      JSON.stringify({
        questions: [
          {
            statement: 'What phenomenon causes optical fibers to transmit light over long distances?',
            options: {
              A: 'Total Internal Reflection',
              B: 'Diffraction',
              C: 'Polarisation',
              D: 'Dispersion'
            },
            correctAnswer: 'A',
            explanation: 'Optical fibers operate on Total Internal Reflection (TIR).',
            subject: 'Physics',
            topic: 'Optics',
            difficulty: 'Easy'
          }
        ]
      })
  });

  assert.equal(res.success, true);
  assert.equal(res.generatedCount, 1);
  assert.equal(res.questions[0].correctAnswer, 'A');
  assert.equal(res.questions[0].marks, 1);
  } finally {
    if (previousFlag === undefined) delete process.env.GEMINI_QUESTION_GENERATION_ENABLED;
    else process.env.GEMINI_QUESTION_GENERATION_ENABLED = previousFlag;
  }
});

test('mapGeminiErrorToHttp produces bilingual quota and timeout errors without exposing secrets', () => {
  const quotaErr = mapGeminiErrorToHttp(new Error('429 RESOURCE_EXHAUSTED quota exceeded'));
  assert.equal(quotaErr.status, 429);
  assert.match(quotaErr.message, /Gemini API/);

  const timeoutErr = mapGeminiErrorToHttp(new Error('The operation was aborted due to timeout'));
  assert.equal(timeoutErr.status, 504);
});

test('executeGenerateQuestions rejects suspended teacher (403) and returns 503 when GEMINI_API_KEY is absent', async () => {
  const suspendedStore = createEducatorStore('teacher', 'Approved');
  const origGetUser = suspendedStore.getUser.bind(suspendedStore);
  suspendedStore.getUser = async uid => {
    const u = await origGetUser(uid);
    return u ? { ...u, accountStatus: 'Suspended' } : null;
  };

  await assert.rejects(
    () =>
      executeGenerateQuestions({
        callerToken,
        store: suspendedStore,
        body: { subject: 'Physics', topic: 'Optics', count: 1 },
        generateFn: async () => '[]'
      }),
    (err: unknown) => (err as { status?: number }).status === 403
  );

  const prevFlag = process.env.GEMINI_QUESTION_GENERATION_ENABLED;
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_QUESTION_GENERATION_ENABLED = 'true';
  delete process.env.GEMINI_API_KEY;
  try {
    await assert.rejects(
      () =>
        executeGenerateQuestions({
          callerToken,
          store: createEducatorStore('teacher', 'Approved'),
          body: { subject: 'Physics', topic: 'Optics', count: 1 }
        }),
      (err: unknown) =>
        (err as { status?: number }).status === 503 &&
        err instanceof Error &&
        /GEMINI_API_KEY/i.test(err.message)
    );
  } finally {
    if (prevFlag === undefined) delete process.env.GEMINI_QUESTION_GENERATION_ENABLED;
    else process.env.GEMINI_QUESTION_GENERATION_ENABLED = prevFlag;
    if (prevKey !== undefined) {
      process.env.GEMINI_API_KEY = prevKey;
    }
  }
});
