import test from 'node:test';
import assert from 'node:assert/strict';
import type { Question, Test } from '../types/quiz.ts';
import {
  evaluateCandidateTestEligibility,
  evaluateEducatorTestHealth,
  filterEligibleCandidatePublishedTests,
  isEligibleCandidatePublishedTest,
  shouldShowHomepageBanner
} from './testEligibility.ts';

function makeQuestion(id: string, marks = 2): Question {
  return {
    id,
    statement: `Sample factual question ${id}?`,
    options: { A: 'Option A', B: 'Option B', C: 'Option C', D: 'Option D' },
    correctAnswer: 'A',
    explanation: 'Explanation text',
    subject: 'Polity',
    topic: 'Parliament',
    difficulty: 'Medium',
    marks
  };
}

function makeValidPublishedTest(overrides: Partial<Test> = {}): Test {
  const questions = overrides.questions || [makeQuestion('q1', 2), makeQuestion('q2', 2)];
  return {
    id: 'test-valid-1',
    title: 'UPPCS Prelims Full Polity Drill',
    description: 'Verified UPSC/UPPCS standard assessment.',
    category: 'Daily Test',
    subject: 'Polity',
    topic: 'Constitution',
    durationMinutes: 30,
    totalQuestions: questions.length,
    marksPerCorrect: 2,
    maxMarks: questions.length * 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.66,
    questions,
    createdBy: 'teacher-1',
    createdAt: '2026-01-10T10:00:00.000Z',
    status: 'Published',
    hasPrivateAnswerKeys: true,
    questionStorage: 'inline',
    chunkCount: 0,
    ...overrides
  };
}

test('rejects legacy 0, 0, 2, 1-question broken/unmigrated records from candidate catalog', () => {
  const legacyZeroA = makeValidPublishedTest({
    id: 'legacy-0-a',
    questions: [],
    totalQuestions: 0,
    maxMarks: 0,
    hasPrivateAnswerKeys: false
  });
  const legacyZeroB = makeValidPublishedTest({
    id: 'legacy-0-b',
    questions: [],
    totalQuestions: 5,
    maxMarks: 10,
    hasPrivateAnswerKeys: true
  });
  const legacyTwoUnmigrated = makeValidPublishedTest({
    id: 'legacy-2-unmigrated',
    hasPrivateAnswerKeys: false
  });
  const legacyOneMismatch = makeValidPublishedTest({
    id: 'legacy-1-mismatch',
    questions: [makeQuestion('q1', 2)],
    totalQuestions: 2,
    maxMarks: 4,
    hasPrivateAnswerKeys: true
  });
  const validLive = makeValidPublishedTest({ id: 'live-ready-1' });

  const eligible = filterEligibleCandidatePublishedTests([
    legacyZeroA,
    legacyZeroB,
    legacyTwoUnmigrated,
    legacyOneMismatch,
    validLive
  ]);

  assert.deepEqual(
    eligible.map(t => t.id),
    ['live-ready-1']
  );

  assert.deepEqual(evaluateCandidateTestEligibility(legacyZeroA).reasons, [
    'unmigrated_legacy_keys',
    'empty_questions'
  ]);
  assert.deepEqual(evaluateCandidateTestEligibility(legacyZeroB).reasons, [
    'empty_questions',
    'count_mismatch'
  ]);
  assert.equal(
    evaluateCandidateTestEligibility(legacyTwoUnmigrated).reasons.includes('unmigrated_legacy_keys'),
    true
  );
  assert.equal(
    evaluateCandidateTestEligibility(legacyOneMismatch).reasons.includes('count_mismatch'),
    true
  );
});

test('rejects demo tests unless explicitly opted into local dev preview, and checks marks/options/schedule', () => {
  const demoTest = makeValidPublishedTest({
    id: 'demo-daily-1',
    isDemo: true,
    hasPrivateAnswerKeys: false
  });
  assert.equal(isEligibleCandidatePublishedTest(demoTest), false);
  assert.equal(isEligibleCandidatePublishedTest(demoTest, { allowDemo: true }), true);

  const marksMismatch = makeValidPublishedTest({
    id: 'bad-marks',
    maxMarks: 99
  });
  assert.equal(
    evaluateCandidateTestEligibility(marksMismatch).reasons.includes('marks_mismatch'),
    true
  );

  const missingOption = makeValidPublishedTest({
    id: 'bad-option',
    questions: [
      {
        ...makeQuestion('q1', 2),
        options: { A: 'Yes', B: 'No', C: '   ', D: 'None' }
      }
    ],
    totalQuestions: 1,
    maxMarks: 2
  });
  assert.equal(
    evaluateCandidateTestEligibility(missingOption).reasons.includes('invalid_question_structure'),
    true
  );

  const duplicateQuestionId = makeValidPublishedTest({
    id: 'dup-q',
    questions: [makeQuestion('q1', 2), makeQuestion('q1', 2)],
    totalQuestions: 2,
    maxMarks: 4
  });
  assert.equal(
    evaluateCandidateTestEligibility(duplicateQuestionId).reasons.includes('duplicate_question_id'),
    true
  );

  const badDuration = makeValidPublishedTest({ id: 'bad-dur', durationMinutes: 0 });
  assert.equal(
    evaluateCandidateTestEligibility(badDuration).reasons.includes('invalid_duration'),
    true
  );

  const expiredWindow = makeValidPublishedTest({
    id: 'expired-window',
    startDate: '2026-01-01',
    endDate: '2026-01-15'
  });
  assert.equal(
    evaluateCandidateTestEligibility(expiredWindow, {
      nowMs: Date.parse('2026-02-01T12:00:00.000Z')
    }).reasons.includes('outside_schedule_window'),
    true
  );
  assert.equal(
    isEligibleCandidatePublishedTest(expiredWindow, {
      nowMs: Date.parse('2026-01-10T12:00:00.000Z')
    }),
    true
  );
});

test('validates 50-question chunked tests with accurate chunkCount and marks', () => {
  const qs = Array.from({ length: 50 }, (_, idx) => makeQuestion(`q-${idx + 1}`, 1));
  const chunkedValid = makeValidPublishedTest({
    id: 'chunked-50',
    questionStorage: 'chunks',
    chunkCount: 2,
    totalQuestions: 50,
    maxMarks: 50,
    questions: qs
  });
  assert.equal(isEligibleCandidatePublishedTest(chunkedValid), true);

  const chunkCountMismatch = { ...chunkedValid, chunkCount: 1 };
  assert.equal(
    evaluateCandidateTestEligibility(chunkCountMismatch).reasons.includes('chunk_metadata_mismatch'),
    true
  );
});

test('evaluateEducatorTestHealth preserves educator visibility with actionable statuses', () => {
  const draft = makeValidPublishedTest({ id: 'd1', status: 'Draft' });
  const unmigrated = makeValidPublishedTest({ id: 'u1', hasPrivateAnswerKeys: false });
  const empty = makeValidPublishedTest({
    id: 'e1',
    questions: [],
    totalQuestions: 0,
    maxMarks: 0
  });
  const mismatch = makeValidPublishedTest({ id: 'm1', maxMarks: 999 });
  const ready = makeValidPublishedTest({ id: 'r1' });

  assert.equal(evaluateEducatorTestHealth(draft).code, 'unpublished');
  assert.equal(evaluateEducatorTestHealth(unmigrated).code, 'unmigrated_legacy');
  assert.equal(evaluateEducatorTestHealth(empty).code, 'empty_questions');
  assert.equal(evaluateEducatorTestHealth(mismatch).code, 'count_or_marks_mismatch');
  assert.equal(evaluateEducatorTestHealth(ready).code, 'ready');
});

test('shouldShowHomepageBanner suppresses misleading LIVE banner when zero live tests or catalog errored', () => {
  assert.equal(
    shouldShowHomepageBanner({
      platformSettings: {
        isBannerActive: true,
        bannerAnnouncement: 'Grand All-India Mock Test Series is LIVE — Attempt Now!'
      },
      readyPublishedCount: 0,
      hasError: false
    }),
    false
  );

  assert.equal(
    shouldShowHomepageBanner({
      platformSettings: {
        isBannerActive: true,
        bannerAnnouncement: 'Grand All-India Mock Test Series is LIVE — Attempt Now!'
      },
      readyPublishedCount: 3,
      hasError: false
    }),
    true
  );

  assert.equal(
    shouldShowHomepageBanner({
      platformSettings: {
        isBannerActive: true,
        bannerAnnouncement: 'Weekly Polity Test Live'
      },
      readyPublishedCount: 2,
      hasError: true
    }),
    false
  );

  assert.equal(
    shouldShowHomepageBanner({
      platformSettings: {
        isBannerActive: true,
        bannerAnnouncement: 'Scheduled portal update tonight at 11 PM IST.'
      },
      readyPublishedCount: 0,
      hasError: false
    }),
    true
  );

  assert.equal(
    shouldShowHomepageBanner({
      platformSettings: {
        isBannerActive: true,
        bannerAnnouncement: 'Grand All-India Mock Test Series is LIVE — Attempt Now!'
      },
      readyPublishedCount: 3,
      hasError: false,
      officialExamServerReady: false
    }),
    false
  );
});

