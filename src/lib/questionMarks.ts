export const DEFAULT_QUESTION_MARKS = 1;
export const MAX_QUESTION_MARKS = 1000;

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
