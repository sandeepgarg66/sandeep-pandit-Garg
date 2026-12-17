import type {
  ActiveExamTest,
  CandidateQuestionChunkDoc,
  PrivateQuestionKey,
  Question,
  QuestionOptionKey,
  QuestionState,
  SanitizedExamQuestion,
  StudentResponseKey,
  Test,
  TestAnswerKeyDoc,
  TestAttempt
} from '../types/quiz.ts';
import {
  DEFAULT_QUESTION_MARKS,
  calculateTestTotalMarks,
  resolveQuestionMarks,
  roundMarks
} from './questionMarks.ts';

export const MAX_INLINE_PUBLIC_QUESTIONS = 40;
export const MAX_CANDIDATE_CHUNKS = 5;
export const MAX_TOTAL_TEST_QUESTIONS = MAX_INLINE_PUBLIC_QUESTIONS * MAX_CANDIDATE_CHUNKS;
export const ALL_CANDIDATE_CHUNK_IDS = ['0', '1', '2', '3', '4'] as const;

const VALID_OPTION_KEYS = new Set<QuestionOptionKey>(['A', 'B', 'C', 'D']);

export function isValidOptionKey(value: unknown): value is QuestionOptionKey {
  return typeof value === 'string' && VALID_OPTION_KEYS.has(value.trim().toUpperCase() as QuestionOptionKey);
}

export function normalizeOptionKey(value: unknown): QuestionOptionKey | null {
  if (typeof value !== 'string') return null;
  const upper = value.trim().toUpperCase();
  return upper === 'A' || upper === 'B' || upper === 'C' || upper === 'D'
    ? (upper as QuestionOptionKey)
    : null;
}

export const CANDIDATE_QUESTION_ALLOWED_KEYS = new Set<string>([
  'id',
  'testId',
  'statement',
  'statementHindi',
  'imageURL',
  'options',
  'subject',
  'topic',
  'difficulty',
  'marks',
  'createdBy',
  'createdByName'
]);

export function sanitizeQuestionsForCandidatePure(
  questions: Array<Question | SanitizedExamQuestion>
): SanitizedExamQuestion[] {
  return (Array.isArray(questions) ? questions : []).map(q => {
    const out: SanitizedExamQuestion = {
      id: String(q.id),
      statement: String(q.statement || ''),
      options: {
        A: String(q.options?.A || ''),
        B: String(q.options?.B || ''),
        C: String(q.options?.C || ''),
        D: String(q.options?.D || '')
      },
      subject: String(q.subject || ''),
      topic: String(q.topic || ''),
      marks: resolveQuestionMarks(q.marks, DEFAULT_QUESTION_MARKS)
    };
    if (q.testId) out.testId = String(q.testId);
    if (q.statementHindi) out.statementHindi = String(q.statementHindi);
    if (q.imageURL) out.imageURL = String(q.imageURL);
    if (q.difficulty) out.difficulty = q.difficulty;
    if (q.createdBy) out.createdBy = String(q.createdBy);
    if (q.createdByName) out.createdByName = String(q.createdByName);
    return out;
  });
}

export function sanitizeTestForCandidatePure(test: Test | ActiveExamTest): ActiveExamTest {
  const sanitizedQuestions = sanitizeQuestionsForCandidatePure(test.questions || []);
  return {
    ...test,
    questions: sanitizedQuestions
  };
}

export function assembleQuestionsFromChunks<T = SanitizedExamQuestion>(
  inlineQuestions: T[] | undefined,
  chunks: Array<{ chunkIndex?: number; questions?: T[] }>
): T[] {
  if (Array.isArray(inlineQuestions) && inlineQuestions.length > 0 && (!chunks || chunks.length === 0)) {
    return inlineQuestions;
  }
  if (!Array.isArray(chunks) || chunks.length === 0) {
    return Array.isArray(inlineQuestions) ? inlineQuestions : [];
  }
  const sorted = [...chunks].sort((a, b) => Number(a.chunkIndex || 0) - Number(b.chunkIndex || 0));
  const merged: T[] = [];
  for (const chunk of sorted) {
    if (Array.isArray(chunk.questions)) {
      merged.push(...chunk.questions);
    }
  }
  return merged;
}

function hashPairHex(a: string, b: string): string {
  const input = `${a}\0${b}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function buildCollisionSafeCompositeId(prefix: 'att' | 'sess', testId: string, studentId: string): string {
  const rawTest = String(testId || 'test');
  const rawStudent = String(studentId || 'student');
  const cleanedTest = rawTest.replace(/[^a-zA-Z0-9_-]/g, '_') || 'test';
  const cleanedStudent = rawStudent.replace(/[^a-zA-Z0-9_-]/g, '_') || 'student';

  const requiresHash =
    cleanedTest.length > 56 ||
    cleanedStudent.length > 64 ||
    cleanedTest !== rawTest ||
    cleanedStudent !== rawStudent;

  if (!requiresHash) {
    return `${prefix}_${cleanedTest}_${cleanedStudent}`.slice(0, 128);
  }

  const hash = hashPairHex(rawTest, rawStudent).slice(0, 12);
  const shortTest = cleanedTest.slice(0, 42);
  const shortStudent = cleanedStudent.slice(0, 48);
  return `${prefix}_${shortTest}_${shortStudent}_${hash}`.slice(0, 128);
}

export function buildDeterministicAttemptIdPure(testId: string, studentId: string): string {
  return buildCollisionSafeCompositeId('att', testId, studentId);
}

export function buildDeterministicExamSessionId(testId: string, studentId: string): string {
  return buildCollisionSafeCompositeId('sess', testId, studentId);
}

export interface CandidateChunkWrite {
  chunkId: string;
  doc: CandidateQuestionChunkDoc;
}

/**
 * Splits a full authoring Test (with correctAnswer and explanation) into:
 * - `sanitizedTest`: safe for `tests/{testId}` (<= 40 inline questions, or empty `questions: []` with `questionStorage: 'chunks'`)
 * - `candidateChunks`: sanitized subcollection chunks (`<= 40` questions each) when totalQuestions > 40
 * - `staleChunkIds`: chunk IDs among `0..4` that should be deleted if previously present
 * - `answerKeyDoc`: strictly private document for `testAnswerKeys/{testId}`
 */
export function splitTestForPrivateAnswerKeys(
  test: Test,
  nowIso: string = new Date().toISOString()
): {
  sanitizedTest: Test;
  answerKeyDoc: TestAnswerKeyDoc;
  candidateChunks: CandidateChunkWrite[];
  staleChunkIds: string[];
} {
  const questionKeys: Record<string, PrivateQuestionKey> = {};
  const rawQuestions = Array.isArray(test.questions) ? test.questions : [];

  if (rawQuestions.length > MAX_TOTAL_TEST_QUESTIONS) {
    throw new Error(
      `Assessment "${test.title || test.id}" has ${rawQuestions.length} questions, exceeding the maximum of ${MAX_TOTAL_TEST_QUESTIONS}.`
    );
  }

  for (const q of rawQuestions) {
    const key = normalizeOptionKey((q as Partial<Question>).correctAnswer);
    if (!key) {
      throw new Error(`Question "${q.id}" is missing a valid correctAnswer (A-D).`);
    }
    questionKeys[q.id] = {
      correctAnswer: key,
      explanation: String((q as Partial<Question>).explanation || 'Refer to standard curriculum material for review.')
        .trim()
        .slice(0, 3000),
      marks: resolveQuestionMarks(q.marks, DEFAULT_QUESTION_MARKS)
    };
  }

  const sanitizedQuestions = sanitizeQuestionsForCandidatePure(rawQuestions);
  const useChunks = sanitizedQuestions.length > MAX_INLINE_PUBLIC_QUESTIONS;
  const candidateChunks: CandidateChunkWrite[] = [];

  if (useChunks) {
    for (let i = 0; i < sanitizedQuestions.length; i += MAX_INLINE_PUBLIC_QUESTIONS) {
      const chunkIndex = Math.floor(i / MAX_INLINE_PUBLIC_QUESTIONS);
      candidateChunks.push({
        chunkId: String(chunkIndex),
        doc: {
          testId: test.id,
          chunkIndex,
          questions: sanitizedQuestions.slice(i, i + MAX_INLINE_PUBLIC_QUESTIONS),
          updatedAt: nowIso
        }
      });
    }
  }

  const chunkCount = useChunks ? candidateChunks.length : 0;
  const staleChunkIds = ALL_CANDIDATE_CHUNK_IDS.slice(chunkCount);

  const sanitizedTest = {
    ...test,
    questions: (useChunks ? [] : sanitizedQuestions) as unknown as Question[],
    questionStorage: useChunks ? 'chunks' : 'inline',
    chunkCount,
    totalQuestions: sanitizedQuestions.length,
    maxMarks:
      sanitizedQuestions.length > 0
        ? calculateTestTotalMarks(sanitizedQuestions)
        : Number(test.maxMarks) || 0,
    hasPrivateAnswerKeys: true
  } as Test;

  const answerKeyDoc: TestAnswerKeyDoc = {
    testId: test.id,
    createdBy: test.createdBy,
    questionKeys,
    questionCount: sanitizedQuestions.length,
    updatedAt: nowIso
  };

  return { sanitizedTest, answerKeyDoc, candidateChunks, staleChunkIds };
}

/**
 * Validates that `answerKeyDoc` exists and supplies a valid A-D answer key for every question in `test`.
 * Returns null if any key is missing (fail closed).
 */
export function validateCompletePrivateAnswerKeys(
  test: Pick<Test | ActiveExamTest, 'id' | 'questions'>,
  answerKeyDoc: TestAnswerKeyDoc | null | undefined
): { valid: true; questionKeys: Record<string, PrivateQuestionKey> } | { valid: false; reason: string } {
  if (!answerKeyDoc || typeof answerKeyDoc !== 'object' || !answerKeyDoc.questionKeys) {
    return { valid: false, reason: 'Missing private answer key document for this assessment.' };
  }
  if (answerKeyDoc.testId && answerKeyDoc.testId !== test.id) {
    return { valid: false, reason: 'Private answer key document testId mismatch.' };
  }
  const questions = Array.isArray(test.questions) ? test.questions : [];
  if (questions.length === 0) {
    return { valid: false, reason: 'Assessment contains no questions.' };
  }

  const verifiedKeys: Record<string, PrivateQuestionKey> = {};
  for (const q of questions) {
    const entry = answerKeyDoc.questionKeys[q.id];
    const normalizedKey = entry ? normalizeOptionKey(entry.correctAnswer) : null;
    if (!entry || !normalizedKey) {
      return {
        valid: false,
        reason: `Private answer key is missing or invalid for question "${q.id}".`
      };
    }
    verifiedKeys[q.id] = {
      correctAnswer: normalizedKey,
      explanation: String(entry.explanation || 'Refer to standard curriculum material for review.'),
      marks: resolveQuestionMarks(entry.marks ?? q.marks, DEFAULT_QUESTION_MARKS)
    };
  }

  return { valid: true, questionKeys: verifiedKeys };
}

export type AnswerKeyParityResult =
  | { valid: true; questionKeys: Record<string, PrivateQuestionKey>; hasStaleExtraKeys: boolean }
  | {
      valid: false;
      reason: string;
      mismatchType: 'missing_keys' | 'count_mismatch' | 'marks_mismatch';
    };

/**
 * Strictly checks parity between attached assessment questions and `testAnswerKeys/{testId}`:
 * - Every question has a valid A-D key
 * - Stored `questionCount` and `questionKeys` map size align
 * - Per-question marks in candidate questions match private key marks (prevents server vs catalog maxMarks drift)
 */
export function checkPrivateAnswerKeyParity(
  test: Pick<Test | ActiveExamTest, 'id' | 'questions'>,
  answerKeyDoc: TestAnswerKeyDoc | null | undefined
): AnswerKeyParityResult {
  const baseCheck = validateCompletePrivateAnswerKeys(test, answerKeyDoc);
  if (!baseCheck.valid) {
    return {
      valid: false,
      reason: baseCheck.reason,
      mismatchType: 'missing_keys'
    };
  }

  const questions = Array.isArray(test.questions) ? test.questions : [];
  const docKeyEntries = Object.keys(answerKeyDoc?.questionKeys || {});
  const hasStaleExtraKeys =
    docKeyEntries.length !== questions.length ||
    (typeof answerKeyDoc?.questionCount === 'number' && answerKeyDoc.questionCount !== questions.length);

  for (const q of questions) {
    const priv = baseCheck.questionKeys[q.id];
    const qMarks = roundMarks(resolveQuestionMarks(q.marks, DEFAULT_QUESTION_MARKS));
    const privMarks = roundMarks(resolveQuestionMarks(priv.marks, DEFAULT_QUESTION_MARKS));
    if (q.marks !== undefined && Math.abs(qMarks - privMarks) > 0.01) {
      return {
        valid: false,
        reason: `Marks mismatch on question "${q.id}": candidate question has ${qMarks} marks while private answer key has ${privMarks} marks.`,
        mismatchType: 'marks_mismatch'
      };
    }
  }

  if (hasStaleExtraKeys) {
    return {
      valid: false,
      reason: `Private answer key count (${docKeyEntries.length}) does not match test questions count (${questions.length}).`,
      mismatchType: 'count_mismatch'
    };
  }

  return {
    valid: true,
    questionKeys: baseCheck.questionKeys,
    hasStaleExtraKeys: false
  };
}

/**
 * Hydrates a sanitized Test with private answer keys (used ONLY for authorized Educators,
 * Admins, or post-submission candidate review). Returns null if keys are missing/incomplete.
 */
export function hydrateTestWithPrivateAnswerKeys(
  test: Test | ActiveExamTest,
  answerKeyDoc: TestAnswerKeyDoc | null | undefined
): Test | null {
  const check = validateCompletePrivateAnswerKeys(test, answerKeyDoc);
  if (!check.valid) return null;

  const hydratedQuestions: Question[] = (test.questions || []).map(q => {
    const priv = check.questionKeys[q.id];
    return {
      ...(q as Question),
      correctAnswer: priv.correctAnswer,
      explanation: priv.explanation,
      marks: priv.marks
    };
  });

  return {
    ...(test as Test),
    questions: hydratedQuestions,
    hasPrivateAnswerKeys: true
  };
}

/**
 * Server-authoritative grading strictly against `answerKeyDoc.questionKeys`.
 * Never reads `correctAnswer` from `test.questions`. Fails closed if keys are missing.
 */
export function evaluateTestWithPrivateKeys(params: {
  test: Test | ActiveExamTest;
  answerKeyDoc: TestAnswerKeyDoc | null | undefined;
  studentId: string;
  studentName: string;
  answers: Record<string, StudentResponseKey>;
  questionStates: Record<string, QuestionState>;
  startedAt: string;
  nowMs?: number;
}): TestAttempt {
  const {
    test,
    answerKeyDoc,
    studentId,
    studentName,
    answers,
    questionStates,
    startedAt,
    nowMs = Date.now()
  } = params;

  const check = validateCompletePrivateAnswerKeys(test, answerKeyDoc);
  if (!check.valid) {
    throw new Error('reason' in check ? check.reason : 'Missing private answer keys for this assessment.');
  }

  let correctCount = 0;
  let wrongCount = 0;
  let unansweredCount = 0;
  let obtainedMarks = 0;
  let computedMaxMarks = 0;

  const normalizedAnswers: Record<string, StudentResponseKey> = {};
  const normalizedStates: Record<string, QuestionState> = {};

  for (const q of test.questions) {
    const priv = check.questionKeys[q.id];
    computedMaxMarks += priv.marks;

    const rawChoice = answers?.[q.id];
    const cleanChoice: StudentResponseKey =
      rawChoice === 'A' || rawChoice === 'B' || rawChoice === 'C' || rawChoice === 'D' || rawChoice === 'E'
        ? rawChoice
        : 'E';
    if (rawChoice && cleanChoice !== 'E') {
      normalizedAnswers[q.id] = cleanChoice;
    } else if (rawChoice === 'E') {
      normalizedAnswers[q.id] = 'E';
    }

    const rawState = questionStates?.[q.id];
    normalizedStates[q.id] =
      rawState === 'answered' ||
      rawState === 'not_answered' ||
      rawState === 'not_visited' ||
      rawState === 'marked_for_review' ||
      rawState === 'answered_and_marked'
        ? rawState
        : cleanChoice === 'E'
        ? 'not_answered'
        : 'answered';

    if (cleanChoice === 'E') {
      unansweredCount++;
    } else if (cleanChoice === priv.correctAnswer) {
      correctCount++;
      obtainedMarks += priv.marks;
    } else {
      wrongCount++;
      if (test.negativeMarkingEnabled) {
        const negPenalty = Number(test.negativeMarks);
        if (Number.isFinite(negPenalty) && negPenalty > 0) {
          obtainedMarks -= negPenalty;
        }
      }
    }
  }

  obtainedMarks = Math.max(0, roundMarks(obtainedMarks));
  computedMaxMarks = roundMarks(computedMaxMarks);
  const totalAttempted = correctCount + wrongCount;
  const accuracy =
    totalAttempted > 0 ? Math.round((correctCount / totalAttempted) * 1000) / 10 : 0;

  const startMs = startedAt ? new Date(startedAt).getTime() : nowMs;
  const validStartMs = Number.isFinite(startMs) ? startMs : nowMs;
  const maxDurationSec = Math.max(1, Number(test.durationMinutes || 1) * 60);
  const elapsedSeconds = Math.max(
    1,
    Math.min(maxDurationSec, Math.floor((nowMs - validStartMs) / 1000))
  );

  return {
    id: buildDeterministicAttemptIdPure(test.id, studentId),
    testId: test.id,
    testTitle: test.title,
    category: test.category,
    subject: test.subject,
    studentId,
    studentName,
    answers: normalizedAnswers,
    questionStates: normalizedStates,
    correctCount,
    wrongCount,
    unansweredCount,
    obtainedMarks,
    maxMarks: computedMaxMarks > 0 ? computedMaxMarks : Number(test.maxMarks) || 0,
    accuracy,
    timeTakenSeconds: elapsedSeconds,
    startedAt: startedAt || new Date(validStartMs).toISOString(),
    submittedAt: new Date(nowMs).toISOString()
  };
}
