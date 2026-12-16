import test from 'node:test';
import assert from 'node:assert/strict';
import type { Question, Test } from '../types/quiz';
import {
  stripUndefinedDeep,
  sanitizeQuestionForFirestore,
  prepareBulkQuestionsBatch,
  prepareAppendQuestionsToTest
} from './questionPersistence';

function makeSampleTest(overrides: Partial<Test> = {}): Test {
  const existingQ: Question = {
    id: 'q-existing-1',
    testId: 'test-1',
    statement: 'Which Article guarantees Equality before Law?',
    options: { A: 'Article 14', B: 'Article 15', C: 'Article 16', D: 'Article 17' },
    correctAnswer: 'A',
    explanation: 'Article 14 ensures equality before law.',
    subject: 'Indian Polity',
    topic: 'Fundamental Rights',
    difficulty: 'Medium',
    marks: 2,
    createdBy: 'teacher-1',
    createdByName: 'Teacher One'
  };

  return {
    id: 'test-1',
    title: 'Polity Mock Test 1',
    description: 'Constitutional fundamentals',
    category: 'Mock Test',
    subject: 'Indian Polity',
    topic: 'Fundamental Rights',
    durationMinutes: 60,
    totalQuestions: 1,
    maxMarks: 2,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.66,
    status: 'Pending Approval',
    approvalStatus: 'Pending',
    createdBy: 'teacher-1',
    teacherName: 'Teacher One',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions: [existingQ],
    ...overrides
  };
}

test('sanitizeQuestionForFirestore & stripUndefinedDeep remove all undefined fields including statementHindi', () => {
  const raw = {
    statement: 'What is Article 21?',
    statementHindi: undefined,
    imageURL: '',
    options: { A: 'Right to Life', B: 'Right to Vote', C: 'Right to Property', D: 'Right to Strike' },
    correctAnswer: 'A' as const,
    explanation: 'Article 21 protects life and personal liberty.',
    subject: 'Indian Polity',
    topic: 'Fundamental Rights',
    difficulty: 'Medium' as const,
    marks: 2
  };

  const sanitized = sanitizeQuestionForFirestore(raw, 'teacher-1', 'Teacher One', { id: 'q-clean-1' });
  assert.equal('statementHindi' in sanitized, false);
  assert.equal('imageURL' in sanitized, false);
  assert.equal('testId' in sanitized, false);
  assert.equal(sanitized.createdBy, 'teacher-1');
  assert.equal(sanitized.createdByName, 'Teacher One');

  const stripped = stripUndefinedDeep({ a: 1, b: undefined, nested: [{ x: 'ok', y: undefined }] });
  assert.equal('b' in stripped, false);
  assert.equal('y' in (stripped.nested[0] as Record<string, unknown>), false);

  const missingMarksSanitized = sanitizeQuestionForFirestore(
    { ...raw, marks: undefined as unknown as number },
    'teacher-1',
    'Teacher One',
    { id: 'q-default-mark' }
  );
  assert.equal(missingMarksSanitized.marks, 1);
});

test('prepareBulkQuestionsBatch deduplicates against bank & batch, filters invalid, and stamps author UID', () => {
  const existingBank: Pick<Question, 'statement'>[] = [
    { statement: 'Which Article guarantees Equality before Law?' }
  ];

  const incoming = [
    {
      statement: 'Which Article guarantees Equality before Law?', // duplicate in bank
      options: { A: 'Art 14', B: 'Art 15', C: 'Art 16', D: 'Art 17' },
      correctAnswer: 'A' as const,
      explanation: 'Dup',
      subject: 'Polity',
      topic: 'FR',
      difficulty: 'Easy' as const,
      marks: 2
    },
    {
      statement: 'Which Article abolishes Untouchability?',
      statementHindi: undefined,
      options: { A: 'Art 14', B: 'Art 17', C: 'Art 18', D: 'Art 19' },
      correctAnswer: 'B' as const,
      explanation: 'Article 17 abolishes untouchability.',
      subject: 'Polity',
      topic: 'FR',
      difficulty: 'Easy' as const,
      marks: 2
    },
    {
      statement: 'Which Article abolishes Untouchability?!', // duplicate within batch (normalized punctuation)
      options: { A: 'Art 14', B: 'Art 17', C: 'Art 18', D: 'Art 19' },
      correctAnswer: 'B' as const,
      explanation: 'Dup batch',
      subject: 'Polity',
      topic: 'FR',
      difficulty: 'Easy' as const,
      marks: 2
    },
    {
      statement: 'Invalid Option E leak',
      options: { A: 'Opt1', B: 'Opt2', C: 'Opt3', D: 'Option E - Unattempted' },
      correctAnswer: 'A' as const,
      explanation: 'Invalid',
      subject: 'Polity',
      topic: 'FR',
      difficulty: 'Easy' as const,
      marks: 2
    }
  ];

  const batch = prepareBulkQuestionsBatch(incoming, existingBank, 'teacher-uid-42', 'Kakashi Hatake', 1700000000000);
  assert.equal(batch.toPersist.length, 1);
  assert.equal(batch.toPersist[0].originalIndex, 1);
  assert.equal(batch.toPersist[0].question.createdBy, 'teacher-uid-42');
  assert.equal('statementHindi' in batch.toPersist[0].question, false);
  assert.deepEqual(batch.duplicateIndexes, [0, 2]);
  assert.deepEqual(batch.invalidIndexes, [3]);
});

test('prepareAppendQuestionsToTest isolates ownership, deduplicates, recalculates marks, and moves Published -> Pending Approval', () => {
  const publishedTeacherTest = makeSampleTest({
    status: 'Published',
    approvalStatus: 'Approved',
    approvedBy: 'admin-1',
    approvedByName: 'Hokage Admin',
    approvedAt: '2026-01-02T00:00:00.000Z'
  });

  // 1. Another teacher MUST be blocked
  assert.throws(
    () =>
      prepareAppendQuestionsToTest({
        targetTest: publishedTeacherTest,
        incomingQuestions: [],
        callerUid: 'teacher-2',
        callerIsAdmin: false,
        authorName: 'Other Teacher'
      }),
    /Unauthorized|अनधिकृत/i
  );

  // 2. Owner teacher appends 1 new + 1 duplicate -> recalculates & resets Published -> Pending Approval
  const res = prepareAppendQuestionsToTest({
    targetTest: publishedTeacherTest,
    incomingQuestions: [
      {
        statement: 'Which Article guarantees Equality before Law?', // already in test
        options: { A: 'Art 14', B: 'Art 15', C: 'Art 16', D: 'Art 17' },
        correctAnswer: 'A',
        explanation: 'Dup',
        subject: 'Indian Polity',
        topic: 'Fundamental Rights',
        difficulty: 'Medium',
        marks: 2
      },
      {
        statement: 'Which Article protects Freedom of Speech and Expression?',
        statementHindi: undefined,
        options: { A: 'Article 19', B: 'Article 20', C: 'Article 21', D: 'Article 22' },
        correctAnswer: 'A',
        explanation: 'Article 19(1)(a) guarantees freedom of speech and expression.',
        subject: 'Indian Polity',
        topic: 'Fundamental Rights',
        difficulty: 'Medium',
        marks: 5 // Must preserve teacher-set marks instead of overwriting with targetTest.marksPerCorrect
      },
      {
        statement: 'Which Article guarantees Right to Constitutional Remedies?',
        options: { A: 'Article 30', B: 'Article 31', C: 'Article 32', D: 'Article 33' },
        correctAnswer: 'C',
        explanation: 'Article 32 grants constitutional remedies.',
        subject: 'Indian Polity',
        topic: 'Fundamental Rights',
        difficulty: 'Medium',
        marks: undefined as unknown as number
      }
    ],
    callerUid: 'teacher-1',
    callerIsAdmin: false,
    authorName: 'Teacher One',
    nowMs: 1700000000000
  });

  assert.equal(res.addedCount, 2);
  assert.equal(res.duplicatesCount, 1);
  assert.equal(res.totalQuestions, 3);
  assert.equal(res.maxMarks, 8); // 2 (existing) + 5 (preserved) + 1 (default)
  assert.equal(res.appendedQuestions[0].marks, 5);
  assert.equal(res.appendedQuestions[1].marks, 1);
  assert.equal('statementHindi' in res.appendedQuestions[0], false);
  assert.equal(res.movedFromPublishedToPending, true);
  assert.equal(res.nextStatus, 'Pending Approval');
  assert.equal(res.nextApprovalStatus, 'Pending');
  assert.equal(res.firestoreUpdatePayload.approvedBy, null);
  assert.equal(res.firestoreUpdatePayload.approvedAt, null);
});

test('prepareAppendQuestionsToTest enforces MAX_TOTAL_TEST_QUESTIONS (200) boundary', () => {
  const full200 = Array.from({ length: 200 }, (_, i) => ({
    id: `q-${i}`,
    statement: `Unique question statement ${i}`,
    options: { A: '1', B: '2', C: '3', D: '4' },
    correctAnswer: 'A' as const,
    explanation: 'Exp',
    subject: 'Indian Polity',
    topic: 'Polity',
    difficulty: 'Medium' as const,
    marks: 1
  }));
  const testAt200 = makeSampleTest({
    questions: full200,
    totalQuestions: 200,
    maxMarks: 200
  });

  assert.throws(
    () =>
      prepareAppendQuestionsToTest({
        targetTest: testAt200,
        incomingQuestions: [
          {
            statement: 'Extra 201st question beyond cap',
            options: { A: '1', B: '2', C: '3', D: '4' },
            correctAnswer: 'B',
            explanation: 'Exp',
            subject: 'Indian Polity',
            topic: 'Polity',
            difficulty: 'Medium',
            marks: 1
          }
        ],
        callerUid: 'teacher-1',
        callerIsAdmin: false,
        authorName: 'Teacher One'
      }),
    /200/
  );
});

