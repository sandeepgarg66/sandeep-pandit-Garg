import test from 'node:test';
import assert from 'node:assert/strict';
import type { Question, Test, TestAnswerKeyDoc } from '../types/quiz.ts';
import {
  formatClonedTestTitle,
  prepareClonedTestDraft,
  testNeedsAnswerKeyFetchForClone,
  testNeedsChunkFetchForClone
} from './testClone.ts';

function makeQuestion(idx: number, overrides: Partial<Question> = {}): Question {
  const letters = ['A', 'B', 'C', 'D'] as const;
  return {
    id: `q-${idx}`,
    testId: 'source-test-123',
    statement: `Question statement number ${idx}?`,
    statementHindi: `प्रश्न संख्या ${idx}?`,
    options: {
      A: `Option A for ${idx}`,
      B: `Option B for ${idx}`,
      C: `Option C for ${idx}`,
      D: `Option D for ${idx}`
    },
    correctAnswer: letters[(idx - 1) % 4],
    explanation: `Explanation for question ${idx}`,
    subject: 'Polity',
    topic: 'Constitution',
    difficulty: idx % 3 === 0 ? 'Hard' : idx % 2 === 0 ? 'Medium' : 'Easy',
    marks: 1,
    createdBy: 'teacher-1',
    createdByName: 'Prof. Sharma',
    ...overrides
  };
}

function makeSourceTest(overrides: Partial<Test> = {}): Test {
  const q1 = makeQuestion(1, { marks: 2 });
  const q2 = makeQuestion(2, { marks: 1 });
  const q3 = makeQuestion(3, { marks: 1.5 });

  return {
    id: 'source-test-123',
    title: 'UPSC Prelims Polity Mock #1',
    description: 'Full length polity revision test',
    category: 'Weekly Test',
    subject: 'Indian Polity',
    topic: 'Fundamental Rights',
    durationMinutes: 45,
    totalQuestions: 3,
    maxMarks: 4.5,
    marksPerCorrect: 1,
    negativeMarkingEnabled: true,
    negativeMarks: 0.33,
    status: 'Published',
    approvalStatus: 'Approved',
    approvedBy: 'admin-1',
    approvedByName: 'Chief Admin',
    approvedAt: '2026-12-01T10:00:00.000Z',
    rejectedBy: 'admin-old',
    rejectedByName: 'Prev Admin',
    rejectedAt: '2026-11-28T10:00:00.000Z',
    rejectionReason: 'Old note',
    submittedAt: '2026-11-30T10:00:00.000Z',
    startDate: '2026-12-02',
    endDate: '2026-12-10',
    createdAt: '2026-11-29T10:00:00.000Z',
    createdBy: 'teacher-1',
    teacherName: 'Prof. Sharma',
    hasPrivateAnswerKeys: true,
    questionStorage: 'inline',
    chunkCount: 0,
    questions: [q1, q2, q3],
    ...overrides
  };
}

function makeAnswerKeyDoc(
  testId: string,
  questions: Question[],
  overrides: Partial<TestAnswerKeyDoc> = {}
): TestAnswerKeyDoc {
  const questionKeys: TestAnswerKeyDoc['questionKeys'] = {};
  for (const q of questions) {
    questionKeys[q.id] = {
      correctAnswer: q.correctAnswer,
      explanation: q.explanation,
      marks: q.marks
    };
  }
  return {
    testId,
    createdBy: 'teacher-1',
    questionKeys,
    questionCount: questions.length,
    updatedAt: '2026-12-01T09:00:00.000Z',
    ...overrides
  };
}

test('formatClonedTestTitle appends (Copy) cleanly and handles blank titles', () => {
  assert.equal(formatClonedTestTitle('Polity Mock'), 'Polity Mock (Copy)');
  assert.equal(formatClonedTestTitle('  Polity Mock  '), 'Polity Mock (Copy)');
  assert.equal(formatClonedTestTitle('   '), 'Untitled Assessment (Copy)');
});

test('clones owned test with (Copy) title, exact question order, marks, negativeMarks, Draft status, and sanitized fields', () => {
  const source = makeSourceTest();
  const originalSnapshot = structuredClone(source);
  // Simulate sanitized questions lacking inline keys before private key hydration
  const sanitizedSource: Test = {
    ...source,
    questions: source.questions.map(q => ({ ...q, correctAnswer: '' as Question['correctAnswer'] }))
  };
  const keyDoc = makeAnswerKeyDoc(source.id, source.questions);

  const result = prepareClonedTestDraft({
    sourceTest: sanitizedSource,
    answerKeyDoc: keyDoc,
    viewerUid: 'teacher-1',
    fallbackTeacherName: 'Prof. Sharma'
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;

  const draft = result.draft as unknown as Record<string, unknown>;
  assert.equal(result.draft.title, 'UPSC Prelims Polity Mock #1 (Copy)');
  assert.equal(result.draft.description, source.description);
  assert.equal(result.draft.category, 'Weekly Test');
  assert.equal(result.draft.subject, 'Indian Polity');
  assert.equal(result.draft.topic, 'Fundamental Rights');
  assert.equal(result.draft.durationMinutes, 45);
  assert.equal(result.draft.negativeMarkingEnabled, true);
  assert.equal(result.draft.negativeMarks, 0.33);
  assert.equal(result.draft.status, 'Draft');
  assert.equal(result.draft.totalQuestions, 3);
  assert.equal(result.draft.maxMarks, 3);
  assert.equal(result.draft.marksPerCorrect, 1);

  // Exact question order, restored private keys, fixed +1 mark per question, and stripped source testId
  assert.deepEqual(
    result.draft.questions.map(q => q.id),
    ['q-1', 'q-2', 'q-3']
  );
  assert.deepEqual(
    result.draft.questions.map(q => q.correctAnswer),
    ['A', 'B', 'C']
  );
  assert.deepEqual(
    result.draft.questions.map(q => q.marks),
    [1, 1, 1]
  );
  for (const q of result.draft.questions) {
    assert.equal('testId' in q, false, 'Cloned question must not retain source testId');
    assert.equal(q.createdBy, 'teacher-1');
  }

  // Fresh identity & stripped lifecycle/schedule/approval/storage fields
  const forbiddenKeys = [
    'id',
    'createdAt',
    'startDate',
    'endDate',
    'approvalStatus',
    'approvedBy',
    'approvedByName',
    'approvedAt',
    'rejectedBy',
    'rejectedByName',
    'rejectedAt',
    'rejectionReason',
    'submittedAt',
    'hasPrivateAnswerKeys',
    'questionStorage',
    'chunkCount',
    'createdBy'
  ];
  for (const key of forbiddenKeys) {
    assert.equal(key in draft, false, `Draft must strip "${key}"`);
  }

  // Source test remains completely untouched
  assert.deepEqual(source, originalSnapshot);
});

test('cloned draft enforces fixed +1 / -0.33 scheme even when source had negative marking disabled', () => {
  const source = makeSourceTest({ negativeMarkingEnabled: false, negativeMarks: 0.5 });
  const result = prepareClonedTestDraft({
    sourceTest: source,
    viewerUid: 'teacher-1'
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.draft.negativeMarkingEnabled, true);
  assert.equal(result.draft.negativeMarks, 0.33);
  assert.equal(result.draft.marksPerCorrect, 1);
  assert.equal(result.draft.maxMarks, 3);
  assert.equal(result.draft.status, 'Draft');
  // Source test remains unchanged
  assert.equal(source.negativeMarkingEnabled, false);
  assert.equal(source.negativeMarks, 0.5);
});

test('enforces strict ownership: blocks cloning another teacher test or missing viewerUid', () => {
  const source = makeSourceTest({ createdBy: 'teacher-1' });

  const noAuth = prepareClonedTestDraft({
    sourceTest: source,
    viewerUid: ''
  });
  assert.equal(noAuth.ok, false);

  const otherTeacher = prepareClonedTestDraft({
    sourceTest: source,
    viewerUid: 'teacher-2'
  });
  assert.equal(otherTeacher.ok, false);
  if (!otherTeacher.ok) {
    assert.match(otherTeacher.error, /Access Denied/i);
  }

  const mismatchedKeyOwner = prepareClonedTestDraft({
    sourceTest: source,
    answerKeyDoc: makeAnswerKeyDoc(source.id, source.questions, { createdBy: 'teacher-2' }),
    viewerUid: 'teacher-1'
  });
  assert.equal(mismatchedKeyOwner.ok, false);
  if (!mismatchedKeyOwner.ok) {
    assert.match(mismatchedKeyOwner.error, /Access Denied/i);
  }

  const mismatchedKeyTestId = prepareClonedTestDraft({
    sourceTest: source,
    answerKeyDoc: makeAnswerKeyDoc('different-test-id', source.questions),
    viewerUid: 'teacher-1'
  });
  assert.equal(mismatchedKeyTestId.ok, false);

  const foreignQuestion = prepareClonedTestDraft({
    sourceTest: makeSourceTest({
      questions: [makeQuestion(1, { createdBy: 'teacher-2' })],
      totalQuestions: 1
    }),
    viewerUid: 'teacher-1'
  });
  assert.equal(foreignQuestion.ok, false);
});

test('fails closed when private answer keys are missing, incomplete, or invalid', () => {
  const source = makeSourceTest();
  const strippedSource: Test = {
    ...source,
    questions: source.questions.map(q => ({ ...q, correctAnswer: '' as Question['correctAnswer'] }))
  };

  assert.equal(testNeedsAnswerKeyFetchForClone(strippedSource), true);
  assert.equal(testNeedsAnswerKeyFetchForClone(source), false);

  // Explicitly null key doc (missing in Firestore)
  const missingDoc = prepareClonedTestDraft({
    sourceTest: strippedSource,
    answerKeyDoc: null,
    viewerUid: 'teacher-1'
  });
  assert.equal(missingDoc.ok, false);

  // Missing inline keys with no key doc provided
  const missingInline = prepareClonedTestDraft({
    sourceTest: strippedSource,
    viewerUid: 'teacher-1'
  });
  assert.equal(missingInline.ok, false);

  // Incomplete key doc (missing q-3)
  const partialKeys = makeAnswerKeyDoc(source.id, source.questions.slice(0, 2));
  const incomplete = prepareClonedTestDraft({
    sourceTest: strippedSource,
    answerKeyDoc: partialKeys,
    viewerUid: 'teacher-1'
  });
  assert.equal(incomplete.ok, false);

  // Invalid Option E leak inside source options
  const badOption = makeSourceTest({
    questions: [
      makeQuestion(1, {
        options: { A: 'Alpha', B: 'Beta', C: 'Gamma', D: 'Option E / Unattempted' }
      })
    ],
    totalQuestions: 1
  });
  const invalidMcq = prepareClonedTestDraft({
    sourceTest: badOption,
    viewerUid: 'teacher-1'
  });
  assert.equal(invalidMcq.ok, false);
});

test('handles long chunked papers (>40 questions): assembles in exact chunk order and rejects partial chunks', () => {
  const allQuestions = Array.from({ length: 55 }, (_, i) => makeQuestion(i + 1, { marks: 1 }));
  const chunkedSource = makeSourceTest({
    id: 'long-test-55',
    title: 'Grand Mock 55',
    questionStorage: 'chunks',
    chunkCount: 2,
    totalQuestions: 55,
    maxMarks: 55,
    questions: []
  });

  assert.equal(testNeedsChunkFetchForClone(chunkedSource), true);

  const chunk0 = {
    chunkIndex: 0,
    questions: allQuestions.slice(0, 40).map(q => ({ ...q, correctAnswer: '' as Question['correctAnswer'] }))
  };
  const chunk1 = {
    chunkIndex: 1,
    questions: allQuestions.slice(40, 55).map(q => ({ ...q, correctAnswer: '' as Question['correctAnswer'] }))
  };
  const fullKeys = makeAnswerKeyDoc('long-test-55', allQuestions);

  // Pass chunks intentionally out of order — helper must assemble in exact chunkIndex order
  const okResult = prepareClonedTestDraft({
    sourceTest: chunkedSource,
    loadedChunks: [chunk1, chunk0],
    answerKeyDoc: fullKeys,
    viewerUid: 'teacher-1'
  });

  assert.equal(okResult.ok, true);
  if (!okResult.ok) return;
  assert.equal(okResult.draft.title, 'Grand Mock 55 (Copy)');
  assert.equal(okResult.draft.totalQuestions, 55);
  assert.equal(okResult.draft.maxMarks, 55);
  assert.equal(okResult.draft.status, 'Draft');
  assert.equal(okResult.draft.questions[0].id, 'q-1');
  assert.equal(okResult.draft.questions[39].id, 'q-40');
  assert.equal(okResult.draft.questions[40].id, 'q-41');
  assert.equal(okResult.draft.questions[54].id, 'q-55');
  assert.equal(okResult.draft.questions[54].correctAnswer, allQuestions[54].correctAnswer);

  // Fail closed when only chunk 0 loaded (40/55)
  const partialResult = prepareClonedTestDraft({
    sourceTest: chunkedSource,
    loadedChunks: [chunk0],
    answerKeyDoc: fullKeys,
    viewerUid: 'teacher-1'
  });
  assert.equal(partialResult.ok, false);
});
