import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canEnableDemoMode,
  isDemoTestRecord,
  isLocalDevHostname,
  isPreviewHostname
} from './demoMode.ts';
import { DEMO_TESTS, getDemoTestsForPreview } from '../data/demoTests.ts';
import { evaluateTestAttempt } from './examService.ts';
import type { TestCategory } from '../types/quiz.ts';

const ALL_CATEGORIES: TestCategory[] = [
  'Daily Test',
  'Weekly Test',
  'Mock Test',
  'PYQ Test',
  'Chapter Test',
  'Subject-wise Test'
];

test('isLocalDevHostname allows ONLY local loopback hosts and rejects AI Studio preview & public domains', () => {
  assert.equal(isLocalDevHostname('localhost'), true);
  assert.equal(isLocalDevHostname('127.0.0.1'), true);
  assert.equal(isLocalDevHostname('[::1]'), true);
  assert.equal(isPreviewHostname('localhost'), true);

  // AI Studio preview, deployed Vercel, custom domains, and Cloud Run must strictly return false
  assert.equal(
    isLocalDevHostname('ais-dev-vbh6jt72t4dek5snhtt7jl-791267952374.asia-southeast1.run.app'),
    false
  );
  assert.equal(
    isLocalDevHostname('ais-pre-vbh6jt72t4dek5snhtt7jl-791267952374.asia-southeast1.run.app'),
    false
  );
  assert.equal(isLocalDevHostname('sanskar-x-narutoquiz.vercel.app'), false);
  assert.equal(isLocalDevHostname('my-custom-vercel-preview.vercel.app'), false);
  assert.equal(isLocalDevHostname('sanskarx-quiz.com'), false);
  assert.equal(isLocalDevHostname('sanskarx-service-791267952374.asia-southeast1.run.app'), false);
  assert.equal(isLocalDevHostname(''), false);
});

test('canEnableDemoMode stays strictly disabled on production builds, non-serve mode, Vercel, and preview domains', () => {
  assert.equal(canEnableDemoMode({ isBuildDisabled: true, isServeMode: true, hostname: 'localhost' }), false);
  assert.equal(canEnableDemoMode({ isBuildDisabled: false, isServeMode: false, hostname: 'localhost' }), false);
  assert.equal(
    canEnableDemoMode({
      isBuildDisabled: false,
      isServeMode: true,
      hostname: 'ais-dev-vbh6jt72t4dek5snhtt7jl-791267952374.asia-southeast1.run.app'
    }),
    false
  );
  assert.equal(
    canEnableDemoMode({ isBuildDisabled: false, isServeMode: true, hostname: 'sanskar-x.vercel.app' }),
    false
  );
  assert.equal(
    canEnableDemoMode({
      isBuildDisabled: false,
      isServeMode: true,
      hostname: 'localhost'
    }),
    true
  );
});

test('getDemoTestsForPreview fails closed to empty array in non-browser Node runtime', () => {
  assert.deepEqual(getDemoTestsForPreview(), []);
});

test('DEMO_TESTS includes exactly 1 demo test per category with 5 MCQs, 2 marks each, 8 min duration', () => {
  assert.equal(DEMO_TESTS.length, 6);

  const seenCategories = new Set<TestCategory>();
  for (const demoTest of DEMO_TESTS) {
    assert.equal(demoTest.isDemo, true);
    assert.equal(isDemoTestRecord(demoTest), true);
    assert.equal(demoTest.status, 'Published');
    assert.equal(demoTest.durationMinutes, 8);
    assert.equal(demoTest.totalQuestions, 5);
    assert.equal(demoTest.questions.length, 5);
    assert.equal(demoTest.marksPerCorrect, 2);
    assert.equal(demoTest.maxMarks, 10);
    assert.ok(!seenCategories.has(demoTest.category), `Duplicate category ${demoTest.category}`);
    seenCategories.add(demoTest.category);

    for (const q of demoTest.questions) {
      assert.equal(q.marks, 2);
      assert.ok(q.statement.trim().length >= 10);
      assert.ok(q.options.A.trim().length > 0);
      assert.ok(q.options.B.trim().length > 0);
      assert.ok(q.options.C.trim().length > 0);
      assert.ok(q.options.D.trim().length > 0);
      assert.ok(['A', 'B', 'C', 'D'].includes(q.correctAnswer));
      assert.ok(q.explanation.trim().length >= 10);
    }
  }

  for (const cat of ALL_CATEGORIES) {
    assert.ok(seenCategories.has(cat), `Missing demo category ${cat}`);
  }
});

test('evaluateTestAttempt scores demo tests accurately with Option E zero-penalty', () => {
  const dailyDemo = DEMO_TESTS[0];
  const attempt = evaluateTestAttempt({
    test: dailyDemo,
    studentId: 'demo-guest',
    studentName: 'Preview Guest',
    answers: {
      [dailyDemo.questions[0].id]: dailyDemo.questions[0].correctAnswer, // +2
      [dailyDemo.questions[1].id]: dailyDemo.questions[1].correctAnswer === 'A' ? 'B' : 'A', // -0.5
      [dailyDemo.questions[2].id]: 'E' // 0
    },
    questionStates: {},
    startedAt: '2026-01-01T10:00:00.000Z',
    nowMs: new Date('2026-01-01T10:03:00.000Z').getTime()
  });

  assert.equal(attempt.correctCount, 1);
  assert.equal(attempt.wrongCount, 1);
  assert.equal(attempt.unansweredCount, 3);
  assert.equal(attempt.obtainedMarks, 1.5);
  assert.equal(attempt.maxMarks, 10);
  assert.equal(attempt.accuracy, 50);
});
