import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PUBLIC_PRACTICE_ID_PREFIX,
  PUBLIC_PRACTICE_QUESTIONS,
  evaluatePracticeDrillVerdict,
  filterPublicPracticeQuestions,
  getPublicPracticeQuestions,
  getPublicPracticeSubjects,
  getPublicPracticeTopics,
  isPublicPracticeQuestion,
  mergeAuthorizedAndPublicPracticeQuestions
} from './publicPractice';
import { Question } from '../types/quiz';

test('Public practice curriculum total count, unique prefixed IDs, and schema quality', () => {
  assert.equal(PUBLIC_PRACTICE_QUESTIONS.length, 30, 'Should have exactly 30 public practice questions');

  const ids = new Set<string>();
  PUBLIC_PRACTICE_QUESTIONS.forEach((q, idx) => {
    assert.ok(q.id && q.id.startsWith(PUBLIC_PRACTICE_ID_PREFIX), `Question ${idx} must have stable "${PUBLIC_PRACTICE_ID_PREFIX}" prefix`);
    assert.ok(!ids.has(q.id), `Duplicate ID found: ${q.id}`);
    ids.add(q.id);
    assert.ok(isPublicPracticeQuestion(q), `Question ${q.id} should be recognized as public practice`);
    assert.ok(q.statement.trim().length > 0, `Question ${q.id} must have a non-empty statement`);
    assert.ok(['A', 'B', 'C', 'D'].includes(q.correctAnswer), `Question ${q.id} must have valid correctAnswer`);
    assert.ok(q.explanation.trim().length > 0, `Question ${q.id} must have a non-empty explanation`);
    assert.ok(q.subject.trim().length > 0, `Question ${q.id} must have a subject`);
    assert.ok(q.topic.trim().length > 0, `Question ${q.id} must have a topic`);
    assert.equal(q.marks, 1, `Question ${q.id} must carry 1 mark`);
  });

  assert.equal(isPublicPracticeQuestion('pub-unregistered-fake'), false);
  assert.equal(isPublicPracticeQuestion('official-q-1'), false);
  assert.equal(isPublicPracticeQuestion(null), false);
});

test('Options A-D are distinct and non-empty for every public question', () => {
  PUBLIC_PRACTICE_QUESTIONS.forEach(q => {
    const values = (['A', 'B', 'C', 'D'] as const).map(k => q.options[k].trim());
    values.forEach((v, idx) => {
      assert.ok(v.length > 0, `Question ${q.id} option index ${idx} must be non-empty`);
    });
    const normalized = values.map(v => v.toLowerCase());
    assert.equal(new Set(normalized).size, 4, `Question ${q.id} must have 4 distinct options, got ${JSON.stringify(values)}`);
  });
});

test('Answer keys are balanced across A/B/C/D (7 or 8 of each) with no option-letter references in explanations', () => {
  const counts: Record<'A' | 'B' | 'C' | 'D', number> = { A: 0, B: 0, C: 0, D: 0 };
  const optionLetterPattern = /(विकल्प\s*[ABCD]|option\s*[ABCD])/i;

  PUBLIC_PRACTICE_QUESTIONS.forEach(q => {
    counts[q.correctAnswer] += 1;
    assert.equal(
      optionLetterPattern.test(q.explanation),
      false,
      `Question ${q.id} explanation must not reference option letters: ${q.explanation}`
    );
  });

  (['A', 'B', 'C', 'D'] as const).forEach(key => {
    assert.ok(
      counts[key] === 7 || counts[key] === 8,
      `Answer key "${key}" must appear 7 or 8 times, got ${counts[key]} (${JSON.stringify(counts)})`
    );
  });
});

test('Specific Phase 34b content corrections are accurate and hint-free', () => {
  const byId = new Map(PUBLIC_PRACTICE_QUESTIONS.map(q => [q.id, q]));

  const r2 = byId.get('pub-reasoning-2');
  assert.ok(r2);
  assert.equal(r2.options[r2.correctAnswer], 'QBQFS');
  const pToQMatches = r2.explanation.match(/P→Q/g) ?? [];
  assert.ok(pToQMatches.length >= 2, 'pub-reasoning-2 explanation must accurately show P→Q for both PENCIL and PAPER steps');
  assert.equal(r2.explanation.includes('P→P'), false, 'pub-reasoning-2 must not contain P→P typo');

  const r4 = byId.get('pub-reasoning-4');
  assert.ok(r4);
  assert.ok(r4.statement.includes('गुलाब') && r4.statement.includes('फूल') && r4.statement.includes('पौधे'));
  assert.equal(r4.statement.includes('यदि या तो'), false, 'pub-reasoning-4 must not contain answer hints');
  assert.equal(r4.options[r4.correctAnswer], 'केवल निष्कर्ष I अनुसरण करता है');
  assert.equal(r4.topic, 'तार्किक निष्कर्ष (Syllogism)');
  assert.equal(
    PUBLIC_PRACTICE_QUESTIONS.some(q => q.topic.includes('न्याय निगम')),
    false,
    'Erroneous topic न्याय निगम must not appear in public questions'
  );

  const h5 = byId.get('pub-hindi-5');
  assert.ok(h5);
  assert.ok(h5.statement.includes('मोहन ने'), 'pub-hindi-5 must ask specifically about “मोहन ने”');
  assert.equal(h5.options[h5.correctAnswer], 'कर्ता कारक');

  const e4 = byId.get('pub-english-4');
  assert.ok(e4);
  assert.ok(e4.statement.toLowerCase().includes('adjective'));
  assert.equal(e4.options[e4.correctAnswer], 'cowardly');

  const e5 = byId.get('pub-english-5');
  assert.ok(e5);
  assert.equal(e5.statement, 'Fill in the blank with the correct preposition: "She has lived here ___ 2018."');
  assert.deepEqual(
    new Set(Object.values(e5.options)),
    new Set(['since', 'for', 'during', 'from'])
  );
  assert.equal(e5.options[e5.correctAnswer], 'since');
  assert.ok(/[\u0900-\u097F]/.test(e5.explanation), 'pub-english-5 explanation must be in Hindi');

  const c2 = byId.get('pub-computer-2');
  assert.ok(c2);
  assert.ok(c2.statement.includes('KiB') && c2.statement.includes('किबिबाइट'));
  assert.equal(c2.options[c2.correctAnswer], '1024 Bytes');
  assert.ok(c2.explanation.includes('1000'), 'pub-computer-2 explanation must contrast KiB (1024) with decimal kB (1000)');
});

test('Exact per-subject counts (5 questions per subject across 6 subjects)', () => {
  const subjects = ['गणित', 'तर्कशक्ति', 'सामान्य विज्ञान', 'हिंदी व्याकरण', 'English Grammar', 'कंप्यूटर ज्ञान'];

  subjects.forEach(subject => {
    const questions = filterPublicPracticeQuestions(subject);
    assert.equal(
      questions.length,
      5,
      `Subject "${subject}" should have exactly 5 questions, found ${questions.length}`
    );
  });
});

test('Public practice subject and topic helpers', () => {
  const subjects = getPublicPracticeSubjects();
  assert.ok(subjects.includes('All'), 'Subjects list should include All');
  assert.ok(subjects.includes('गणित'), 'Subjects list should include गणित');
  assert.ok(subjects.includes('English Grammar'), 'Subjects list should include English Grammar');

  const topicsAll = getPublicPracticeTopics('All');
  assert.ok(topicsAll.length > 1, 'Should return topics for All subjects');

  const topicsMath = getPublicPracticeTopics('गणित');
  assert.ok(topicsMath.includes('लाभ और हानि'), 'Math topics should include लाभ और हानि');
});

test('mergeAuthorizedAndPublicPracticeQuestions handles empty input, duplicates, and collisions safely', () => {
  const publicQs = getPublicPracticeQuestions();

  // Empty authorized input yields all 30 public questions independently
  const emptyMerged = mergeAuthorizedAndPublicPracticeQuestions([]);
  assert.equal(emptyMerged.length, 30);
  assert.deepEqual(emptyMerged.map(q => q.id), publicQs.map(q => q.id));

  // Authorized non-colliding item preserved, duplicates removed, colliding public ID cannot leak private data
  const collidingPrivateQuestion: Question = {
    id: 'pub-math-1',
    statement: 'PRIVATE_SECRET_STATEMENT_DO_NOT_EXPOSE',
    options: { A: 'p1', B: 'p2', C: 'p3', D: 'p4' },
    correctAnswer: 'A',
    explanation: 'PRIVATE_SECRET_EXPLANATION',
    subject: 'गणित',
    topic: 'निजी',
    difficulty: 'Hard',
    marks: 1
  };
  const validAuthorized: Question = {
    id: 'auth-q-1',
    statement: 'Authorized practice question 1',
    options: { A: '1', B: '2', C: '3', D: '4' },
    correctAnswer: 'B',
    explanation: 'Authorized explanation',
    subject: 'गणित',
    topic: 'Authorized Topic',
    difficulty: 'Easy',
    marks: 1
  };
  const duplicateAuthorized: Question = {
    ...validAuthorized,
    statement: 'Duplicate authorized statement that should be ignored'
  };

  const authorizedInput = [validAuthorized, duplicateAuthorized, collidingPrivateQuestion];
  const merged = mergeAuthorizedAndPublicPracticeQuestions(authorizedInput);

  assert.equal(merged.length, 31, 'Should contain 1 unique authorized question + 30 unique public questions');
  assert.equal(merged[0].id, 'auth-q-1');
  assert.equal(merged[0].statement, 'Authorized practice question 1');

  const pubMath1 = merged.find(q => q.id === 'pub-math-1');
  assert.ok(pubMath1);
  assert.equal(pubMath1.statement.includes('PRIVATE_SECRET'), false, 'Colliding authorized record must not replace or expose private data under public ID');
  assert.equal(pubMath1.options[pubMath1.correctAnswer], '960 रुपये');

  // Verify input array was not mutated
  assert.equal(authorizedInput.length, 3);
  assert.equal(
    mergeAuthorizedAndPublicPracticeQuestions([], [publicQs[0], publicQs[0]]).length,
    1,
    'Duplicate public inputs must also be deduplicated'
  );
});

test('evaluatePracticeDrillVerdict covers correct, incorrect, reset/no answer, withheld key, and invalid inputs', () => {
  // Correct selection after checking
  const correctVerdict = evaluatePracticeDrillVerdict({
    selectedAnswer: 'C',
    correctAnswer: 'C',
    isChecked: true
  });
  assert.equal(correctVerdict.status, 'correct');
  assert.equal(correctVerdict.isChecked, true);
  assert.equal(correctVerdict.selectedOption, 'C');
  assert.equal(correctVerdict.correctOption, 'C');
  assert.equal(correctVerdict.fullLabel, 'आपका उत्तर सही है / Correct');
  assert.ok(correctVerdict.detailText.includes('C'));

  // Incorrect selection after checking reveals both selected and correct option letters
  const incorrectVerdict = evaluatePracticeDrillVerdict({
    selectedAnswer: 'A',
    correctAnswer: 'D',
    isChecked: true
  });
  assert.equal(incorrectVerdict.status, 'incorrect');
  assert.equal(incorrectVerdict.isChecked, true);
  assert.equal(incorrectVerdict.selectedOption, 'A');
  assert.equal(incorrectVerdict.correctOption, 'D');
  assert.equal(incorrectVerdict.fullLabel, 'आपका उत्तर गलत है / Incorrect');
  assert.ok(incorrectVerdict.detailText.includes('A') && incorrectVerdict.detailText.includes('D'));

  // Before checking, correct option letter must NOT be revealed even when selection exists
  const uncheckedVerdict = evaluatePracticeDrillVerdict({
    selectedAnswer: 'B',
    correctAnswer: 'B',
    isChecked: false
  });
  assert.equal(uncheckedVerdict.status, 'idle');
  assert.equal(uncheckedVerdict.isChecked, false);
  assert.equal(uncheckedVerdict.correctOption, null);
  assert.equal(uncheckedVerdict.fullLabel, '');
  assert.equal(uncheckedVerdict.detailText, '');

  // Reset / no answer selected
  const noAnswerVerdict = evaluatePracticeDrillVerdict({
    selectedAnswer: null,
    correctAnswer: 'B',
    isChecked: true
  });
  assert.equal(noAnswerVerdict.status, 'idle');
  assert.equal(noAnswerVerdict.isChecked, false);
  assert.equal(noAnswerVerdict.correctOption, null);
  assert.equal(noAnswerVerdict.detailText, '');

  // Missing or withheld answer key produces unavailable status with NO correct/wrong mark
  for (const missingKey of [null, undefined, '', 'E', 'Z']) {
    const withheldVerdict = evaluatePracticeDrillVerdict({
      selectedAnswer: 'A',
      correctAnswer: missingKey,
      isChecked: true
    });
    assert.equal(withheldVerdict.status, 'unavailable');
    assert.equal(withheldVerdict.isChecked, true);
    assert.equal(withheldVerdict.selectedOption, 'A');
    assert.equal(withheldVerdict.correctOption, null);
    assert.equal(withheldVerdict.detailText.includes('सही उत्तर'), false);
  }

  // Invalid selected answer values stay idle without revealing key
  for (const invalidSelection of [undefined, '', 'E', 'X', 'a', ' A ', 1]) {
    const invalidVerdict = evaluatePracticeDrillVerdict({
      selectedAnswer: invalidSelection,
      correctAnswer: 'B',
      isChecked: true
    });
    assert.equal(invalidVerdict.status, 'idle');
    assert.equal(invalidVerdict.isChecked, false);
    assert.equal(invalidVerdict.selectedOption, null);
    assert.equal(invalidVerdict.correctOption, null);
  }
});
