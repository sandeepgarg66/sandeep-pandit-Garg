import test from 'node:test';
import assert from 'node:assert/strict';
import type { TestAttempt } from '../types/quiz.ts';
import { computeAttemptScorecardMetrics, formatSignedMarks, formatSignedPercent } from './scorecardMetrics.ts';
import { buildImmutableAttemptScorecard } from './privatePracticeState.ts';
import { computeScorePercentage, formatScorePercentage, formatStandingPercentile } from './testStanding.ts';

test('Phase 54 worked example: 1 correct, 1 wrong, 8 blank, +2/-0.5, max 20 => 1/10 (10%), 1.5/20 (7.5%), 50% attempted accuracy', () => {
  const metrics = computeAttemptScorecardMetrics({
    correctCount: 1,
    wrongCount: 1,
    unansweredCount: 8,
    obtainedMarks: 1.5,
    maxMarks: 20
  });

  assert.equal(metrics.totalQuestions, 10);
  assert.equal(metrics.correctTotalPercent, 10);
  assert.equal(metrics.correctTotalDisplay, '1/10 (10%)');

  assert.equal(metrics.obtainedMarks, 1.5);
  assert.equal(metrics.maxMarks, 20);
  assert.equal(metrics.scorePercentage, 7.5);
  assert.equal(metrics.marksDisplay, '1.5 / 20');
  assert.equal(metrics.scorePercentDisplay, '7.5%');

  assert.equal(metrics.attemptedCount, 2);
  assert.equal(metrics.attemptedAccuracy, 50);
  assert.equal(metrics.attemptedAccuracyDisplay, '50%');
  assert.equal(metrics.isZeroAttempted, false);
  assert.equal(metrics.attemptedAccuracyNote, '1/2 attempted');

  // Percentile remains independent server-derived value
  assert.equal(formatStandingPercentile(62.5), '62.5%');
  assert.equal(formatStandingPercentile(null), '—');
});

test('Phase 54 signed negative example: preserves negative obtainedMarks and negative score percentage without clamping', () => {
  const attempt: TestAttempt = {
    id: 'att_neg_1',
    testId: 'test_neg_1',
    testTitle: 'Negative Marking Check',
    category: 'Daily Test',
    subject: 'Polity',
    studentId: 'uid_student_neg',
    studentName: 'Student Neg',
    answers: {},
    questionStates: {},
    correctCount: 0,
    wrongCount: 2,
    unansweredCount: 8,
    obtainedMarks: -1,
    maxMarks: 20,
    accuracy: 0,
    timeTakenSeconds: 120,
    startedAt: '2026-12-01T00:00:00.000Z',
    submittedAt: '2026-12-01T00:02:00.000Z'
  };

  // buildImmutableAttemptScorecard must NOT clamp negative obtainedMarks to 0
  const card = buildImmutableAttemptScorecard(attempt, 'uid_student_neg', false);
  assert.ok(card);
  assert.equal(card.obtainedMarks, -1);
  assert.equal(card.maxMarks, 20);

  const metrics = computeAttemptScorecardMetrics(card);
  assert.equal(metrics.correctTotalDisplay, '0/10 (0%)');
  assert.equal(metrics.obtainedMarks, -1);
  assert.equal(metrics.marksDisplay, '-1 / 20');
  assert.equal(metrics.scorePercentage, -5);
  assert.equal(metrics.scorePercentDisplay, '-5%');
  assert.equal(metrics.attemptedAccuracyDisplay, '0%');
  assert.equal(metrics.isZeroAttempted, false);
  assert.equal(metrics.attemptedAccuracyNote, '0/2 attempted');

  // testStanding score % helper also preserves negative score without clamping
  assert.equal(computeScorePercentage(-1, 20), -5);
  assert.equal(formatScorePercentage(-5), '-5%');
  assert.equal(formatSignedMarks(-0.5), '-0.5');
  assert.equal(formatSignedPercent(-2.5), '-2.5%');
  assert.equal(formatSignedMarks(-0), '0');
  assert.equal(formatSignedPercent(-0), '0%');
});

test('Phase 54 zero attempted example: displays 0% with explicit No attempted label and avoids NaN', () => {
  const metrics = computeAttemptScorecardMetrics({
    correctCount: 0,
    wrongCount: 0,
    unansweredCount: 10,
    obtainedMarks: 0,
    maxMarks: 20
  });

  assert.equal(metrics.totalQuestions, 10);
  assert.equal(metrics.correctTotalDisplay, '0/10 (0%)');
  assert.equal(metrics.marksDisplay, '0 / 20');
  assert.equal(metrics.scorePercentDisplay, '0%');
  assert.equal(metrics.attemptedCount, 0);
  assert.equal(metrics.attemptedAccuracy, 0);
  assert.equal(metrics.attemptedAccuracyDisplay, '0%');
  assert.equal(metrics.isZeroAttempted, true);
  assert.match(metrics.attemptedAccuracyNote || '', /no attempted/i);
});

test('Phase 54 unknown / missing / corrupt counts show dash and never invent zero', () => {
  const allMissing = computeAttemptScorecardMetrics({
    correctCount: undefined,
    wrongCount: undefined,
    unansweredCount: undefined,
    obtainedMarks: 5,
    maxMarks: 20
  });
  assert.equal(allMissing.correctTotalDisplay, '—');
  assert.equal(allMissing.attemptedAccuracyDisplay, '—');
  assert.equal(allMissing.correctCountDisplay, '—');
  assert.equal(allMissing.wrongCountDisplay, '—');
  assert.equal(allMissing.unansweredCountDisplay, '—');
  assert.equal(allMissing.marksDisplay, '5 / 20');
  assert.equal(allMissing.scorePercentDisplay, '25%');

  // Missing unansweredCount without persisted totalQuestions => cannot trust total, attempted accuracy still valid
  const missingUnanswered = computeAttemptScorecardMetrics({
    correctCount: 1,
    wrongCount: 1,
    unansweredCount: undefined,
    obtainedMarks: 1.5,
    maxMarks: 20
  });
  assert.equal(missingUnanswered.totalQuestions, null);
  assert.equal(missingUnanswered.correctTotalDisplay, '—');
  assert.equal(missingUnanswered.attemptedAccuracyDisplay, '50%');

  // Persisted totalQuestions allows Correct / Total even when unansweredCount is absent
  const withPersistedTotal = computeAttemptScorecardMetrics({
    correctCount: 1,
    wrongCount: 1,
    unansweredCount: undefined,
    totalQuestions: 10,
    obtainedMarks: 1.5,
    maxMarks: 20
  });
  assert.equal(withPersistedTotal.totalQuestions, 10);
  assert.equal(withPersistedTotal.correctTotalDisplay, '1/10 (10%)');

  // Non-finite, zero maxMarks, and inconsistent counts never produce NaN/Infinity
  const badData = computeAttemptScorecardMetrics({
    correctCount: Number.NaN,
    wrongCount: -1,
    unansweredCount: 2.5,
    obtainedMarks: Number.POSITIVE_INFINITY,
    maxMarks: 0
  });
  assert.equal(badData.correctTotalDisplay, '—');
  assert.equal(badData.marksDisplay, '—');
  assert.equal(badData.scorePercentDisplay, '—');
  assert.equal(badData.attemptedAccuracyDisplay, '—');

  // buildImmutableAttemptScorecard must not invent 0 for missing counts
  const legacyCard = buildImmutableAttemptScorecard(
    {
      id: 'att_legacy',
      testId: 'test_legacy',
      testTitle: 'Legacy Attempt',
      category: 'Daily Test',
      subject: 'GS',
      studentId: 'uid_legacy',
      studentName: 'Legacy User',
      answers: {},
      questionStates: {},
      correctCount: undefined as unknown as number,
      wrongCount: undefined as unknown as number,
      unansweredCount: undefined as unknown as number,
      obtainedMarks: 4,
      maxMarks: 10,
      accuracy: 0,
      timeTakenSeconds: 60,
      startedAt: '2026-12-01T00:00:00.000Z',
      submittedAt: '2026-12-01T00:01:00.000Z'
    },
    'uid_legacy',
    false
  );
  assert.ok(legacyCard);
  assert.equal(legacyCard.correctCount, undefined);
  assert.equal(legacyCard.wrongCount, undefined);
  assert.equal(legacyCard.unansweredCount, undefined);
  const legacyMetrics = computeAttemptScorecardMetrics(legacyCard);
  assert.equal(legacyMetrics.correctTotalDisplay, '—');
  assert.equal(legacyMetrics.attemptedAccuracyDisplay, '—');
  assert.equal(legacyMetrics.marksDisplay, '4 / 10');
  assert.equal(legacyMetrics.scorePercentDisplay, '40%');
});
