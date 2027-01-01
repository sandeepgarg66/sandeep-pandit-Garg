/**
 * Shared authoritative display calculations for immutable attempt scorecards
 * and duplicate result views. Never modifies grading, stored marks, or ranking.
 */

export interface ScorecardMetricInput {
  correctCount?: unknown;
  wrongCount?: unknown;
  unansweredCount?: unknown;
  totalQuestions?: unknown;
  obtainedMarks?: unknown;
  maxMarks?: unknown;
}

export interface ComputedScorecardMetrics {
  correctCount: number | null;
  wrongCount: number | null;
  unansweredCount: number | null;
  totalQuestions: number | null;
  correctTotalPercent: number | null;
  /** e.g. "1/10 (10%)" or "—" when counts/total are unknown */
  correctTotalDisplay: string;

  /** Authoritative signed obtained marks (negative preserved, -0 normalized to 0) */
  obtainedMarks: number | null;
  maxMarks: number | null;
  /** Unclamped signed percentage: obtainedMarks / maxMarks * 100 */
  scorePercentage: number | null;
  /** e.g. "1.5 / 20", "-1 / 20", "0 / 20", or "—" */
  marksDisplay: string;
  /** e.g. "7.5%", "-5%", "0%", or "—" */
  scorePercentDisplay: string;

  attemptedCount: number | null;
  /** correct / (correct + wrong) * 100, excluding Option E / blank */
  attemptedAccuracy: number | null;
  /** e.g. "50%", "0%", or "—" when counts are missing */
  attemptedAccuracyDisplay: string;
  /** True when both correct and wrong are valid and sum to 0 */
  isZeroAttempted: boolean;
  /** Concise Hindi/English sub-label (e.g. "कोई प्रयास नहीं / No attempted" or "1/2 attempted") */
  attemptedAccuracyNote: string | null;

  correctCountDisplay: string;
  wrongCountDisplay: string;
  unansweredCountDisplay: string;
}

function normalizeNegativeZero(value: number): number {
  return value === 0 || Object.is(value, -0) ? 0 : value;
}

export function roundScorecardMarks(value: number): number {
  return normalizeNegativeZero(Math.round(value * 100) / 100);
}

export function roundScorecardPercent(value: number): number {
  return normalizeNegativeZero(Math.round(value * 10) / 10);
}

export function parseNonNegativeCount(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0 || !Number.isInteger(value)) return null;
  return value;
}

export function parseSignedFiniteNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return normalizeNegativeZero(value);
}

export function parsePositiveFiniteNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

export function formatSignedMarks(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return String(roundScorecardMarks(value));
}

export function formatSignedPercent(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `${roundScorecardPercent(value)}%`;
}

/**
 * Computes all scorecard display metrics cleanly without inventing zeros,
 * clamping negative scores/percentages, or producing NaN/Infinity.
 */
export function computeAttemptScorecardMetrics(
  input: ScorecardMetricInput | null | undefined
): ComputedScorecardMetrics {
  const safe = input && typeof input === 'object' ? input : {};

  const correctCount = parseNonNegativeCount(safe.correctCount);
  const wrongCount = parseNonNegativeCount(safe.wrongCount);
  const unansweredCount = parseNonNegativeCount(safe.unansweredCount);

  const persistedTotalRaw = parseNonNegativeCount(safe.totalQuestions);
  const persistedTotal = persistedTotalRaw !== null && persistedTotalRaw > 0 ? persistedTotalRaw : null;

  const summedTotal =
    correctCount !== null && wrongCount !== null && unansweredCount !== null
      ? correctCount + wrongCount + unansweredCount
      : null;
  const totalQuestions =
    persistedTotal !== null
      ? persistedTotal
      : summedTotal !== null && summedTotal > 0
      ? summedTotal
      : null;

  const canComputeCorrectTotalPercent =
    correctCount !== null && totalQuestions !== null && totalQuestions > 0 && correctCount <= totalQuestions;
  const correctTotalPercent = canComputeCorrectTotalPercent
    ? roundScorecardPercent((correctCount / totalQuestions) * 100)
    : null;
  const correctTotalDisplay = canComputeCorrectTotalPercent
    ? `${correctCount}/${totalQuestions} (${correctTotalPercent}%)`
    : '—';

  const obtainedMarksRaw = parseSignedFiniteNumber(safe.obtainedMarks);
  const obtainedMarks = obtainedMarksRaw !== null ? roundScorecardMarks(obtainedMarksRaw) : null;
  const maxMarksRaw = parsePositiveFiniteNumber(safe.maxMarks);
  const maxMarks = maxMarksRaw !== null ? roundScorecardMarks(maxMarksRaw) : null;

  const marksDisplay =
    obtainedMarks !== null && maxMarks !== null
      ? `${formatSignedMarks(obtainedMarks)} / ${formatSignedMarks(maxMarks)}`
      : obtainedMarks !== null
      ? `${formatSignedMarks(obtainedMarks)} / —`
      : '—';

  const scorePercentage =
    obtainedMarks !== null && maxMarks !== null
      ? roundScorecardPercent((obtainedMarks / maxMarks) * 100)
      : null;
  const scorePercentDisplay = formatSignedPercent(scorePercentage);

  const attemptedCount =
    correctCount !== null && wrongCount !== null ? correctCount + wrongCount : null;
  const isZeroAttempted = attemptedCount === 0;

  let attemptedAccuracy: number | null = null;
  let attemptedAccuracyDisplay = '—';
  let attemptedAccuracyNote: string | null = null;

  if (attemptedCount !== null) {
    if (attemptedCount === 0) {
      attemptedAccuracy = 0;
      attemptedAccuracyDisplay = '0%';
      attemptedAccuracyNote = 'कोई प्रयास नहीं / No attempted';
    } else {
      attemptedAccuracy = roundScorecardPercent((correctCount! / attemptedCount) * 100);
      attemptedAccuracyDisplay = `${attemptedAccuracy}%`;
      attemptedAccuracyNote = `${correctCount}/${attemptedCount} attempted`;
    }
  }

  return {
    correctCount,
    wrongCount,
    unansweredCount,
    totalQuestions,
    correctTotalPercent,
    correctTotalDisplay,
    obtainedMarks,
    maxMarks,
    scorePercentage,
    marksDisplay,
    scorePercentDisplay,
    attemptedCount,
    attemptedAccuracy,
    attemptedAccuracyDisplay,
    isZeroAttempted,
    attemptedAccuracyNote,
    correctCountDisplay: correctCount !== null ? String(correctCount) : '—',
    wrongCountDisplay: wrongCount !== null ? String(wrongCount) : '—',
    unansweredCountDisplay: unansweredCount !== null ? String(unansweredCount) : '—'
  };
}
