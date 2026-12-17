import type { Question, QuestionOptionKey, Test, TestStatus } from '../types/quiz.ts';
import { normalizeStatementKey } from './questionParser.ts';
import {
  DEFAULT_QUESTION_MARKS,
  resolveQuestionMarks,
  calculateTestTotalMarks,
  summarizeTestMarkingScheme
} from './questionMarks.ts';
import { MAX_TOTAL_TEST_QUESTIONS } from './testAnswerKeys.ts';

const OPTION_E_LEAK_REGEX = /\b(?:option\s*e|unattempted|no\s*response|skip\s*question)\b|अनुत्तरित/i;

/**
 * Recursively strips `undefined` properties from objects and arrays so
 * Firestore `setDoc` / `updateDoc` never throws `Unsupported field value: undefined`.
 */
export function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter(item => item !== undefined)
      .map(item => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

export function isValidMcqForPersistence(q: Partial<Question> | null | undefined): boolean {
  if (!q) return false;
  const statement = typeof q.statement === 'string' ? q.statement.trim() : '';
  if (!statement) return false;

  const opts = q.options;
  if (!opts || typeof opts !== 'object') return false;
  const optA = typeof opts.A === 'string' ? opts.A.trim() : '';
  const optB = typeof opts.B === 'string' ? opts.B.trim() : '';
  const optC = typeof opts.C === 'string' ? opts.C.trim() : '';
  const optD = typeof opts.D === 'string' ? opts.D.trim() : '';

  if (!optA || !optB || !optC || !optD) return false;
  if (
    OPTION_E_LEAK_REGEX.test(optA) ||
    OPTION_E_LEAK_REGEX.test(optB) ||
    OPTION_E_LEAK_REGEX.test(optC) ||
    OPTION_E_LEAK_REGEX.test(optD)
  ) {
    return false;
  }

  const key = typeof q.correctAnswer === 'string' ? q.correctAnswer.trim().toUpperCase() : '';
  return key === 'A' || key === 'B' || key === 'C' || key === 'D';
}

export function sanitizeQuestionForFirestore(
  q: Omit<Question, 'id'> & { id?: string },
  authorUid: string,
  authorName: string,
  overrides?: {
    id?: string;
    testId?: string;
    marks?: number;
    createdBy?: string;
    createdByName?: string;
  }
): Question {
  const difficulty: 'Easy' | 'Medium' | 'Hard' =
    q.difficulty === 'Easy' || q.difficulty === 'Medium' || q.difficulty === 'Hard'
      ? q.difficulty
      : 'Medium';

  const rawMarks = overrides?.marks ?? q.marks;
  const marks = resolveQuestionMarks(rawMarks, DEFAULT_QUESTION_MARKS);

  const statementHindi =
    typeof q.statementHindi === 'string' && q.statementHindi.trim()
      ? q.statementHindi.trim().slice(0, 2000)
      : undefined;

  const testId =
    typeof (overrides?.testId ?? q.testId) === 'string' && String(overrides?.testId ?? q.testId).trim()
      ? String(overrides?.testId ?? q.testId).trim().slice(0, 128)
      : undefined;

  const imageURL =
    typeof q.imageURL === 'string' && q.imageURL.trim()
      ? q.imageURL.trim().slice(0, 1000)
      : undefined;

  const cleanQuestion: Question = {
    id: String(overrides?.id || q.id || `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`).slice(0, 128),
    statement: String(q.statement || '').trim().slice(0, 2000),
    options: {
      A: String(q.options?.A || '').trim().slice(0, 500),
      B: String(q.options?.B || '').trim().slice(0, 500),
      C: String(q.options?.C || '').trim().slice(0, 500),
      D: String(q.options?.D || '').trim().slice(0, 500)
    },
    correctAnswer: String(q.correctAnswer || 'A').trim().toUpperCase() as QuestionOptionKey,
    explanation: String(q.explanation || 'Refer to standard curriculum material for review.')
      .trim()
      .slice(0, 3000),
    subject: String(q.subject || 'General Studies').trim().slice(0, 120),
    topic: String(q.topic || 'General Topic').trim().slice(0, 160),
    difficulty,
    marks,
    createdBy: String(overrides?.createdBy || q.createdBy || authorUid).trim().slice(0, 128),
    createdByName: String(overrides?.createdByName || q.createdByName || authorName).trim().slice(0, 120)
  };

  if (statementHindi) cleanQuestion.statementHindi = statementHindi;
  if (testId) cleanQuestion.testId = testId;
  if (imageURL) cleanQuestion.imageURL = imageURL;

  return cleanQuestion;
}

export interface PreparedBulkBatch {
  toPersist: Array<{ originalIndex: number; question: Question }>;
  duplicateIndexes: number[];
  invalidIndexes: number[];
}

export function prepareBulkQuestionsBatch(
  incomingQuestions: Array<Omit<Question, 'id'> & { id?: string }>,
  existingBankQuestions: Pick<Question, 'statement'>[],
  authorUid: string,
  authorName: string,
  nowMs: number = Date.now()
): PreparedBulkBatch {
  const seenNormalized = new Set<string>();
  for (const existing of existingBankQuestions) {
    const norm = normalizeStatementKey(existing.statement || '');
    if (norm) seenNormalized.add(norm);
  }

  const toPersist: Array<{ originalIndex: number; question: Question }> = [];
  const duplicateIndexes: number[] = [];
  const invalidIndexes: number[] = [];

  incomingQuestions.forEach((rawQ, idx) => {
    if (!isValidMcqForPersistence(rawQ)) {
      invalidIndexes.push(idx);
      return;
    }

    const norm = normalizeStatementKey(rawQ.statement || '');
    if (norm && seenNormalized.has(norm)) {
      duplicateIndexes.push(idx);
      return;
    }
    if (norm) seenNormalized.add(norm);

    const uniqueSuffix = Math.random().toString(36).slice(2, 8);
    const id = `q-bulk-${nowMs}-${idx}-${uniqueSuffix}`;
    const sanitized = sanitizeQuestionForFirestore(rawQ, authorUid, authorName, {
      id,
      createdBy: authorUid,
      createdByName: authorName
    });

    toPersist.push({ originalIndex: idx, question: sanitized });
  });

  return { toPersist, duplicateIndexes, invalidIndexes };
}

export interface PreparedAppendTestPayload {
  appendedQuestions: Question[];
  addedCount: number;
  duplicatesCount: number;
  skippedInvalidCount: number;
  combinedQuestions: Question[];
  totalQuestions: number;
  maxMarks: number;
  marksPerCorrect: number;
  nextStatus: TestStatus;
  nextApprovalStatus: 'Pending' | 'Approved' | 'Rejected';
  movedFromPublishedToPending: boolean;
  firestoreUpdatePayload: Record<string, unknown>;
  statePatch: Partial<Test>;
}

export function prepareAppendQuestionsToTest(params: {
  targetTest: Test | undefined;
  incomingQuestions: Array<Omit<Question, 'id'> & { id?: string }>;
  callerUid: string;
  callerIsAdmin: boolean;
  authorName: string;
  nowMs?: number;
}): PreparedAppendTestPayload {
  const { targetTest, incomingQuestions, callerUid, callerIsAdmin, authorName, nowMs = Date.now() } = params;

  if (!targetTest) {
    throw new Error('चयनित टेस्ट उपलब्ध नहीं है। (Selected test was not found.)');
  }
  if (!callerIsAdmin && targetTest.createdBy !== callerUid) {
    throw new Error('अनधिकृत प्रयास: आप केवल अपने स्वयं के बनाए हुए टेस्ट में ही प्रश्न जोड़ सकते हैं। (You can only add questions to tests you created.)');
  }
  if (targetTest.status === 'Archived') {
    throw new Error('Archived टेस्ट में नए प्रश्न नहीं जोड़े जा सकते। (Cannot append questions to an Archived test.)');
  }

  const existingQuestions = Array.isArray(targetTest.questions) ? targetTest.questions : [];
  if (
    existingQuestions.length === 0 &&
    (Number(targetTest.totalQuestions) > 0 ||
      targetTest.questionStorage === 'chunks' ||
      (Number(targetTest.chunkCount) || 0) > 0)
  ) {
    throw new Error(
      'टेस्ट के मौजूदा प्रश्न पूरी तरह लोड नहीं हुए हैं। डेटा रीफ़्रेश करने के बाद पुनः प्रयास करें। (Existing assessment questions are not hydrated yet; reload before appending.)'
    );
  }

  const missingExistingKey = existingQuestions.find(q => {
    const k = typeof q?.correctAnswer === 'string' ? q.correctAnswer.trim().toUpperCase() : '';
    return k !== 'A' && k !== 'B' && k !== 'C' && k !== 'D';
  });
  if (missingExistingKey) {
    throw new Error(
      'टेस्ट की मौजूदा प्राइवेट उत्तर कुंजी (answer keys) लोड नहीं हुई हैं, इसलिए मौजूदा प्रश्नों की कुंजी बदलने से बचने हेतु अपडेट रोका गया है। (Private answer keys for existing questions are missing or not loaded; reload or re-migrate before appending.)'
    );
  }

  const existingIds = new Set(existingQuestions.map(q => q.id));
  const existingStatements = new Set<string>();
  for (const existingQ of existingQuestions) {
    const norm = normalizeStatementKey(existingQ.statement || '');
    if (norm) existingStatements.add(norm);
  }

  const appendedQuestions: Question[] = [];
  let duplicatesCount = 0;
  let skippedInvalidCount = 0;

  incomingQuestions.forEach((rawQ, idx) => {
    if (!isValidMcqForPersistence(rawQ)) {
      skippedInvalidCount++;
      return;
    }

    const norm = normalizeStatementKey(rawQ.statement || '');
    if ((rawQ.id && existingIds.has(rawQ.id)) || (norm && existingStatements.has(norm))) {
      duplicatesCount++;
      return;
    }

    if (norm) existingStatements.add(norm);
    const candidateId =
      rawQ.id && !existingIds.has(rawQ.id)
        ? rawQ.id
        : `q-test-appended-${nowMs}-${idx}-${Math.random().toString(36).slice(2, 8)}`;
    existingIds.add(candidateId);

    const sanitized = sanitizeQuestionForFirestore(rawQ, targetTest.createdBy || callerUid, authorName, {
      id: candidateId,
      testId: targetTest.id,
      marks: resolveQuestionMarks(rawQ.marks, DEFAULT_QUESTION_MARKS),
      createdBy: targetTest.createdBy || callerUid,
      createdByName: rawQ.createdByName || authorName
    });
    appendedQuestions.push(sanitized);
  });

  const existingSanitized = existingQuestions.map(q =>
    stripUndefinedDeep(
      sanitizeQuestionForFirestore(q, q.createdBy || targetTest.createdBy || callerUid, q.createdByName || authorName, {
        id: q.id,
        testId: targetTest.id,
        marks: resolveQuestionMarks(q.marks, DEFAULT_QUESTION_MARKS)
      })
    )
  );

  const combinedQuestions = [...existingSanitized, ...appendedQuestions];
  const totalQuestions = combinedQuestions.length;
  if (totalQuestions > MAX_TOTAL_TEST_QUESTIONS) {
    throw new Error(
      `एक टेस्ट में अधिकतम ${MAX_TOTAL_TEST_QUESTIONS} प्रश्न ही जोड़े जा सकते हैं। (Assessment cannot exceed ${MAX_TOTAL_TEST_QUESTIONS} questions; combined total would be ${totalQuestions}.)`
    );
  }
  const maxMarks = calculateTestTotalMarks(combinedQuestions);
  const marksPerCorrect = summarizeTestMarkingScheme(
    combinedQuestions,
    targetTest.marksPerCorrect || DEFAULT_QUESTION_MARKS
  ).minMark;

  // Enforce Admin-Only Test Approval Workflow:
  // If a Teacher modifies a Published / Approved / Rejected / Pending / Scheduled test, it moves to Pending Approval (never auto-published).
  // Draft remains Draft until submitted.
  let nextStatus: TestStatus = targetTest.status;
  let nextApprovalStatus: 'Pending' | 'Approved' | 'Rejected' = targetTest.approvalStatus || 'Pending';
  let movedFromPublishedToPending = false;

  if (!callerIsAdmin) {
    movedFromPublishedToPending = targetTest.status === 'Published';
    nextStatus = targetTest.status === 'Draft' ? 'Draft' : 'Pending Approval';
    nextApprovalStatus = 'Pending';
  }

  const nowIso = new Date(nowMs).toISOString();
  const firestoreUpdatePayload: Record<string, unknown> = stripUndefinedDeep({
    questions: combinedQuestions,
    totalQuestions,
    maxMarks,
    marksPerCorrect,
    createdBy: targetTest.createdBy,
    status: nextStatus,
    approvalStatus: nextApprovalStatus,
    submittedAt: nowIso
  });

  if (!callerIsAdmin) {
    firestoreUpdatePayload.approvedBy = null;
    firestoreUpdatePayload.approvedByName = null;
    firestoreUpdatePayload.approvedAt = null;
  }

  const statePatch: Partial<Test> = {
    questions: combinedQuestions,
    totalQuestions,
    maxMarks,
    marksPerCorrect,
    status: nextStatus,
    approvalStatus: nextApprovalStatus,
    submittedAt: nowIso,
    ...(!callerIsAdmin
      ? {
          approvedBy: undefined,
          approvedByName: undefined,
          approvedAt: undefined
        }
      : {})
  };

  return {
    appendedQuestions,
    addedCount: appendedQuestions.length,
    duplicatesCount,
    skippedInvalidCount,
    combinedQuestions,
    totalQuestions,
    maxMarks,
    marksPerCorrect,
    nextStatus,
    nextApprovalStatus,
    movedFromPublishedToPending,
    firestoreUpdatePayload,
    statePatch
  };
}
