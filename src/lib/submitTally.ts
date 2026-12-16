export interface ExamSubmitTally {
  total: number;
  answeredCount: number; // A–D only (evaluated for scoring)
  optionECount: number; // Option E (explicit OMR no-response)
  unansweredCount: number; // Blank / unvisited
  totalUnattemptedForScoring: number; // optionECount + unansweredCount (0 marks, 0 penalty)
  markedCount: number; // Flagged for review
}

/**
 * Computes official pre-submit tally complying with 5-option OMR standards:
 * - Option E counts as unattempted for scoring (0 marks, 0 penalty)
 * - Only A–D count as answered for scoring
 * - Preserves actual 'E' selection in student answers
 */
export function computeExamSubmitTally(
  questions: Array<{ id: string }>,
  answers: Record<string, string | undefined>,
  questionStates: Record<string, string | undefined>
): ExamSubmitTally {
  let answeredCount = 0;
  let optionECount = 0;
  let unansweredCount = 0;
  let markedCount = 0;

  questions.forEach((q) => {
    const ans = answers[q.id];
    const state = questionStates[q.id];

    if (ans === 'A' || ans === 'B' || ans === 'C' || ans === 'D') {
      answeredCount++;
    } else if (ans === 'E') {
      optionECount++;
    } else {
      unansweredCount++;
    }

    if (state === 'marked_for_review' || state === 'answered_and_marked') {
      markedCount++;
    }
  });

  return {
    total: questions.length,
    answeredCount,
    optionECount,
    unansweredCount,
    totalUnattemptedForScoring: optionECount + unansweredCount,
    markedCount
  };
}
