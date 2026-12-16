import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_QUESTION_MARKS,
  parsePositiveMarks,
  validatePositiveMarks,
  resolveQuestionMarks,
  calculateTestTotalMarks,
  summarizeTestMarkingScheme,
  formatMarksBadge
} from './questionMarks.ts';

test('DEFAULT_QUESTION_MARKS is 1 and validatePositiveMarks accepts positive numbers only', () => {
  assert.equal(DEFAULT_QUESTION_MARKS, 1);

  assert.equal(parsePositiveMarks(1), 1);
  assert.equal(parsePositiveMarks('2.5'), 2.5);
  assert.equal(parsePositiveMarks(0.5), 0.5);
  assert.equal(parsePositiveMarks(0), null);
  assert.equal(parsePositiveMarks(-2), null);
  assert.equal(parsePositiveMarks('0'), null);
  assert.equal(parsePositiveMarks('-1.5'), null);
  assert.equal(parsePositiveMarks('abc'), null);
  assert.equal(parsePositiveMarks(NaN), null);
  assert.equal(parsePositiveMarks(Infinity), null);
  assert.equal(parsePositiveMarks(1001), null);

  assert.equal(validatePositiveMarks('3').valid, true);
  assert.equal(validatePositiveMarks('3').value, 3);
  assert.equal(validatePositiveMarks('0').valid, false);
  assert.equal(validatePositiveMarks('-5').valid, false);
});

test('resolveQuestionMarks preserves existing positive marks and defaults missing marks to 1', () => {
  assert.equal(resolveQuestionMarks(undefined), 1);
  assert.equal(resolveQuestionMarks(null), 1);
  assert.equal(resolveQuestionMarks(0), 1);
  assert.equal(resolveQuestionMarks(-1), 1);
  // Existing marks are NEVER overwritten
  assert.equal(resolveQuestionMarks(2), 2);
  assert.equal(resolveQuestionMarks(4.5), 4.5);
});

test('calculateTestTotalMarks and summarizeTestMarkingScheme sum mixed and legacy question marks accurately', () => {
  const mixedQuestions = [
    { marks: 1 },
    { marks: 2.5 },
    { marks: undefined }, // defaults to 1
    { marks: 4 }
  ];
  assert.equal(calculateTestTotalMarks(mixedQuestions), 8.5);

  const summary = summarizeTestMarkingScheme(mixedQuestions);
  assert.equal(summary.totalMarks, 8.5);
  assert.equal(summary.minMark, 1);
  assert.equal(summary.maxMark, 4);
  assert.equal(summary.isUniform, false);

  const uniformSummary = summarizeTestMarkingScheme([{ marks: 2 }, { marks: 2 }], 1);
  assert.equal(uniformSummary.totalMarks, 4);
  assert.equal(uniformSummary.isUniform, true);
  assert.equal(uniformSummary.minMark, 2);

  assert.equal(formatMarksBadge(1), '1 Mark');
  assert.equal(formatMarksBadge(2), '2 Marks');
  assert.equal(formatMarksBadge(undefined), '1 Mark');
});
