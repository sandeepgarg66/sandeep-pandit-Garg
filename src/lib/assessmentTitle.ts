import type { Test } from '../types/quiz';

const PLACEHOLDER_TITLE = /^(?:untitled(?:\s+(?:assessment|test))?|new\s+(?:assessment|test)|test\s+title)$/i;

/** Gives candidates a useful label without modifying the stored assessment. */
export function getAssessmentDisplayTitle(
  test: Pick<Test, 'title' | 'subject' | 'topic'>
): string {
  const title = test.title?.trim();
  if (title && !PLACEHOLDER_TITLE.test(title)) return title;

  const details = [test.subject?.trim(), test.topic?.trim()].filter(Boolean).join(' • ');
  return details || 'Assessment details pending';
}
