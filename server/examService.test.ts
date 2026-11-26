import assert from 'node:assert/strict';
import test from 'node:test';
import { gradeExamSubmission, normalizeTest, sanitizeTest, sanitizeTestSummary } from './examService.ts';

const publishedTest = {
  title: 'Civics assessment',
  description: 'Published test',
  category: 'Mock Test',
  subject: 'Civics',
  topic: 'Constitution',
  durationMinutes: 30,
  totalQuestions: 1,
  maxMarks: 2,
  marksPerCorrect: 2,
  negativeMarkingEnabled: true,
  negativeMarks: 0.5,
  status: 'Published',
  createdBy: 'teacher-private-uid',
  approvedBy: 'admin-private-uid',
  questions: [
    {
      id: 'question-1',
      statement: 'Which option is correct?',
      options: { A: 'One', B: 'Two', C: 'Three', D: 'Four' },
      correctAnswer: 'A',
      explanation: 'The key is A.',
      subject: 'Civics',
      topic: 'Constitution',
      difficulty: 'Easy',
      marks: 2,
      createdBy: 'teacher-private-uid'
    }
  ]
};

test('candidate test payload hides answer keys, explanations, and teacher identifiers', () => {
  const normalized = normalizeTest('test-1', publishedTest);
  assert.ok(normalized);
  const publicTest = sanitizeTest(normalized) as Record<string, unknown>;
  const publicQuestion = (publicTest.questions as Record<string, unknown>[])[0];

  assert.equal('createdBy' in publicTest, false);
  assert.equal('approvedBy' in publicTest, false);
  assert.equal('correctAnswer' in publicQuestion, false);
  assert.equal('explanation' in publicQuestion, false);
  assert.equal('createdBy' in publicQuestion, false);
  assert.equal(publicQuestion.statement, 'Which option is correct?');
});

test('public test catalog returns metadata without disclosing question content', () => {
  const normalized = normalizeTest('test-1', publishedTest);
  assert.ok(normalized);
  const summary = sanitizeTestSummary(normalized) as Record<string, unknown>;

  assert.equal(summary.totalQuestions, 1);
  assert.deepEqual(summary.questions, []);
  assert.equal('createdBy' in summary, false);
});

test('unready or malformed published tests are excluded from the candidate catalog', () => {
  assert.equal(normalizeTest('test-empty', { ...publishedTest, questions: [] }), null);
  assert.equal(
    normalizeTest('test-invalid-question', {
      ...publishedTest,
      questions: [{ ...publishedTest.questions[0], correctAnswer: 'E' }]
    }),
    null
  );
});

test('server grading treats Option E and missing answers as unanswered', () => {
  const normalized = normalizeTest('test-1', {
    ...publishedTest,
    maxMarks: 8,
    questions: [
      publishedTest.questions[0],
      { ...publishedTest.questions[0], id: 'question-2', correctAnswer: 'B' },
      { ...publishedTest.questions[0], id: 'question-3', correctAnswer: 'C' },
      { ...publishedTest.questions[0], id: 'question-4', correctAnswer: 'D' }
    ]
  });
  assert.ok(normalized);

  const grade = gradeExamSubmission(normalized, {
    'question-1': 'A',
    'question-2': 'A',
    'question-3': 'E'
  });

  assert.equal(grade.correctCount, 1);
  assert.equal(grade.wrongCount, 1);
  assert.equal(grade.unansweredCount, 2);
  assert.equal(grade.obtainedMarks, 1.5);
  assert.equal(grade.accuracy, 50);
});
