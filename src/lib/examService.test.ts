import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDeterministicAttemptId,
  calculateAndPersistTestResult,
  evaluateTestAttempt,
  sanitizeQuestionsForCandidate,
  sanitizeTestForCandidate
} from './examService.ts';
import type { Question, StudentProfile, Test } from '../types/quiz.ts';

const sampleQuestions: Question[] = [
  {
    id: 'q1',
    statement: 'Capital of India?',
    options: { A: 'Mumbai', B: 'New Delhi', C: 'Kolkata', D: 'Chennai' },
    correctAnswer: 'B',
    explanation: 'New Delhi is the capital city of India.',
    subject: 'Geography',
    topic: 'India',
    difficulty: 'Easy',
    marks: 2
  },
  {
    id: 'q2',
    statement: 'Longest river in India?',
    options: { A: 'Ganga', B: 'Yamuna', C: 'Godavari', D: 'Narmada' },
    correctAnswer: 'A',
    explanation: 'The Ganga is the longest river flowing through India.',
    subject: 'Geography',
    topic: 'Rivers',
    difficulty: 'Easy',
    marks: 2
  },
  {
    id: 'q3',
    statement: 'Article 360 deals with?',
    options: { A: 'National Emergency', B: 'President Rule', C: 'Financial Emergency', D: 'Amendments' },
    correctAnswer: 'C',
    explanation: 'Article 360 empowers proclamation of Financial Emergency.',
    subject: 'Polity',
    topic: 'Emergency',
    difficulty: 'Medium',
    marks: 2
  }
];

const sampleTest: Test = {
  id: 't1',
  title: 'Mock Assessment',
  description: 'Unit test mock',
  category: 'Mock Test',
  subject: 'General Studies',
  topic: 'Mixed',
  durationMinutes: 15,
  totalQuestions: 3,
  maxMarks: 6,
  marksPerCorrect: 2,
  negativeMarkingEnabled: true,
  negativeMarks: 0.5,
  status: 'Published',
  createdBy: 'admin-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  questions: sampleQuestions
};

test('evaluateTestAttempt enforces Option E 0 penalty, negative marking on wrong A-D, and zero fabricated ranks', () => {
  const result = evaluateTestAttempt({
    test: sampleTest,
    studentId: 'stu-1',
    studentName: 'Aarav',
    answers: {
      q1: 'B', // Correct: +2
      q2: 'C', // Wrong: -0.5
      q3: 'E'  // Option E: 0 marks, 0 deduction
    },
    questionStates: {
      q1: 'answered',
      q2: 'answered',
      q3: 'not_answered'
    },
    startedAt: '2026-01-01T10:00:00.000Z',
    nowMs: new Date('2026-01-01T10:05:00.000Z').getTime()
  });

  assert.equal(result.correctCount, 1);
  assert.equal(result.wrongCount, 1);
  assert.equal(result.unansweredCount, 1);
  assert.equal(result.obtainedMarks, 1.5);
  assert.equal(result.accuracy, 50);
  assert.equal(result.timeTakenSeconds, 300);
  assert.equal(result.rank, undefined);
  assert.equal(result.totalParticipants, undefined);
});

test('sanitizeQuestionsForCandidate and sanitizeTestForCandidate strip correctAnswer and explanation keys', () => {
  const sanitizedQs = sanitizeQuestionsForCandidate(sampleQuestions);
  assert.equal(sanitizedQs.length, 3);
  for (const sq of sanitizedQs) {
    assert.equal('correctAnswer' in sq, false);
    assert.equal('explanation' in sq, false);
  }

  const sanitizedTest = sanitizeTestForCandidate(sampleTest);
  assert.equal('correctAnswer' in sanitizedTest.questions[0], false);
  assert.equal('explanation' in sanitizedTest.questions[0], false);
});

test('evaluateTestAttempt uses each question own marks, defaults legacy missing marks to 1, and sums maxMarks', () => {
  const mixedQuestions: Question[] = [
    { ...sampleQuestions[0], marks: 3 },
    { ...sampleQuestions[1], marks: 1.5 },
    { ...sampleQuestions[2], marks: undefined as unknown as number }
  ];

  const mixedTest: Test = {
    ...sampleTest,
    totalQuestions: 3,
    maxMarks: 99, // Stale header value should be recalculated strictly from question sums (3 + 1.5 + 1 = 5.5)
    marksPerCorrect: 1,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    questions: mixedQuestions
  };

  const result = evaluateTestAttempt({
    test: mixedTest,
    studentId: 'stu-2',
    studentName: 'Meera',
    answers: {
      q1: 'B', // Correct: +3
      q2: 'C', // Wrong: -0.5
      q3: 'C'  // Correct: +1 (legacy missing marks defaults to 1)
    },
    questionStates: {
      q1: 'answered',
      q2: 'answered',
      q3: 'answered'
    },
    startedAt: '2026-01-01T10:00:00.000Z',
    nowMs: new Date('2026-01-01T10:03:00.000Z').getTime()
  });

  assert.equal(result.correctCount, 2);
  assert.equal(result.wrongCount, 1);
  assert.equal(result.unansweredCount, 0);
  assert.equal(result.maxMarks, 5.5);
  assert.equal(result.obtainedMarks, 3.5);
});

test('buildDeterministicAttemptId enforces One Student + One Test ID invariant & Firestore isValidId bounds', () => {
  const idA = buildDeterministicAttemptId('test-123', 'uid-abc');
  const idB = buildDeterministicAttemptId('test-123', 'uid-abc');
  assert.equal(idA, idB);
  assert.match(idA, /^[a-zA-Z0-9_-]{1,128}$/);

  const longId = buildDeterministicAttemptId('x'.repeat(100), 'y'.repeat(100));
  assert.ok(longId.length <= 128);
  assert.match(longId, /^[a-zA-Z0-9_-]{1,128}$/);
});

test('evaluateTestAttempt clamps obtainedMarks at 0 when negative penalties exceed earned marks', () => {
  const result = evaluateTestAttempt({
    test: sampleTest,
    studentId: 'stu-3',
    studentName: 'Kiran',
    answers: {
      q1: 'A', // Wrong: -0.5
      q2: 'D', // Wrong: -0.5
      q3: 'E'  // Option E: 0
    },
    questionStates: {
      q1: 'answered',
      q2: 'answered',
      q3: 'not_answered'
    },
    startedAt: '2026-01-01T10:00:00.000Z',
    nowMs: new Date('2026-01-01T10:02:00.000Z').getTime()
  });

  assert.equal(result.correctCount, 0);
  assert.equal(result.wrongCount, 2);
  assert.equal(result.unansweredCount, 1);
  assert.equal(result.obtainedMarks, 0);
  assert.equal(result.accuracy, 0);
});

test('calculateAndPersistTestResult fails closed so client code cannot grade or write official scores', async () => {
  await assert.rejects(
    () =>
      calculateAndPersistTestResult(
        sampleTest,
        {} as StudentProfile,
        { q1: 'B' },
        { q1: 'answered' },
        '2026-01-01T10:00:00.000Z',
        Date.now() + 60_000
      ),
    /server endpoint/i
  );
});

test('fetchOfficialExamServerReadiness reflects /api/health adminSdkConfigured and fails closed on non-200 or network errors', async () => {
  const { fetchOfficialExamServerReadiness } = await import('./examService.ts');
  const origFetch = globalThis.fetch;

  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: true, adminSdkConfigured: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })) as typeof fetch;
    const readyRes = await fetchOfficialExamServerReadiness(1000);
    assert.equal(readyRes.status, 'ready');

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: true, adminSdkConfigured: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })) as typeof fetch;
    const notConfiguredRes = await fetchOfficialExamServerReadiness(1000);
    assert.equal(notConfiguredRes.status, 'unavailable');

    globalThis.fetch = (async () => new Response('Service Unavailable', { status: 503 })) as typeof fetch;
    const errorStatusRes = await fetchOfficialExamServerReadiness(1000);
    assert.equal(errorStatusRes.status, 'unavailable');

    globalThis.fetch = (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch;
    const networkFailRes = await fetchOfficialExamServerReadiness(1000);
    assert.equal(networkFailRes.status, 'unavailable');
  } finally {
    globalThis.fetch = origFetch;
  }
});


