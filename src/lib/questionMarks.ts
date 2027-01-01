export const DEFAULT_QUESTION_MARKS = 1;
export const MAX_QUESTION_MARKS = 1000;

/**
 * Fixed official marking scheme for all NEW official assessments:
 * +1 mark per correct answer, exactly -0.33 marks per wrong answer (not 1/3),
 * and 0 marks / 0 penalty for Option E or unanswered questions.
 */
export const OFFICIAL_NEW_TEST_MARKS_PER_CORRECT = 1;
export const OFFICIAL_NEW_TEST_NEGATIVE_MARKS = 0.33;
export const OFFICIAL_NEW_TEST_NEGATIVE_ENABLED = true;

export interface FixedOfficialMarkingPayload<T> {
  questions: Array<T & { marks: number }>;
  totalQuestions: number;
  maxMarks: number;
  marksPerCorrect: number;
  negativeMarkingEnabled: true;
  negativeMarks: number;
}

/**
 * Normalizes a NEW official paper's questions and test-level marking metadata to
 * the fixed +1 / -0.33 / Option E = 0 scheme without mutating source objects.
 */
export function applyOfficialFixedMarkingScheme<T extends { marks?: unknown }>(
  questions: ReadonlyArray<T> | null | undefined
): FixedOfficialMarkingPayload<T> {
  const list = Array.isArray(questions) ? questions : [];
  const normalizedQuestions = list.map(q => ({
    ...q,
    marks: OFFICIAL_NEW_TEST_MARKS_PER_CORRECT
  }));
  const totalQuestions = normalizedQuestions.length;
  return {
    questions: normalizedQuestions,
    totalQuestions,
    maxMarks: roundMarks(totalQuestions * OFFICIAL_NEW_TEST_MARKS_PER_CORRECT),
    marksPerCorrect: OFFICIAL_NEW_TEST_MARKS_PER_CORRECT,
    negativeMarkingEnabled: OFFICIAL_NEW_TEST_NEGATIVE_ENABLED,
    negativeMarks: OFFICIAL_NEW_TEST_NEGATIVE_MARKS
  };
}

export function roundMarks(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Parses a strictly positive finite number for question marks.
 * Returns null for zero, negative values, NaN, Infinity, non-numeric strings, or > 1000.
 */
export function parsePositiveMarks(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0 || raw > MAX_QUESTION_MARKS) return null;
    return roundMarks(raw);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_QUESTION_MARKS) return null;
    return roundMarks(parsed);
  }
  return null;
}

/**
 * Validates teacher-entered question marks strictly (positive numbers only).
 */
export function validatePositiveMarks(raw: unknown): {
  valid: boolean;
  value?: number;
  error?: string;
} {
  const parsed = parsePositiveMarks(raw);
  if (parsed === null) {
    return {
      valid: false,
      error:
        'कृपया प्रश्न के लिए 0 से बड़ा मान्य सकारात्मक अंक (positive number) दर्ज करें (जैसे 1, 1.5, 2)। (Marks must be a positive number greater than 0 and <= 1000.)'
    };
  }
  return { valid: true, value: parsed };
}

/**
 * Resolves a question's marks while preserving existing positive marks
 * and safely defaulting missing/invalid legacy marks to 1.
 */
export function resolveQuestionMarks(
  rawMarks: unknown,
  fallback: number = DEFAULT_QUESTION_MARKS
): number {
  const explicit = parsePositiveMarks(rawMarks);
  if (explicit !== null) return explicit;

  const fallbackValid = parsePositiveMarks(fallback);
  return fallbackValid ?? DEFAULT_QUESTION_MARKS;
}

/**
 * Calculates total marks of a test strictly as the sum of all its questions' marks.
 * Falls back to `fallbackIfEmpty` only when the test has zero loaded questions.
 */
export function calculateTestTotalMarks(
  questions: ReadonlyArray<{ marks?: unknown }> | null | undefined,
  fallbackIfEmpty: number = 0
): number {
  if (!questions || questions.length === 0) {
    return parsePositiveMarks(fallbackIfEmpty) ?? 0;
  }
  const sum = questions.reduce((acc, q) => acc + resolveQuestionMarks(q?.marks, DEFAULT_QUESTION_MARKS), 0);
  return roundMarks(sum);
}

export interface TestMarkingSchemeSummary {
  totalMarks: number;
  minMark: number;
  maxMark: number;
  isUniform: boolean;
}

/**
 * Summarizes uniform vs per-question variable marking across a test's questions.
 */
export function summarizeTestMarkingScheme(
  questions: ReadonlyArray<{ marks?: unknown }> | null | undefined,
  fallbackPerQuestion: number = DEFAULT_QUESTION_MARKS
): TestMarkingSchemeSummary {
  const safeFallback = resolveQuestionMarks(fallbackPerQuestion, DEFAULT_QUESTION_MARKS);
  if (!questions || questions.length === 0) {
    return {
      totalMarks: 0,
      minMark: safeFallback,
      maxMark: safeFallback,
      isUniform: true
    };
  }

  let total = 0;
  let minMark = Infinity;
  let maxMark = -Infinity;

  for (const q of questions) {
    const m = resolveQuestionMarks(q?.marks, DEFAULT_QUESTION_MARKS);
    total += m;
    if (m < minMark) minMark = m;
    if (m > maxMark) maxMark = m;
  }

  return {
    totalMarks: roundMarks(total),
    minMark: roundMarks(minMark),
    maxMark: roundMarks(maxMark),
    isUniform: Math.abs(maxMark - minMark) < 0.001
  };
}

export function formatMarksBadge(marks: unknown): string {
  const resolved = resolveQuestionMarks(marks, DEFAULT_QUESTION_MARKS);
  return `${resolved} ${resolved === 1 ? 'Mark' : 'Marks'}`;
}

export interface MarkingSchemeTier {
  marks: number;
  count: number;
}

export interface DetailedMarkingScheme {
  totalMarks: number;
  questionCount: number;
  minMark: number;
  maxMark: number;
  isUniform: boolean;
  tiers: MarkingSchemeTier[];
  negativeMarkingEnabled: boolean;
  negativeMarks: number;
  positiveDisplay: string;
  negativeDisplay: string;
  optionELabel: string;
}

/**
 * Formats wrong-answer deduction accurately using the Unicode minus sign (−).
 * Returns "0" when negative marking is disabled or the configured deduction is zero/invalid.
 */
export function formatNegativePenalty(
  negativeMarkingEnabled: boolean | undefined,
  rawNegativeMarks: unknown
): string {
  if (!negativeMarkingEnabled) return '0';
  const parsed = Number(rawNegativeMarks);
  if (!Number.isFinite(parsed) || parsed <= 0) return '0';
  return `−${roundMarks(parsed)}`;
}

/**
 * Builds an authoritative pre-test marking scheme breakdown from the paper's questions
 * and configured negative marking rule. Accurately represents both uniform and mixed
 * per-question mark weights without hardcoding any value.
 */
export function buildDetailedMarkingScheme(
  questions: ReadonlyArray<{ marks?: unknown }> | null | undefined,
  options?: {
    fallbackPerQuestion?: number;
    fallbackMaxMarks?: number;
    negativeMarkingEnabled?: boolean;
    negativeMarks?: unknown;
  }
): DetailedMarkingScheme {
  const safeFallback = resolveQuestionMarks(options?.fallbackPerQuestion, DEFAULT_QUESTION_MARKS);
  const negativeEnabled = Boolean(options?.negativeMarkingEnabled);
  const rawNeg = Number(options?.negativeMarks);
  const effectiveNeg = negativeEnabled && Number.isFinite(rawNeg) && rawNeg > 0 ? roundMarks(rawNeg) : 0;
  const negativeDisplay = formatNegativePenalty(negativeEnabled, effectiveNeg);
  const list = Array.isArray(questions) ? questions : [];

  if (list.length === 0) {
    const fallbackTotal = parsePositiveMarks(options?.fallbackMaxMarks) ?? 0;
    return {
      totalMarks: fallbackTotal,
      questionCount: 0,
      minMark: safeFallback,
      maxMark: safeFallback,
      isUniform: true,
      tiers: [{ marks: safeFallback, count: 0 }],
      negativeMarkingEnabled: effectiveNeg > 0,
      negativeMarks: effectiveNeg,
      positiveDisplay: `+${safeFallback}`,
      negativeDisplay,
      optionELabel: '0 marks (no penalty)'
    };
  }

  const counts = new Map<number, number>();
  let total = 0;
  let minMark = Infinity;
  let maxMark = -Infinity;

  for (const q of list) {
    const m = roundMarks(resolveQuestionMarks(q?.marks, safeFallback));
    total += m;
    if (m < minMark) minMark = m;
    if (m > maxMark) maxMark = m;
    counts.set(m, (counts.get(m) ?? 0) + 1);
  }

  const tiers: MarkingSchemeTier[] = Array.from(counts.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([marks, count]) => ({ marks, count }));

  const isUniform = tiers.length <= 1;
  const safeMin = Number.isFinite(minMark) ? roundMarks(minMark) : safeFallback;
  const safeMax = Number.isFinite(maxMark) ? roundMarks(maxMark) : safeFallback;
  const positiveDisplay = isUniform
    ? `+${safeMin}`
    : tiers.map(t => `${t.count}Q × +${t.marks}`).join(', ');

  return {
    totalMarks: roundMarks(total),
    questionCount: list.length,
    minMark: safeMin,
    maxMark: safeMax,
    isUniform,
    tiers,
    negativeMarkingEnabled: effectiveNeg > 0,
    negativeMarks: effectiveNeg,
    positiveDisplay,
    negativeDisplay,
    optionELabel: '0 marks (no penalty)'
  };
}

