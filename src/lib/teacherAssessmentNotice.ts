import type { Test } from '../types/quiz';
import { roundMarks } from './questionMarks';

export interface SubmittedAssessmentSummary {
  totalQuestions: number;
  maxMarks: number;
}

type SavedAssessmentCountSource = Partial<
  Pick<Test, 'questions' | 'totalQuestions' | 'maxMarks' | 'questionStorage'>
>;

function toPositiveInteger(value: unknown): number | null {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return null;
  }
  const intVal = Math.trunc(num);
  return intVal > 0 && intVal === num ? intVal : null;
}

function toPositiveMarks(value: unknown): number | null {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return null;
  }
  return roundMarks(num);
}

/**
 * Resolves the verified question count and max marks to show after creating an assessment.
 * Prefers the saved assessment metadata returned after persistence — including chunked tests
 * where `questions` is intentionally empty (`[]`) on the main test document.
 */
export function resolveSubmittedAssessmentSummary(
  savedTest: SavedAssessmentCountSource | null | undefined,
  fallback: SubmittedAssessmentSummary
): SubmittedAssessmentSummary {
  const fallbackQuestions = toPositiveInteger(fallback?.totalQuestions) ?? 0;
  const fallbackMarks = toPositiveMarks(fallback?.maxMarks) ?? 0;

  if (!savedTest) {
    return {
      totalQuestions: fallbackQuestions,
      maxMarks: fallbackMarks
    };
  }

  const savedTotalQuestions = toPositiveInteger(savedTest.totalQuestions);
  const inlineQuestionCount = Array.isArray(savedTest.questions)
    ? toPositiveInteger(savedTest.questions.length)
    : null;

  const isChunked = savedTest.questionStorage === 'chunks';
  const totalQuestions = isChunked
    ? (savedTotalQuestions ?? fallbackQuestions)
    : (savedTotalQuestions ?? inlineQuestionCount ?? fallbackQuestions);

  const maxMarks = toPositiveMarks(savedTest.maxMarks) ?? fallbackMarks;

  return {
    totalQuestions,
    maxMarks
  };
}

/**
 * Formats the Teacher assessment creation confirmation banner using the verified snapshot
 * so resetting the form selection never displays "0 questions".
 */
export function formatAssessmentCreatedNotice(summary: SubmittedAssessmentSummary): string {
  const count = Math.max(0, Math.trunc(Number(summary?.totalQuestions) || 0));
  const questionLabel = count === 1 ? '1 question' : `${count} questions`;
  const marks = toPositiveMarks(summary?.maxMarks);
  const marksSuffix = marks !== null ? ` (${marks} ${marks === 1 ? 'mark' : 'marks'})` : '';

  return `Assessment created successfully with ${questionLabel}${marksSuffix}! Submitted to Admin for verification and publishing.`;
}
