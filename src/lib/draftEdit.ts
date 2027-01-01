import type {
  CandidateQuestionChunkDoc,
  Question,
  Test,
  TestAnswerKeyDoc,
  TestCategory
} from '../types/quiz.ts';
import { applyOfficialFixedMarkingScheme } from './questionMarks.ts';
import { isValidMcqForPersistence, sanitizeQuestionForFirestore } from './questionPersistence.ts';
import {
  ALL_CANDIDATE_CHUNK_IDS,
  MAX_TOTAL_TEST_QUESTIONS,
  splitTestForPrivateAnswerKeys
} from './testAnswerKeys.ts';
import { hydrateAndValidateOwnedTestQuestions } from './testClone.ts';

export type DraftEditTargetStatus = 'Draft' | 'Pending Approval';

export type DraftEditErrorCode =
  | 'UNAUTHENTICATED'
  | 'NOT_FOUND'
  | 'UNAUTHORIZED'
  | 'NOT_DRAFT'
  | 'STALE_DRAFT'
  | 'INVALID_INPUT'
  | 'KEY_MISSING'
  | 'KEY_OWNERSHIP_MISMATCH'
  | 'KEY_TEST_MISMATCH';

export class DraftEditError extends Error {
  public readonly code: DraftEditErrorCode;

  constructor(code: DraftEditErrorCode, message: string) {
    super(message);
    this.name = 'DraftEditError';
    this.code = code;
  }
}

export interface DraftConcurrencyToken {
  updatedAt: string | null;
  draftVersion: number;
  questionCount: number;
}

export interface EditableDraftState {
  id: string;
  title: string;
  description: string;
  category: TestCategory;
  subject: string;
  topic: string;
  durationMinutes: number;
  totalQuestions: number;
  maxMarks: number;
  marksPerCorrect: number;
  negativeMarkingEnabled: boolean;
  negativeMarks: number;
  status: 'Draft';
  questions: Question[];
  concurrencyToken: DraftConcurrencyToken;
}

export type PrepareEditableDraftResult =
  | { ok: true; draft: EditableDraftState }
  | { ok: false; error: string };

export interface DraftUpdatePayload {
  title: string;
  description: string;
  category: TestCategory;
  subject: string;
  topic: string;
  durationMinutes: number;
  questions: Question[];
}

export interface DraftTransactionContext {
  getTest: (testId: string) => Promise<Test | null>;
  getAnswerKey: (testId: string) => Promise<TestAnswerKeyDoc | null>;
  getChunk: (testId: string, chunkId: string) => Promise<CandidateQuestionChunkDoc | null>;
  updateTest: (testId: string, data: Record<string, unknown>) => void;
  setAnswerKey: (testId: string, data: TestAnswerKeyDoc) => void;
  setChunk: (testId: string, chunkId: string, data: CandidateQuestionChunkDoc) => void;
  deleteChunk: (testId: string, chunkId: string) => void;
}

export interface DraftTransactionStore {
  runTransaction: <T>(fn: (tx: DraftTransactionContext) => Promise<T>) => Promise<T>;
}

export interface TransactionalDraftUpdateResult {
  updatedTest: Test;
  updatedDraftVersion: number;
  updatedAt: string;
  storageMode: 'inline' | 'chunks';
  writtenChunkIds: string[];
  deletedStaleChunkIds: string[];
}

function stripUndefinedDeepPure<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(item => stripUndefinedDeepPure(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeepPure(v);
      }
    }
    return out as T;
  }
  return value;
}

function resolveAuthoritativeQuestionCount(test: Pick<Test, 'questions' | 'questionStorage' | 'totalQuestions'>): number {
  if (test.questionStorage === 'chunks') {
    const total = Number(test.totalQuestions);
    return Number.isFinite(total) && total >= 0 ? Math.trunc(total) : 0;
  }
  if (Array.isArray(test.questions) && test.questions.length > 0) {
    return test.questions.length;
  }
  const total = Number(test.totalQuestions);
  return Number.isFinite(total) && total >= 0 ? Math.trunc(total) : 0;
}

/**
 * Extracts a lightweight optimistic concurrency token from a Draft test document.
 */
export function extractDraftConcurrencyToken(
  test: Pick<Test, 'updatedAt' | 'draftVersion' | 'questions' | 'questionStorage' | 'totalQuestions'>
): DraftConcurrencyToken {
  const rawVersion = Number(test.draftVersion);
  return {
    updatedAt: typeof test.updatedAt === 'string' && test.updatedAt.trim() ? test.updatedAt : null,
    draftVersion: Number.isFinite(rawVersion) && rawVersion >= 0 ? Math.trunc(rawVersion) : 0,
    questionCount: resolveAuthoritativeQuestionCount(test)
  };
}

/**
 * Pure catalog eligibility predicate: only the author's own unsubmitted `Draft` rows are draft-editable.
 */
export function canTeacherEditDraftRow(
  test: Pick<Test, 'status' | 'createdBy'> | null | undefined,
  viewerUid: string | null | undefined
): boolean {
  const cleanUid = String(viewerUid || '').trim();
  if (!cleanUid || !test) return false;
  return test.status === 'Draft' && test.createdBy === cleanUid;
}

/**
 * Reuses the safe clone hydration & validation pipeline WITHOUT copying or suffixing `(Copy)`,
 * preserving exact Draft ID, title, metadata, question order/snapshots, and concurrency token.
 */
export function prepareEditableDraftState(params: {
  sourceTest: Test | null | undefined;
  answerKeyDoc?: TestAnswerKeyDoc | null;
  loadedChunks?: Array<{ chunkIndex?: number; questions?: Question[] }>;
  loadedQuestions?: Question[];
  viewerUid: string | null | undefined;
  fallbackTeacherName?: string;
}): PrepareEditableDraftResult {
  const { sourceTest, viewerUid } = params;
  const cleanViewerUid = String(viewerUid || '').trim();
  if (!cleanViewerUid) {
    return {
      ok: false,
      error: 'Authentication required: कृपया ड्राफ्ट संपादित करने के लिए साइन इन करें।'
    };
  }
  if (!sourceTest || typeof sourceTest !== 'object') {
    return {
      ok: false,
      error: 'स्रोत ड्राफ्ट उपलब्ध नहीं है। (Draft assessment not found.)'
    };
  }
  if (sourceTest.createdBy !== cleanViewerUid) {
    return {
      ok: false,
      error: 'Access Denied: आप केवल अपने स्वयं के ड्राफ्ट ही संपादित कर सकते हैं। (You can only edit your own drafts.)'
    };
  }
  if (sourceTest.status !== 'Draft') {
    return {
      ok: false,
      error: `यह टेस्ट अब Draft स्थिति में नहीं है (वर्तमान स्थिति: ${sourceTest.status}) और संपादित नहीं किया जा सकता। (Only unsubmitted Draft assessments can be edited.)`
    };
  }
  const cleanId = String(sourceTest.id || '').trim();
  if (!cleanId) {
    return {
      ok: false,
      error: 'अमान्य ड्राफ्ट आईडी। ड्राफ्ट संपादन खोला नहीं जा सका।'
    };
  }

  const hydrated = hydrateAndValidateOwnedTestQuestions({
    ...params,
    actionLabel: 'edit'
  });
  if (!hydrated.ok) {
    return hydrated;
  }

  // Current teacher drafts preserve Phase 55 fixed marking scheme (+1 / -0.33 / Option E = 0)
  const fixedScheme = applyOfficialFixedMarkingScheme(hydrated.questions);

  return {
    ok: true,
    draft: {
      id: cleanId,
      title: String(sourceTest.title || '').trim(),
      description: String(sourceTest.description || '').trim(),
      category: hydrated.category,
      subject: String(sourceTest.subject || '').trim() || 'General Studies',
      topic: String(sourceTest.topic || '').trim() || 'General Topic',
      durationMinutes: hydrated.durationMinutes,
      totalQuestions: fixedScheme.totalQuestions,
      maxMarks: fixedScheme.maxMarks,
      marksPerCorrect: fixedScheme.marksPerCorrect,
      negativeMarkingEnabled: fixedScheme.negativeMarkingEnabled,
      negativeMarks: fixedScheme.negativeMarks,
      status: 'Draft',
      questions: fixedScheme.questions,
      concurrencyToken: extractDraftConcurrencyToken(sourceTest)
    }
  };
}

export const DRAFT_MIN_DURATION_MINUTES = 5;
export const DRAFT_MAX_DURATION_MINUTES = 180;

/**
 * Validates required draft/assessment metadata fields identically for button clicks and form submit.
 * Preserves input values by returning a friendly bilingual error string when invalid.
 */
export function validateDraftFormInputs(input: {
  title: string;
  description: string;
  subject: string;
  topic: string;
  durationMinutes: number | string;
}): { valid: true; durationMinutes: number } | { valid: false; error: string } {
  const title = String(input.title || '').trim();
  if (!title) {
    return {
      valid: false,
      error: 'कृपया टेस्ट का शीर्षक दर्ज करें। (Test title is required.)'
    };
  }
  if (title.length > 200) {
    return {
      valid: false,
      error: 'टेस्ट का शीर्षक 200 अक्षरों से अधिक नहीं हो सकता। (Title must be 200 characters or fewer.)'
    };
  }

  const description = String(input.description || '').trim();
  if (!description) {
    return {
      valid: false,
      error: 'कृपया टेस्ट का विवरण और लक्ष्य दर्शक दर्ज करें। (Description & target audience are required.)'
    };
  }

  const subject = String(input.subject || '').trim();
  if (!subject) {
    return {
      valid: false,
      error: 'कृपया विषय क्षेत्र (Subject) दर्ज करें। (Subject domain is required.)'
    };
  }
  if (subject.length > 120) {
    return {
      valid: false,
      error: 'विषय नाम 120 अक्षरों से अधिक नहीं हो सकता। (Subject must be 120 characters or fewer.)'
    };
  }

  const topic = String(input.topic || '').trim();
  if (!topic) {
    return {
      valid: false,
      error: 'कृपया टॉपिक / पाठ्यक्रम क्षेत्र (Topic) दर्ज करें। (Topic / syllabus scope is required.)'
    };
  }

  const rawDurationText = typeof input.durationMinutes === 'string' ? input.durationMinutes.trim() : String(input.durationMinutes);
  const duration = Number(rawDurationText);
  if (
    rawDurationText === '' ||
    !Number.isFinite(duration) ||
    !Number.isInteger(duration) ||
    duration < DRAFT_MIN_DURATION_MINUTES ||
    duration > DRAFT_MAX_DURATION_MINUTES
  ) {
    return {
      valid: false,
      error: `कृपया समय-सीमा ${DRAFT_MIN_DURATION_MINUTES} से ${DRAFT_MAX_DURATION_MINUTES} मिनट के बीच पूर्ण संख्या (integer) में दर्ज करें। (Duration must be an integer between ${DRAFT_MIN_DURATION_MINUTES} and ${DRAFT_MAX_DURATION_MINUTES} minutes.)`
    };
  }

  return { valid: true, durationMinutes: duration };
}

/**
 * Detects whether a saved draft/clone question snapshot differs from its current Question Bank entry.
 */
export function hasQuestionSnapshotDiverged(
  snapshot: Question,
  bankQuestion: Question | undefined
): boolean {
  if (!bankQuestion) return false;
  return (
    snapshot.statement !== bankQuestion.statement ||
    snapshot.correctAnswer !== bankQuestion.correctAnswer ||
    (snapshot.explanation || '') !== (bankQuestion.explanation || '') ||
    snapshot.subject !== bankQuestion.subject ||
    snapshot.topic !== bankQuestion.topic ||
    snapshot.difficulty !== bankQuestion.difficulty ||
    snapshot.options.A !== bankQuestion.options.A ||
    snapshot.options.B !== bankQuestion.options.B ||
    snapshot.options.C !== bankQuestion.options.C ||
    snapshot.options.D !== bankQuestion.options.D
  );
}

/**
 * Atomically updates an existing unsubmitted Draft in place (same ID, NEVER creates a duplicate)
 * or submits that same Draft for Admin Approval (`status: 'Pending Approval'`, `approvalStatus: 'Pending'`).
 *
 * All authorization, status, and stale-edit checks run against fresh server reads inside the transaction.
 * All reads happen before any writes. Stale candidate chunks are deleted when shrinking or switching to inline.
 */
export async function executeTransactionalDraftUpdate(params: {
  testId: string;
  callerUid: string | null | undefined;
  callerName?: string;
  targetStatus: DraftEditTargetStatus;
  draftPayload: DraftUpdatePayload;
  expectedConcurrency?: DraftConcurrencyToken | null;
  nowIso?: string;
  store: DraftTransactionStore;
}): Promise<TransactionalDraftUpdateResult> {
  const cleanTestId = String(params.testId || '').trim();
  const cleanCallerUid = String(params.callerUid || '').trim();
  const fallbackTeacherName = String(params.callerName || 'Faculty Educator').trim() || 'Faculty Educator';
  const nowIso = params.nowIso || new Date().toISOString();

  if (!cleanCallerUid) {
    throw new DraftEditError(
      'UNAUTHENTICATED',
      'Authentication required: कृपया ड्राफ्ट सहेजने या भेजने के लिए साइन इन करें।'
    );
  }

  if (!cleanTestId) {
    throw new DraftEditError('INVALID_INPUT', 'अमान्य ड्राफ्ट आईडी। (Invalid draft test ID.)');
  }

  if (params.targetStatus !== 'Draft' && params.targetStatus !== 'Pending Approval') {
    throw new DraftEditError('INVALID_INPUT', 'अमान्य लक्ष्य स्थिति। (Target status must be Draft or Pending Approval.)');
  }

  const trimmedTitle = String(params.draftPayload.title || '').trim();
  if (!trimmedTitle) {
    throw new DraftEditError('INVALID_INPUT', 'टेस्ट का शीर्षक आवश्यक है। (Test title is required.)');
  }
  if (trimmedTitle.length > 200) {
    throw new DraftEditError('INVALID_INPUT', 'टेस्ट का शीर्षक 200 अक्षरों से अधिक नहीं हो सकता। (Title must be 200 characters or fewer.)');
  }

  const trimmedCategory = String(params.draftPayload.category || '').trim() as TestCategory;
  if (!trimmedCategory || trimmedCategory.length > 80) {
    throw new DraftEditError('INVALID_INPUT', 'अमान्य टेस्ट श्रेणी। (Valid category is required.)');
  }

  const trimmedSubject = String(params.draftPayload.subject || '').trim();
  if (!trimmedSubject || trimmedSubject.length > 120) {
    throw new DraftEditError('INVALID_INPUT', 'अमान्य विषय नाम। (Valid subject up to 120 characters is required.)');
  }

  const trimmedTopic = String(params.draftPayload.topic || '').trim() || 'General Topic';
  const trimmedDescription = String(params.draftPayload.description || '').trim();

  const durationMinutes = Number(params.draftPayload.durationMinutes);
  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
    throw new DraftEditError('INVALID_INPUT', 'कृपया समय-सीमा 0 मिनट से अधिक दर्ज करें। (Duration must be greater than 0 minutes.)');
  }

  const rawQuestions = Array.isArray(params.draftPayload.questions) ? params.draftPayload.questions : [];
  if (rawQuestions.length === 0) {
    throw new DraftEditError(
      'INVALID_INPUT',
      'खाली प्रश्न-पत्र सहेजा नहीं जा सकता। कृपया कम से कम 1 वैध प्रश्न जोड़ें। (At least 1 valid MCQ is required.)'
    );
  }
  if (rawQuestions.length > MAX_TOTAL_TEST_QUESTIONS) {
    throw new DraftEditError(
      'INVALID_INPUT',
      `एक टेस्ट में अधिकतम ${MAX_TOTAL_TEST_QUESTIONS} प्रश्न ही रखे जा सकते हैं।`
    );
  }

  const seenQIds = new Set<string>();
  const sanitizedQuestions: Question[] = [];
  for (let idx = 0; idx < rawQuestions.length; idx++) {
    const q = rawQuestions[idx];
    if (!q || typeof q !== 'object') {
      throw new DraftEditError('INVALID_INPUT', `प्रश्न #${idx + 1} अमान्य है।`);
    }
    if (q.createdBy && q.createdBy !== cleanCallerUid) {
      throw new DraftEditError(
        'UNAUTHORIZED',
        'Security Violation: एक या अधिक प्रश्न आपके खाते से संबंधित नहीं हैं।'
      );
    }
    if (!isValidMcqForPersistence(q)) {
      throw new DraftEditError(
        'INVALID_INPUT',
        `प्रश्न #${idx + 1} मान्य MCQ नहीं है (विकल्प A–D, बिना Option E के, और मान्य A–D उत्तर कुंजी आवश्यक है)।`
      );
    }
    const qId = String(q.id || '').trim();
    if (!qId) {
      throw new DraftEditError('INVALID_INPUT', `प्रश्न #${idx + 1} में प्रश्न आईडी नहीं है।`);
    }
    if (seenQIds.has(qId)) {
      throw new DraftEditError('INVALID_INPUT', `डुप्लिकेट प्रश्न आईडी ("${qId}") मिली।`);
    }
    seenQIds.add(qId);
    sanitizedQuestions.push(
      sanitizeQuestionForFirestore(q, cleanCallerUid, fallbackTeacherName, {
        id: qId,
        testId: cleanTestId,
        createdBy: cleanCallerUid,
        createdByName: q.createdByName || fallbackTeacherName
      })
    );
  }

  // Enforce Phase 55 fixed marking scheme (+1 / -0.33 / Option E = 0, maxMarks = totalQuestions)
  const fixedScheme = applyOfficialFixedMarkingScheme(sanitizedQuestions);

  return params.store.runTransaction(async tx => {
    // 1. Fresh read of tests/{testId}
    const freshTest = await tx.getTest(cleanTestId);
    if (!freshTest) {
      throw new DraftEditError(
        'NOT_FOUND',
        'यह ड्राफ्ट अब उपलब्ध नहीं है या हटा दिया गया है। (Draft not found.)'
      );
    }

    if (freshTest.createdBy !== cleanCallerUid) {
      throw new DraftEditError(
        'UNAUTHORIZED',
        'Access Denied: आप केवल अपने स्वयं के बनाए हुए ड्राफ्ट ही अपडेट कर सकते हैं।'
      );
    }

    if (freshTest.status !== 'Draft') {
      throw new DraftEditError(
        'NOT_DRAFT',
        `यह टेस्ट अब Draft स्थिति में नहीं है (वर्तमान स्थिति: ${freshTest.status})। बदलाव सहेजे नहीं गए ताकि कोई स्वीकृत/लंबित/प्रकाशित टेस्ट प्रभावित न हो।`
      );
    }

    // 2. Optimistic concurrency check against fresh server document
    const freshToken = extractDraftConcurrencyToken(freshTest);
    if (params.expectedConcurrency) {
      const exp = params.expectedConcurrency;
      if (
        exp.draftVersion !== freshToken.draftVersion ||
        exp.updatedAt !== freshToken.updatedAt ||
        exp.questionCount !== freshToken.questionCount
      ) {
        throw new DraftEditError(
          'STALE_DRAFT',
          'यह ड्राफ्ट किसी अन्य टैब/डिवाइस में बदला जा चुका है। आपके बदलाव सुरक्षित हैं — कृपया सूची से ड्राफ्ट दोबारा खोलकर पुनः प्रयास करें। (Stale draft conflict detected; your local edits were preserved.)'
        );
      }
    }

    // 3. Fresh read of testAnswerKeys/{testId}
    const freshAnswerKey = await tx.getAnswerKey(cleanTestId);
    if (freshTest.hasPrivateAnswerKeys === true && !freshAnswerKey) {
      throw new DraftEditError(
        'KEY_MISSING',
        'Security Error: इस ड्राफ्ट की प्राइवेट उत्तर कुंजी (testAnswerKeys) नहीं मिली। असुरक्षित या अधूरे अपडेट को रोकने के लिए सेव रद्द किया गया। (Private answer key document is missing.)'
      );
    }
    if (freshAnswerKey) {
      if (freshAnswerKey.testId && freshAnswerKey.testId !== cleanTestId) {
        throw new DraftEditError(
          'KEY_TEST_MISMATCH',
          'Security Error: मौजूदा उत्तर कुंजी दस्तावेज़ इस टेस्ट से मेल नहीं खाता। अपडेट रोका गया।'
        );
      }
      if (freshAnswerKey.createdBy && freshAnswerKey.createdBy !== cleanCallerUid) {
        throw new DraftEditError(
          'KEY_OWNERSHIP_MISMATCH',
          'Access Denied: इस ड्राफ्ट की उत्तर कुंजी आपके खाते से संबंधित नहीं है।'
        );
      }
    }

    // 4. Prepare split payload (inline <= 40 with chunkCount=0, or chunks 41..200 with questions=[])
    const nextDraftVersion = freshToken.draftVersion + 1;
    const teacherName = freshTest.teacherName || fallbackTeacherName;

    const mergedFullTest: Test = stripUndefinedDeepPure({
      ...freshTest,
      id: cleanTestId,
      title: trimmedTitle,
      description: trimmedDescription,
      category: trimmedCategory,
      subject: trimmedSubject,
      topic: trimmedTopic,
      durationMinutes,
      totalQuestions: fixedScheme.totalQuestions,
      maxMarks: fixedScheme.maxMarks,
      marksPerCorrect: fixedScheme.marksPerCorrect,
      negativeMarkingEnabled: fixedScheme.negativeMarkingEnabled,
      negativeMarks: fixedScheme.negativeMarks,
      status: params.targetStatus,
      approvalStatus: 'Pending',
      createdBy: freshTest.createdBy,
      teacherName,
      submittedAt: params.targetStatus === 'Pending Approval' ? nowIso : (freshTest.submittedAt || nowIso),
      updatedAt: nowIso,
      draftVersion: nextDraftVersion,
      hasPrivateAnswerKeys: true,
      questions: fixedScheme.questions
    });

    const { sanitizedTest, answerKeyDoc, candidateChunks, staleChunkIds } =
      splitTestForPrivateAnswerKeys(mergedFullTest, nowIso);

    // 5. Read ONLY potentially existing stale chunks BEFORE issuing any writes
    const prevChunkCount = Number(freshTest.chunkCount) || 0;
    const mayHaveOldChunks = freshTest.questionStorage === 'chunks' || prevChunkCount > 0;
    const existingStaleChunkIds: string[] = [];

    if (mayHaveOldChunks) {
      const upperBound = Math.min(
        ALL_CANDIDATE_CHUNK_IDS.length,
        Math.max(prevChunkCount, freshTest.questionStorage === 'chunks' ? ALL_CANDIDATE_CHUNK_IDS.length : 0)
      );
      const staleCandidates = staleChunkIds.filter(id => Number(id) < upperBound);
      for (const staleId of staleCandidates) {
        const chunkDoc = await tx.getChunk(cleanTestId, staleId);
        if (chunkDoc) {
          existingStaleChunkIds.push(staleId);
        }
      }
    }

    // 6. Execute ALL atomic writes (update existing test doc in place — NEVER create a duplicate)
    const testUpdatePayload: Record<string, unknown> = stripUndefinedDeepPure({
      id: cleanTestId,
      title: trimmedTitle,
      description: trimmedDescription,
      category: trimmedCategory,
      subject: trimmedSubject,
      topic: trimmedTopic,
      durationMinutes,
      totalQuestions: sanitizedTest.totalQuestions,
      maxMarks: sanitizedTest.maxMarks,
      marksPerCorrect: sanitizedTest.marksPerCorrect,
      negativeMarkingEnabled: sanitizedTest.negativeMarkingEnabled,
      negativeMarks: sanitizedTest.negativeMarks,
      status: params.targetStatus,
      approvalStatus: 'Pending',
      approvedBy: null,
      approvedByName: null,
      approvedAt: null,
      createdBy: freshTest.createdBy,
      teacherName,
      submittedAt: mergedFullTest.submittedAt,
      updatedAt: nowIso,
      draftVersion: nextDraftVersion,
      hasPrivateAnswerKeys: true,
      questions: sanitizedTest.questions,
      questionStorage: sanitizedTest.questionStorage,
      chunkCount: sanitizedTest.chunkCount
    });

    tx.updateTest(cleanTestId, testUpdatePayload);
    tx.setAnswerKey(cleanTestId, stripUndefinedDeepPure(answerKeyDoc));

    const writtenChunkIds: string[] = [];
    for (const chunk of candidateChunks) {
      tx.setChunk(cleanTestId, chunk.chunkId, stripUndefinedDeepPure(chunk.doc));
      writtenChunkIds.push(chunk.chunkId);
    }
    for (const staleId of existingStaleChunkIds) {
      tx.deleteChunk(cleanTestId, staleId);
    }

    const updatedTest: Test = stripUndefinedDeepPure({
      ...mergedFullTest,
      approvedBy: undefined,
      approvedByName: undefined,
      approvedAt: undefined,
      questionStorage: sanitizedTest.questionStorage,
      chunkCount: sanitizedTest.chunkCount,
      hasPrivateAnswerKeys: true
    });

    return {
      updatedTest,
      updatedDraftVersion: nextDraftVersion,
      updatedAt: nowIso,
      storageMode: sanitizedTest.questionStorage === 'chunks' ? 'chunks' : 'inline',
      writtenChunkIds,
      deletedStaleChunkIds: existingStaleChunkIds
    };
  });
}
