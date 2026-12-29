import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDetailedMarkingScheme,
  formatNegativePenalty
} from './questionMarks.ts';
import { evaluateTestWithPrivateKeys } from './testAnswerKeys.ts';
import { buildImmutableAttemptScorecard } from './privatePracticeState.ts';
import {
  buildAnonymousTestStandingsPage,
  computeScorePercentage,
  formatScorePercentage
} from './testStanding.ts';
import {
  createExamFullscreenController,
  type FullscreenDocumentLike
} from './examFullscreen.ts';
import type { Test, TestAnswerKeyDoc } from '../types/quiz.ts';

function buildFiveQuestionTest(): { test: Test; keys: TestAnswerKeyDoc } {
  const questions = ['q1', 'q2', 'q3', 'q4', 'q5'].map(id => ({
    id,
    statement: `Question ${id}`,
    options: { A: 'A', B: 'B', C: 'C', D: 'D' },
    correctAnswer: 'A' as const,
    explanation: 'exp',
    subject: 'GS',
    topic: 'Polity',
    difficulty: 'Medium' as const,
    marks: 1
  }));
  const testDoc: Test = {
    id: 'test_phase51_five',
    title: 'Phase 51 Five Question Test',
    description: 'Five question test fixture',
    category: 'Daily Test',
    subject: 'GS',
    topic: 'Polity',
    durationMinutes: 10,
    totalQuestions: 5,
    maxMarks: 5,
    marksPerCorrect: 1,
    negativeMarkingEnabled: true,
    negativeMarks: 0.33,
    status: 'Published',
    createdBy: 'teacher_1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions
  };
  const keys: TestAnswerKeyDoc = {
    testId: testDoc.id,
    createdBy: 'teacher_1',
    questionCount: 5,
    updatedAt: '2026-01-01T00:00:00.000Z',
    questionKeys: Object.fromEntries(
      questions.map(q => [q.id, { correctAnswer: 'A' as const, explanation: 'exp', marks: 1 }])
    )
  };
  return { test: testDoc, keys };
}

test('Phase 51: marking scheme breakdown displays uniform +1 / −0.33 accurately', () => {
  const { test: testDoc } = buildFiveQuestionTest();
  const scheme = buildDetailedMarkingScheme(testDoc.questions, {
    fallbackPerQuestion: testDoc.marksPerCorrect,
    fallbackMaxMarks: testDoc.maxMarks,
    negativeMarkingEnabled: testDoc.negativeMarkingEnabled,
    negativeMarks: testDoc.negativeMarks
  });

  assert.equal(scheme.totalMarks, 5);
  assert.equal(scheme.questionCount, 5);
  assert.equal(scheme.isUniform, true);
  assert.equal(scheme.positiveDisplay, '+1');
  assert.equal(scheme.negativeDisplay, '−0.33');
  assert.equal(scheme.optionELabel, '0 marks (no penalty)');
  assert.equal(formatNegativePenalty(false, 0.33), '0');
  assert.equal(formatNegativePenalty(true, 0), '0');
});

test('Phase 51: marking scheme breakdown represents mixed question marks accurately', () => {
  const mixedQuestions = [{ marks: 2 }, { marks: 1 }, { marks: 2 }, { marks: 1 }, { marks: 1 }];
  const scheme = buildDetailedMarkingScheme(mixedQuestions, {
    negativeMarkingEnabled: true,
    negativeMarks: 0.25
  });

  assert.equal(scheme.isUniform, false);
  assert.equal(scheme.totalMarks, 7);
  assert.equal(scheme.minMark, 1);
  assert.equal(scheme.maxMark, 2);
  assert.deepEqual(scheme.tiers, [
    { marks: 1, count: 3 },
    { marks: 2, count: 2 }
  ]);
  assert.equal(scheme.positiveDisplay, '3Q × +1, 2Q × +2');
  assert.equal(scheme.negativeDisplay, '−0.25');
});

test('Phase 51: 4 correct and 1 wrong at +1/−0.33 gives 3.67/5, 80% accuracy, and 73.4% score percentage', () => {
  const { test: testDoc, keys } = buildFiveQuestionTest();
  const attempt = evaluateTestWithPrivateKeys({
    test: testDoc,
    answerKeyDoc: keys,
    studentId: 'uid_student_1',
    studentName: 'Student One',
    answers: { q1: 'A', q2: 'A', q3: 'A', q4: 'A', q5: 'B' },
    questionStates: {},
    startedAt: '2026-01-01T00:00:00.000Z',
    nowMs: new Date('2026-01-01T00:05:00.000Z').getTime()
  });

  assert.equal(attempt.correctCount, 4);
  assert.equal(attempt.wrongCount, 1);
  assert.equal(attempt.unansweredCount, 0);
  assert.equal(attempt.obtainedMarks, 3.67);
  assert.equal(attempt.maxMarks, 5);
  assert.equal(attempt.accuracy, 80);

  const scorePct = computeScorePercentage(attempt.obtainedMarks, attempt.maxMarks);
  assert.equal(scorePct, 73.4);
  assert.equal(formatScorePercentage(scorePct), '73.4%');

  const card = buildImmutableAttemptScorecard(attempt, 'uid_student_1', false);
  assert.ok(card);
  assert.equal(card.obtainedMarks, 3.67);
  assert.equal(card.maxMarks, 5);
  assert.equal(card.accuracy, 80);
});

test('Phase 51: Option E / blank awards 0 marks and zero penalty, and legitimate 0 score is preserved', () => {
  const { test: testDoc, keys } = buildFiveQuestionTest();
  const allBlank = evaluateTestWithPrivateKeys({
    test: testDoc,
    answerKeyDoc: keys,
    studentId: 'uid_zero',
    studentName: 'Student Zero',
    answers: { q1: 'E', q2: 'E' },
    questionStates: {},
    startedAt: '2026-01-01T00:00:00.000Z',
    nowMs: new Date('2026-01-01T00:02:00.000Z').getTime()
  });

  assert.equal(allBlank.obtainedMarks, 0);
  assert.equal(allBlank.maxMarks, 5);
  assert.equal(allBlank.wrongCount, 0);
  assert.equal(allBlank.unansweredCount, 5);
  assert.equal(allBlank.accuracy, 0);
  assert.equal(computeScorePercentage(allBlank.obtainedMarks, allBlank.maxMarks), 0);
  assert.equal(formatScorePercentage(0), '0%');
  assert.equal(computeScorePercentage(0, 0), null);
  assert.equal(formatScorePercentage(null), '—');

  const card = buildImmutableAttemptScorecard(allBlank, 'uid_zero', false);
  assert.ok(card);
  assert.equal(card.obtainedMarks, 0);
  assert.equal(card.maxMarks, 5);
  assert.equal(card.accuracy, 0);
});

test('Phase 51: anonymous standings page preserves legitimate zero, ties, and zero PII', () => {
  const scores = new Map<string, number>([
    ['uid_alice_secret', 3.67],
    ['uid_bob_secret', 3.67],
    ['uid_charlie_secret', 0]
  ]);

  const page = buildAnonymousTestStandingsPage({
    testId: 'test_phase51_five',
    scoreByStudent: scores,
    callerUid: 'uid_charlie_secret',
    callerObtainedMarks: 0,
    maxMarks: 5,
    page: 1,
    pageSize: 20,
    computedAtMs: 1_700_000_000_000
  });

  assert.equal(page.displayMode, 'anonymous');
  assert.equal(page.totalParticipants, 3);
  assert.deepEqual(
    page.entries.map(e => ({
      rank: e.rank,
      obtainedMarks: e.obtainedMarks,
      scorePercentage: e.scorePercentage,
      percentile: e.percentile,
      isSelf: e.isSelf,
      label: e.label
    })),
    [
      { rank: 1, obtainedMarks: 3.67, scorePercentage: 73.4, percentile: 100, isSelf: false, label: 'Candidate #1' },
      { rank: 1, obtainedMarks: 3.67, scorePercentage: 73.4, percentile: 100, isSelf: false, label: 'Candidate #2' },
      { rank: 3, obtainedMarks: 0, scorePercentage: 0, percentile: 33.3, isSelf: true, label: 'You' }
    ]
  );

  const serialized = JSON.stringify(page);
  assert.equal(serialized.includes('uid_alice_secret'), false);
  assert.equal(serialized.includes('uid_bob_secret'), false);
  assert.equal(serialized.includes('uid_charlie_secret'), false);
});

test('Phase 51: exam fullscreen controller enters on gesture, exits only when owned, and preserves pre-existing fullscreen', async () => {
  const listeners = new Map<string, Array<() => void>>();
  let requestCalls = 0;
  let exitCalls = 0;

  const doc: FullscreenDocumentLike = {
    fullscreenElement: null,
    fullscreenEnabled: true,
    documentElement: {
      requestFullscreen: async () => {
        requestCalls += 1;
        doc.fullscreenElement = {} as Element;
      }
    },
    exitFullscreen: async () => {
      exitCalls += 1;
      doc.fullscreenElement = null;
    },
    addEventListener: (type, fn) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener: (type, fn) => {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter(item => item !== fn)
      );
    }
  };

  const controller = createExamFullscreenController(() => doc);
  const detach = controller.attachListener();

  // Normal lifecycle: enter on gesture -> exit on submit/cancel/route exit.
  assert.equal(controller.enterOnGesture(), true);
  await Promise.resolve();
  assert.equal(requestCalls, 1);
  assert.equal(controller.didExamEnterFullscreen(), true);
  assert.equal(controller.exitIfEntered(), true);
  await Promise.resolve();
  assert.equal(exitCalls, 1);
  assert.equal(controller.didExamEnterFullscreen(), false);

  // Repeated exit is a no-op.
  assert.equal(controller.exitIfEntered(), false);
  assert.equal(exitCalls, 1);

  // Pre-existing fullscreen must be preserved and never exited by the exam.
  doc.fullscreenElement = {} as Element;
  assert.equal(controller.enterOnGesture(), false);
  assert.equal(requestCalls, 1);
  assert.equal(controller.exitIfEntered(), false);
  assert.equal(exitCalls, 1);
  assert.ok(doc.fullscreenElement);

  // User presses Esc: ownership resets cleanly.
  doc.fullscreenElement = null;
  controller.enterOnGesture();
  await Promise.resolve();
  doc.fullscreenElement = null;
  for (const fn of listeners.get('fullscreenchange') ?? []) fn();
  assert.equal(controller.didExamEnterFullscreen(), false);
  assert.equal(controller.exitIfEntered(), false);

  detach();
});

test('Phase 51: exam fullscreen controller falls back gracefully when rejected or unsupported', async () => {
  const rejectedDoc: FullscreenDocumentLike = {
    fullscreenElement: null,
    fullscreenEnabled: true,
    documentElement: {
      requestFullscreen: async () => {
        throw new Error('Permissions check failed');
      }
    }
  };
  const rejectedController = createExamFullscreenController(() => rejectedDoc);
  assert.doesNotThrow(() => rejectedController.enterOnGesture());
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(rejectedController.didExamEnterFullscreen(), false);
  assert.equal(rejectedController.exitIfEntered(), false);

  const unsupportedController = createExamFullscreenController(() => ({ fullscreenEnabled: false }));
  assert.equal(unsupportedController.enterOnGesture(), false);
  assert.equal(unsupportedController.exitIfEntered(), false);
});
