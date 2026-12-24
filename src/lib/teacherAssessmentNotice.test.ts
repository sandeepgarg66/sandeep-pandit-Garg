import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatAssessmentCreatedNotice,
  resolveSubmittedAssessmentSummary
} from './teacherAssessmentNotice.ts';
import type { Question } from '../types/quiz.ts';

function makeQuestion(id: string, marks = 2): Question {
  return {
    id,
    statement: `Question ${id}`,
    options: { A: 'Opt A', B: 'Opt B', C: 'Opt C', D: 'Opt D' },
    correctAnswer: 'A',
    explanation: 'Because A.',
    subject: 'Maths',
    topic: 'Arithmetic',
    difficulty: 'Medium',
    marks,
    createdBy: 'teacher-1'
  };
}

test('preserves verified 5 questions and 10 marks notice even after form selection resets to 0', () => {
  const selectedQuestions = Array.from({ length: 5 }, (_, i) => makeQuestion(`q-${i + 1}`, 2));
  const savedTest = {
    questionStorage: 'inline' as const,
    questions: selectedQuestions,
    totalQuestions: 5,
    maxMarks: 10
  };

  const summary = resolveSubmittedAssessmentSummary(savedTest, {
    totalQuestions: 5,
    maxMarks: 10
  });

  // Simulate post-submit form reset clearing selectedQuestionIds to []
  selectedQuestions.length = 0;

  assert.deepEqual(summary, { totalQuestions: 5, maxMarks: 10 });
  assert.equal(
    formatAssessmentCreatedNotice(summary),
    'Assessment created successfully with 5 questions (10 marks)! Submitted to Admin for verification and publishing.'
  );
});

test('uses verified totalQuestions for chunked tests where questions array is empty on the test doc', () => {
  const chunkedSavedTest = {
    questionStorage: 'chunks' as const,
    questions: [],
    totalQuestions: 45,
    maxMarks: 90
  };

  const summary = resolveSubmittedAssessmentSummary(chunkedSavedTest, {
    totalQuestions: 45,
    maxMarks: 90
  });

  assert.deepEqual(summary, { totalQuestions: 45, maxMarks: 90 });
  assert.equal(
    formatAssessmentCreatedNotice(summary),
    'Assessment created successfully with 45 questions (90 marks)! Submitted to Admin for verification and publishing.'
  );
});

test('prefers verified saved test counts and marks over stale form fallback values', () => {
  const savedTest = {
    questionStorage: 'chunks' as const,
    questions: [],
    totalQuestions: 42,
    maxMarks: 84.5
  };

  const summary = resolveSubmittedAssessmentSummary(savedTest, {
    totalQuestions: 40,
    maxMarks: 80
  });

  assert.deepEqual(summary, { totalQuestions: 42, maxMarks: 84.5 });
  assert.equal(
    formatAssessmentCreatedNotice(summary),
    'Assessment created successfully with 42 questions (84.5 marks)! Submitted to Admin for verification and publishing.'
  );
});

test('falls back safely when saved test is missing or omits count fields, and handles singular units', () => {
  const missingSaved = resolveSubmittedAssessmentSummary(null, {
    totalQuestions: 1,
    maxMarks: 1
  });
  assert.deepEqual(missingSaved, { totalQuestions: 1, maxMarks: 1 });
  assert.equal(
    formatAssessmentCreatedNotice(missingSaved),
    'Assessment created successfully with 1 question (1 mark)! Submitted to Admin for verification and publishing.'
  );

  const chunkedMissingCount = resolveSubmittedAssessmentSummary(
    { questionStorage: 'chunks', questions: [], totalQuestions: 0, maxMarks: 0 },
    { totalQuestions: 41, maxMarks: 82 }
  );
  assert.deepEqual(chunkedMissingCount, { totalQuestions: 41, maxMarks: 82 });

  const inlineFromArray = resolveSubmittedAssessmentSummary(
    { questionStorage: 'inline', questions: [makeQuestion('q-1', 2), makeQuestion('q-2', 2)], totalQuestions: 0, maxMarks: 4 },
    { totalQuestions: 0, maxMarks: 0 }
  );
  assert.deepEqual(inlineFromArray, { totalQuestions: 2, maxMarks: 4 });
});
