import test from 'node:test';
import assert from 'node:assert/strict';
import { computeExamSubmitTally } from './submitTally';

test('computeExamSubmitTally counts Option E as unattempted for scoring distinct from A–D', () => {
  const questions = [
    { id: 'q1' },
    { id: 'q2' },
    { id: 'q3' },
    { id: 'q4' },
    { id: 'q5' },
    { id: 'q6' }
  ];

  const answers = {
    q1: 'A',
    q2: 'B',
    q3: 'E', // Option E (Unattempted)
    q4: 'E', // Option E (Unattempted)
    q5: 'D'
    // q6 is omitted / blank
  };

  const questionStates = {
    q1: 'answered',
    q2: 'answered_and_marked',
    q3: 'answered',
    q4: 'marked_for_review',
    q5: 'answered',
    q6: 'not_visited'
  };

  const tally = computeExamSubmitTally(questions, answers, questionStates);

  assert.equal(tally.total, 6, 'Total questions should be 6');
  assert.equal(tally.answeredCount, 3, 'Answered (A–D only) should be 3 (q1, q2, q5)');
  assert.equal(tally.optionECount, 2, 'Option E count should be 2 (q3, q4)');
  assert.equal(tally.unansweredCount, 1, 'Blank count should be 1 (q6)');
  assert.equal(
    tally.totalUnattemptedForScoring,
    3,
    'Total unattempted for scoring should be 3 (Option E + Blank)'
  );
  assert.equal(
    tally.markedCount,
    2,
    'Marked count should be 2 (q2 answered_and_marked, q4 marked_for_review)'
  );
});

test('computeExamSubmitTally handles empty exams and all Option E selections', () => {
  const questions = [{ id: 'q1' }, { id: 'q2' }];
  const allE = { q1: 'E', q2: 'E' };
  const states = {};

  const tally = computeExamSubmitTally(questions, allE, states);

  assert.equal(tally.total, 2);
  assert.equal(tally.answeredCount, 0, 'No A–D answers should be counted');
  assert.equal(tally.optionECount, 2);
  assert.equal(tally.unansweredCount, 0);
  assert.equal(tally.totalUnattemptedForScoring, 2);
  assert.equal(tally.markedCount, 0);
});
