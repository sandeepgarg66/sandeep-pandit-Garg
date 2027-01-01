import test from 'node:test';
import assert from 'node:assert/strict';
import type { Question, Test, TestAnswerKeyDoc } from '../types/quiz.ts';
import {
  OFFICIAL_NEW_TEST_MARKS_PER_CORRECT,
  OFFICIAL_NEW_TEST_NEGATIVE_MARKS,
  applyOfficialFixedMarkingScheme
} from './questionMarks.ts';
import {
  evaluateTestWithPrivateKeys,
  splitTestForPrivateAnswerKeys
} from './testAnswerKeys.ts';
import { computeAttemptScorecardMetrics } from './scorecardMetrics.ts';
import { formatStandingPercentile } from './testStanding.ts';

function makeQ(idx: number, marks: number): Question {
  return {
    id: `p55_q_${idx}`,
    statement: `Question ${idx}?`,
    options: { A: 'Opt A', B: 'Opt B', C: 'Opt C', D: 'Opt D' },
    correctAnswer: 'A',
    explanation: `Explanation ${idx}`,
    subject: 'GS',
    topic: 'Polity',
    difficulty: 'Medium',
    marks,
    createdBy: 'teacher_1'
  };
}

function makeTest(id: string, questions: Question[], overrides: Partial<Test> = {}): Test {
  return {
    id,
    title: `Test ${id}`,
    description: 'Phase 55 fixture',
    category: 'Daily Test',
    subject: 'GS',
    topic: 'Polity',
    durationMinutes: 15,
    totalQuestions: questions.length,
    maxMarks: questions.reduce((sum, q) => sum + q.marks, 0),
    marksPerCorrect: questions[0]?.marks ?? 1,
    negativeMarkingEnabled: true,
    negativeMarks: 0.33,
    status: 'Published',
    createdBy: 'teacher_1',
    createdAt: '2027-01-01T00:00:00.000Z',
    questions,
    ...overrides
  };
}

test('Phase 55: applyOfficialFixedMarkingScheme normalizes mixed marks to +1 / -0.33 (not 1/3) and maxMarks = question count without mutating source', () => {
  const sourceQuestions = [makeQ(1, 2), makeQ(2, 1.5), makeQ(3, 4), makeQ(4, 0.5), makeQ(5, 2)];
  const snapshot = structuredClone(sourceQuestions);

  const normalized = applyOfficialFixedMarkingScheme(sourceQuestions);
  assert.equal(normalized.totalQuestions, 5);
  assert.equal(normalized.maxMarks, 5);
  assert.equal(normalized.marksPerCorrect, OFFICIAL_NEW_TEST_MARKS_PER_CORRECT);
  assert.equal(normalized.negativeMarkingEnabled, true);
  assert.equal(normalized.negativeMarks, OFFICIAL_NEW_TEST_NEGATIVE_MARKS);
  assert.equal(normalized.negativeMarks, 0.33);
  assert.notEqual(normalized.negativeMarks, 1 / 3);
  assert.deepEqual(
    normalized.questions.map(q => q.marks),
    [1, 1, 1, 1, 1]
  );

  // Source objects remain completely untouched
  assert.deepEqual(sourceQuestions, snapshot);
});

test('Phase 55: chunked new paper (>40 questions) persists marks=1 in candidateChunks and testAnswerKeys with penalty=0.33', () => {
  const raw55 = Array.from({ length: 55 }, (_, i) => makeQ(i + 1, i % 2 === 0 ? 2 : 3));
  const fixed = applyOfficialFixedMarkingScheme(raw55);
  const fullPaper = makeTest('p55_chunked_55', fixed.questions, {
    totalQuestions: fixed.totalQuestions,
    maxMarks: fixed.maxMarks,
    marksPerCorrect: fixed.marksPerCorrect,
    negativeMarkingEnabled: fixed.negativeMarkingEnabled,
    negativeMarks: fixed.negativeMarks
  });

  const { sanitizedTest, answerKeyDoc, candidateChunks } = splitTestForPrivateAnswerKeys(
    fullPaper,
    '2027-01-01T00:00:00.000Z'
  );

  assert.equal(sanitizedTest.questionStorage, 'chunks');
  assert.equal(sanitizedTest.totalQuestions, 55);
  assert.equal(sanitizedTest.maxMarks, 55);
  assert.equal(sanitizedTest.marksPerCorrect, 1);
  assert.equal(sanitizedTest.negativeMarkingEnabled, true);
  assert.equal(sanitizedTest.negativeMarks, 0.33);
  assert.equal(candidateChunks.length, 2);

  for (const chunk of candidateChunks) {
    for (const q of chunk.doc.questions) {
      assert.equal(q.marks, 1);
    }
  }
  assert.equal(Object.keys(answerKeyDoc.questionKeys).length, 55);
  for (const entry of Object.values(answerKeyDoc.questionKeys)) {
    assert.equal(entry.marks, 1);
  }
});

test('Phase 55: 4 correct / 1 wrong at +1 / -0.33 yields 3.67/5 (73.4%, 80% attempted accuracy), Option E/blank=0, zero floor intact', () => {
  const fixed = applyOfficialFixedMarkingScheme([makeQ(1, 2), makeQ(2, 2), makeQ(3, 2), makeQ(4, 2), makeQ(5, 2)]);
  const newPaper = makeTest('p55_new_five', fixed.questions, {
    totalQuestions: fixed.totalQuestions,
    maxMarks: fixed.maxMarks,
    marksPerCorrect: fixed.marksPerCorrect,
    negativeMarkingEnabled: fixed.negativeMarkingEnabled,
    negativeMarks: fixed.negativeMarks
  });
  const { sanitizedTest, answerKeyDoc } = splitTestForPrivateAnswerKeys(newPaper);

  const attempt = evaluateTestWithPrivateKeys({
    test: { ...sanitizedTest, questions: newPaper.questions },
    answerKeyDoc,
    studentId: 'uid_s1',
    studentName: 'Student One',
    answers: {
      p55_q_1: 'A',
      p55_q_2: 'A',
      p55_q_3: 'A',
      p55_q_4: 'A',
      p55_q_5: 'B'
    },
    questionStates: {},
    startedAt: '2027-01-01T00:00:00.000Z',
    nowMs: new Date('2027-01-01T00:05:00.000Z').getTime()
  });

  assert.equal(attempt.obtainedMarks, 3.67);
  assert.equal(attempt.maxMarks, 5);
  assert.equal(attempt.accuracy, 80);

  const metrics = computeAttemptScorecardMetrics(attempt);
  assert.equal(metrics.correctTotalDisplay, '4/5 (80%)');
  assert.equal(metrics.marksDisplay, '3.67 / 5');
  assert.equal(metrics.scorePercentDisplay, '73.4%');
  assert.equal(metrics.attemptedAccuracyDisplay, '80%');
  assert.equal(formatStandingPercentile(100), '100%');

  // Option E / blank gives 0 marks and 0 penalty
  const blankAttempt = evaluateTestWithPrivateKeys({
    test: { ...sanitizedTest, questions: newPaper.questions },
    answerKeyDoc,
    studentId: 'uid_s2',
    studentName: 'Student Two',
    answers: { p55_q_1: 'E', p55_q_2: 'E' },
    questionStates: {},
    startedAt: '2027-01-01T00:00:00.000Z',
    nowMs: new Date('2027-01-01T00:03:00.000Z').getTime()
  });
  assert.equal(blankAttempt.obtainedMarks, 0);
  assert.equal(blankAttempt.wrongCount, 0);
  assert.equal(blankAttempt.unansweredCount, 5);

  // All wrong keeps existing zero floor for penalty
  const allWrong = evaluateTestWithPrivateKeys({
    test: { ...sanitizedTest, questions: newPaper.questions },
    answerKeyDoc,
    studentId: 'uid_s3',
    studentName: 'Student Three',
    answers: { p55_q_1: 'B', p55_q_2: 'C', p55_q_3: 'D', p55_q_4: 'B', p55_q_5: 'C' },
    questionStates: {},
    startedAt: '2027-01-01T00:00:00.000Z',
    nowMs: new Date('2027-01-01T00:03:00.000Z').getTime()
  });
  assert.equal(allWrong.obtainedMarks, 0);
  assert.equal(allWrong.wrongCount, 5);
});

test('Phase 55: older published assessment keeps its stored +2 / -0.5 scheme unchanged during server grading', () => {
  const legacyQuestions = [makeQ(1, 2), makeQ(2, 2), makeQ(3, 2), makeQ(4, 2), makeQ(5, 2)];
  const legacyTest = makeTest('legacy_2_half', legacyQuestions, {
    marksPerCorrect: 2,
    maxMarks: 10,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5
  });
  const legacyKeys: TestAnswerKeyDoc = {
    testId: legacyTest.id,
    createdBy: 'teacher_1',
    questionCount: 5,
    updatedAt: '2026-06-01T00:00:00.000Z',
    questionKeys: Object.fromEntries(
      legacyQuestions.map(q => [q.id, { correctAnswer: 'A' as const, explanation: 'exp', marks: 2 }])
    )
  };

  const attempt = evaluateTestWithPrivateKeys({
    test: legacyTest,
    answerKeyDoc: legacyKeys,
    studentId: 'uid_legacy_student',
    studentName: 'Legacy Student',
    answers: { p55_q_1: 'A', p55_q_2: 'B', p55_q_3: 'E' },
    questionStates: {},
    startedAt: '2026-06-01T00:00:00.000Z',
    nowMs: new Date('2026-06-01T00:05:00.000Z').getTime()
  });

  assert.equal(attempt.obtainedMarks, 1.5);
  assert.equal(attempt.maxMarks, 10);
  assert.equal(attempt.correctCount, 1);
  assert.equal(attempt.wrongCount, 1);
  assert.equal(attempt.unansweredCount, 3);
  assert.equal(attempt.accuracy, 50);

  const metrics = computeAttemptScorecardMetrics(attempt);
  assert.equal(metrics.correctTotalDisplay, '1/5 (20%)');
  assert.equal(metrics.marksDisplay, '1.5 / 10');
  assert.equal(metrics.scorePercentDisplay, '15%');
  assert.equal(metrics.attemptedAccuracyDisplay, '50%');
});
