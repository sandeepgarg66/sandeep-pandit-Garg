import type {
  CandidateQuestionChunkDoc,
  PlatformSettings,
  Question,
  Test,
  TestAnswerKeyDoc
} from '../types/quiz.ts';
import { isDemoTestRecord } from './demoMode.ts';
import {
  DEFAULT_QUESTION_MARKS,
  calculateTestTotalMarks,
  parsePositiveMarks,
  roundMarks,
  summarizeTestMarkingScheme
} from './questionMarks.ts';
import {
  ALL_CANDIDATE_CHUNK_IDS,
  MAX_INLINE_PUBLIC_QUESTIONS,
  MAX_TOTAL_TEST_QUESTIONS,
  checkPrivateAnswerKeyParity,
  hydrateTestWithPrivateAnswerKeys,
  normalizeOptionKey,
  sanitizeQuestionsForCandidatePure,
  splitTestForPrivateAnswerKeys,
  validateCompletePrivateAnswerKeys
} from './testAnswerKeys.ts';

const VALID_DOC_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export type CandidateIneligibilityReason =
  | 'missing_record'
  | 'demo_record'
  | 'not_published'
  | 'unmigrated_legacy_keys'
  | 'empty_questions'
  | 'exceeds_max_questions'
  | 'count_mismatch'
  | 'chunk_metadata_mismatch'
  | 'invalid_duration'
  | 'invalid_negative_marks'
  | 'invalid_schedule_window'
  | 'outside_schedule_window'
  | 'invalid_question_structure'
  | 'duplicate_question_id'
  | 'marks_mismatch';

export interface CandidateTestEligibilityResult {
  eligible: boolean;
  reasons: CandidateIneligibilityReason[];
}

export interface EducatorTestHealth {
  code:
    | 'ready'
    | 'unmigrated_legacy'
    | 'empty_questions'
    | 'count_or_marks_mismatch'
    | 'invalid_config'
    | 'outside_schedule_window'
    | 'unpublished';
  label: string;
  severity: 'success' | 'warning' | 'error' | 'neutral';
  actionableHint: string;
  reasons: CandidateIneligibilityReason[];
}

function parseScheduleTimestampMs(
  rawValue: unknown,
  isEndBoundary: boolean
): { valid: boolean; ms: number | null } {
  if (rawValue === undefined || rawValue === null) {
    return { valid: true, ms: null };
  }
  if (typeof rawValue !== 'string') {
    return { valid: false, ms: null };
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return { valid: true, ms: null };
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const iso = isEndBoundary ? `${trimmed}T23:59:59.999Z` : `${trimmed}T00:00:00.000Z`;
    const parsed = Date.parse(iso);
    return Number.isFinite(parsed) ? { valid: true, ms: parsed } : { valid: false, ms: null };
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? { valid: true, ms: parsed } : { valid: false, ms: null };
}

function addReason(reasons: CandidateIneligibilityReason[], reason: CandidateIneligibilityReason) {
  if (!reasons.includes(reason)) {
    reasons.push(reason);
  }
}

/**
 * Evaluates strictly whether a raw assessment record is safe, consistent, server-scorable,
 * non-empty, and eligible for candidate display and attempt startup.
 * Must be called BEFORE any client-side normalization that overwrites totalQuestions/maxMarks.
 */
export function evaluateCandidateTestEligibility(
  test: Partial<Test> | null | undefined,
  options?: { allowDemo?: boolean; nowMs?: number }
): CandidateTestEligibilityResult {
  if (!test || typeof test !== 'object') {
    return { eligible: false, reasons: ['missing_record'] };
  }

  const allowDemo = options?.allowDemo === true;
  const nowMs = options?.nowMs ?? Date.now();
  const reasons: CandidateIneligibilityReason[] = [];
  const isDemo = isDemoTestRecord(test);

  if (isDemo && !allowDemo) {
    addReason(reasons, 'demo_record');
  }

  if (test.status !== 'Published') {
    addReason(reasons, 'not_published');
  }

  if (!isDemo && test.hasPrivateAnswerKeys !== true) {
    addReason(reasons, 'unmigrated_legacy_keys');
  }

  const duration = Number(test.durationMinutes);
  if (!Number.isFinite(duration) || duration <= 0) {
    addReason(reasons, 'invalid_duration');
  }

  if (test.negativeMarkingEnabled === true) {
    const neg = Number(test.negativeMarks);
    if (!Number.isFinite(neg) || neg < 0) {
      addReason(reasons, 'invalid_negative_marks');
    }
  }

  const startParsed = parseScheduleTimestampMs(test.startDate, false);
  const endParsed = parseScheduleTimestampMs(test.endDate, true);
  if (!startParsed.valid || !endParsed.valid) {
    addReason(reasons, 'invalid_schedule_window');
  } else {
    if (startParsed.ms !== null && endParsed.ms !== null && startParsed.ms > endParsed.ms) {
      addReason(reasons, 'invalid_schedule_window');
    }
    if (
      (startParsed.ms !== null && nowMs < startParsed.ms) ||
      (endParsed.ms !== null && nowMs > endParsed.ms)
    ) {
      addReason(reasons, 'outside_schedule_window');
    }
  }

  const questions = Array.isArray(test.questions) ? test.questions : [];
  if (questions.length === 0) {
    addReason(reasons, 'empty_questions');
  } else if (questions.length > MAX_TOTAL_TEST_QUESTIONS) {
    addReason(reasons, 'exceeds_max_questions');
  }

  const seenQuestionIds = new Set<string>();
  for (const q of questions) {
    if (!q || typeof q !== 'object') {
      addReason(reasons, 'invalid_question_structure');
      continue;
    }
    const qId = typeof q.id === 'string' ? q.id.trim() : '';
    if (!qId || !VALID_DOC_ID_REGEX.test(qId)) {
      addReason(reasons, 'invalid_question_structure');
    } else if (seenQuestionIds.has(qId)) {
      addReason(reasons, 'duplicate_question_id');
    } else {
      seenQuestionIds.add(qId);
    }

    const statement = typeof q.statement === 'string' ? q.statement.trim() : '';
    const opts = q.options;
    const hasAllFourOptions =
      Boolean(opts && typeof opts === 'object') &&
      typeof opts?.A === 'string' &&
      opts.A.trim().length > 0 &&
      typeof opts?.B === 'string' &&
      opts.B.trim().length > 0 &&
      typeof opts?.C === 'string' &&
      opts.C.trim().length > 0 &&
      typeof opts?.D === 'string' &&
      opts.D.trim().length > 0;

    if (!statement || !hasAllFourOptions) {
      addReason(reasons, 'invalid_question_structure');
    }

    if (q.marks !== undefined && parsePositiveMarks(q.marks) === null) {
      addReason(reasons, 'marks_mismatch');
    }
  }

  const storedTotalQuestions = Number(test.totalQuestions);
  if (!Number.isInteger(storedTotalQuestions) || storedTotalQuestions !== questions.length) {
    addReason(reasons, 'count_mismatch');
  }

  if (test.questionStorage === 'chunks' && questions.length > 0) {
    const expectedChunks = Math.ceil(questions.length / MAX_INLINE_PUBLIC_QUESTIONS);
    const storedChunkCount = Number(test.chunkCount);
    if (!Number.isInteger(storedChunkCount) || storedChunkCount !== expectedChunks) {
      addReason(reasons, 'chunk_metadata_mismatch');
    }
  }

  if (questions.length > 0) {
    const computedMaxMarks = calculateTestTotalMarks(questions);
    const storedMaxMarks = Number(test.maxMarks);
    if (
      !Number.isFinite(storedMaxMarks) ||
      storedMaxMarks <= 0 ||
      Math.abs(roundMarks(storedMaxMarks) - computedMaxMarks) > 0.01
    ) {
      addReason(reasons, 'marks_mismatch');
    }
  }

  return {
    eligible: reasons.length === 0,
    reasons
  };
}

export function isEligibleCandidatePublishedTest(
  test: Partial<Test> | null | undefined,
  options?: { allowDemo?: boolean; nowMs?: number }
): boolean {
  return evaluateCandidateTestEligibility(test, options).eligible;
}

export function filterEligibleCandidatePublishedTests<T extends Partial<Test>>(
  tests: ReadonlyArray<T> | null | undefined,
  options?: { allowDemo?: boolean; nowMs?: number }
): T[] {
  if (!Array.isArray(tests)) return [];
  return tests.filter(t => isEligibleCandidatePublishedTest(t, options));
}

export function getCandidateBlockReasonMessage(
  test: Partial<Test> | null | undefined,
  options?: { allowDemo?: boolean; nowMs?: number }
): string {
  const { reasons } = evaluateCandidateTestEligibility(test, options);
  if (reasons.includes('empty_questions')) {
    return 'इस परीक्षा में अभी कोई वैध प्रश्न उपलब्ध नहीं है, इसलिए इसे शुरू नहीं किया जा सकता। (This test has zero valid questions and cannot be started.)';
  }
  if (reasons.includes('unmigrated_legacy_keys')) {
    return 'यह परीक्षा अभी अपग्रेड/माइग्रेशन की प्रक्रिया में है और आधिकारिक स्कोरिंग के लिए तैयार नहीं है। (This assessment is awaiting key migration and cannot be started.)';
  }
  if (reasons.includes('outside_schedule_window')) {
    return 'यह परीक्षा अभी निर्धारित समय-सीमा के बाहर है। (This assessment is outside its scheduled availability window.)';
  }
  if (reasons.includes('not_published')) {
    return 'यह परीक्षा वर्तमान में प्रकाशित नहीं है। (This assessment is not currently published.)';
  }
  return 'यह परीक्षा अभी अमान्य या अपूर्ण कॉन्फ़िगरेशन के कारण उपलब्ध नहीं है। (This assessment is unavailable due to incomplete configuration.)';
}

export function evaluateEducatorTestHealth(
  test: Partial<Test> | null | undefined,
  nowMs: number = Date.now()
): EducatorTestHealth {
  const { eligible, reasons } = evaluateCandidateTestEligibility(test, {
    allowDemo: false,
    nowMs
  });

  if (eligible) {
    return {
      code: 'ready',
      label: 'Candidate-Eligible (Live)',
      severity: 'success',
      actionableHint: 'Published, migrated with private answer keys, and consistent counts/marks.',
      reasons
    };
  }

  if (reasons.includes('unmigrated_legacy_keys')) {
    return {
      code: 'unmigrated_legacy',
      label: 'Legacy — Migration Needed',
      severity: 'error',
      actionableHint:
        'Missing private server answer keys. Hidden from candidates until keys are migrated and saved.',
      reasons
    };
  }

  if (reasons.includes('empty_questions')) {
    return {
      code: 'empty_questions',
      label: '0 Questions — Add MCQs',
      severity: 'error',
      actionableHint: 'No questions attached. Attach at least 1 valid MCQ before publishing.',
      reasons
    };
  }

  if (
    reasons.includes('count_mismatch') ||
    reasons.includes('marks_mismatch') ||
    reasons.includes('chunk_metadata_mismatch')
  ) {
    return {
      code: 'count_or_marks_mismatch',
      label: 'Count/Marks Mismatch',
      severity: 'warning',
      actionableHint:
        'Stored totalQuestions or maxMarks do not match attached questions. Edit & save to resync.',
      reasons
    };
  }

  if (
    reasons.includes('invalid_duration') ||
    reasons.includes('invalid_negative_marks') ||
    reasons.includes('invalid_question_structure') ||
    reasons.includes('duplicate_question_id') ||
    reasons.includes('invalid_schedule_window') ||
    reasons.includes('exceeds_max_questions')
  ) {
    return {
      code: 'invalid_config',
      label: 'Invalid Config — Fix Required',
      severity: 'error',
      actionableHint:
        'Review duration, schedule dates, or question options A–D before candidate delivery.',
      reasons
    };
  }

  if (reasons.includes('outside_schedule_window') && test?.status === 'Published') {
    return {
      code: 'outside_schedule_window',
      label: 'Outside Schedule Window',
      severity: 'warning',
      actionableHint: 'Status is Published, but current date is outside startDate / endDate.',
      reasons
    };
  }

  const statusText = String(test?.status || 'Draft');
  return {
    code: 'unpublished',
    label: `${statusText} (Not Live)`,
    severity: 'neutral',
    actionableHint:
      statusText === 'Draft'
        ? 'Draft is hidden from candidates until approved and published.'
        : statusText === 'Pending Approval'
        ? 'Awaiting admin review before candidates can view or start it.'
        : 'Not currently visible in the live candidate catalog.',
    reasons
  };
}

const LIVE_EXAM_BANNER_CLAIM_REGEX =
  /\b(live|all-india|mock test series|started|ongoing|active now)\b|लाइव|मॉक टेस्ट सीरीज़/i;

/**
 * Guards homepage announcement banners against showing a false "LIVE" test series
 * notice when there are zero eligible published tests or catalog loading failed.
 */
export function shouldShowHomepageBanner(params: {
  platformSettings?: Partial<PlatformSettings> | null;
  readyPublishedCount: number;
  hasError?: boolean;
  officialExamServerReady?: boolean;
}): boolean {
  if (params.hasError) return false;
  const settings = params.platformSettings;
  if (!settings || settings.isBannerActive !== true) return false;
  const text = typeof settings.bannerAnnouncement === 'string' ? settings.bannerAnnouncement.trim() : '';
  if (!text) return false;

  if (
    LIVE_EXAM_BANNER_CLAIM_REGEX.test(text) &&
    (params.readyPublishedCount <= 0 || params.officialExamServerReady === false)
  ) {
    return false;
  }

  return true;
}

const APPROVAL_OPTION_E_LEAK_REGEX =
  /\b(?:option\s*e|unattempted|no\s*response|skip\s*question)\b|अनुत्तरित/i;

export interface PreparedTestApprovalPlan {
  firestoreTestUpdate: Record<string, unknown>;
  answerKeyWrite: TestAnswerKeyDoc | null;
  chunkWrites: Array<{ chunkId: string; doc: CandidateQuestionChunkDoc }>;
  staleChunkIds: string[];
  statePatch: Partial<Test>;
  migratedLegacyKeys: boolean;
  questionStorage: 'inline' | 'chunks';
  chunkCount: number;
  totalQuestions: number;
  maxMarks: number;
  marksPerCorrect: number;
}

/**
 * Pure workflow planner for Admin `approveTest` / `publishTest`.
 * Enforces:
 * - Non-empty valid A-D MCQs (no Option E leakage)
 * - Valid duration, negative marks, and schedule window
 * - Parity between `tests` metadata (`totalQuestions`, `maxMarks`, `marksPerCorrect`, `questionStorage`, `chunkCount`),
 *   `candidateChunks`, and `testAnswerKeys`
 * - Safe inline legacy private-key migration when inline A-D keys exist, failing closed otherwise
 * - Clears stale rejection fields when approved & published
 */
export function prepareTestForApprovalAndPublish(params: {
  rawTest: Test;
  effectiveQuestions: Question[];
  rawKeyDoc: TestAnswerKeyDoc | null | undefined;
  adminUid: string;
  adminName: string;
  approvedTimestamp: string;
}): PreparedTestApprovalPlan {
  const { rawTest, effectiveQuestions, rawKeyDoc, adminUid, adminName, approvedTimestamp } = params;

  if (!rawTest || typeof rawTest !== 'object') {
    throw new Error('Assessment document not found.');
  }
  if (!String(rawTest.title || '').trim()) {
    throw new Error('Cannot publish test: title is required.');
  }

  const questions = Array.isArray(effectiveQuestions) ? effectiveQuestions : [];
  if (questions.length === 0) {
    throw new Error('Cannot publish test: at least 1 valid MCQ is required (empty papers cannot be published).');
  }
  if (questions.length > MAX_TOTAL_TEST_QUESTIONS) {
    throw new Error(`Cannot publish test: question count (${questions.length}) exceeds maximum of ${MAX_TOTAL_TEST_QUESTIONS}.`);
  }

  for (const q of questions) {
    const opts = q?.options;
    if (
      !opts ||
      APPROVAL_OPTION_E_AK_CHECK(opts.A) ||
      APPROVAL_OPTION_E_AK_CHECK(opts.B) ||
      APPROVAL_OPTION_E_AK_CHECK(opts.C) ||
      APPROVAL_OPTION_E_AK_CHECK(opts.D)
    ) {
      throw new Error(
        `Cannot publish test: question "${q?.id || 'unknown'}" contains an invalid Option E / Unattempted label inside options A-D.`
      );
    }
  }

  const computedTotalQuestions = questions.length;
  const computedMaxMarks = calculateTestTotalMarks(questions);
  const computedMarksPerCorrect = summarizeTestMarkingScheme(
    questions,
    rawTest.marksPerCorrect || DEFAULT_QUESTION_MARKS
  ).minMark;
  const expectedStorage: 'inline' | 'chunks' =
    computedTotalQuestions > MAX_INLINE_PUBLIC_QUESTIONS ? 'chunks' : 'inline';
  const expectedChunkCount =
    expectedStorage === 'chunks'
      ? Math.ceil(computedTotalQuestions / MAX_INLINE_PUBLIC_QUESTIONS)
      : 0;

  const structuralCheck = evaluateCandidateTestEligibility(
    {
      ...rawTest,
      questions,
      status: 'Published',
      hasPrivateAnswerKeys: true,
      totalQuestions: computedTotalQuestions,
      maxMarks: computedMaxMarks,
      chunkCount: expectedChunkCount,
      questionStorage: expectedStorage
    },
    { allowDemo: false }
  );

  const blockingReasons = structuralCheck.reasons.filter(r => r !== 'outside_schedule_window');
  if (blockingReasons.length > 0) {
    if (blockingReasons.includes('invalid_schedule_window')) {
      throw new Error('Cannot publish test: schedule start date/time must be valid and before the end deadline.');
    }
    if (blockingReasons.includes('invalid_duration')) {
      throw new Error('Cannot publish test: durationMinutes must be greater than 0.');
    }
    if (blockingReasons.includes('invalid_negative_marks')) {
      throw new Error('Cannot publish test: negative marking penalty cannot be negative.');
    }
    if (blockingReasons.includes('duplicate_question_id')) {
      throw new Error('Cannot publish test: duplicate question IDs detected inside assessment.');
    }
    throw new Error('Cannot publish test: question structure, options A-D, or marks are invalid.');
  }

  const rawInlineQuestions = Array.isArray(rawTest.questions) ? rawTest.questions : [];
  const hasInlineSecrets = rawInlineQuestions.some(q => {
    const rec = q as unknown as Record<string, unknown>;
    return 'correctAnswer' in rec || 'explanation' in rec;
  });
  const hasAllInlineKeys = questions.every(q => normalizeOptionKey(q?.correctAnswer) !== null);

  const keyBaseCheck = validateCompletePrivateAnswerKeys(
    { id: rawTest.id, questions },
    rawKeyDoc
  );

  let hydratedQuestions: Question[] = questions;
  let answerKeyWrite: TestAnswerKeyDoc | null = null;
  let chunkWrites: Array<{ chunkId: string; doc: CandidateQuestionChunkDoc }> = [];
  let staleChunkIds: string[] = [];
  let migratedLegacyKeys = false;
  let sanitizedInlineQuestions: Question[] = [];

  if (!keyBaseCheck.valid) {
    if (!hasAllInlineKeys) {
      throw new Error(
        'Cannot publish test: private answer keys are incomplete or missing. Please migrate or re-save answer keys before publishing.'
      );
    }
    const split = splitTestForPrivateAnswerKeys(
      {
        ...rawTest,
        questions,
        marksPerCorrect: computedMarksPerCorrect
      },
      approvedTimestamp
    );
    answerKeyWrite = split.answerKeyDoc;
    chunkWrites = split.candidateChunks;
    staleChunkIds = split.staleChunkIds;
    sanitizedInlineQuestions = split.sanitizedTest.questions;
    hydratedQuestions = questions;
    migratedLegacyKeys = true;
  } else {
    const parity = checkPrivateAnswerKeyParity({ id: rawTest.id, questions }, rawKeyDoc);
    if (!parity.valid && parity.mismatchType === 'marks_mismatch') {
      throw new Error(`Cannot publish test: ${parity.reason}`);
    }

    const hydrated = hydrateTestWithPrivateAnswerKeys(
      { ...rawTest, questions },
      rawKeyDoc
    );
    if (!hydrated) {
      throw new Error('Cannot publish test: private answer keys are incomplete or missing.');
    }
    hydratedQuestions = hydrated.questions;

    const needsStorageMigrationOrResync =
      expectedStorage === 'chunks' ||
      rawTest.questionStorage === 'chunks' ||
      (Number(rawTest.chunkCount) || 0) !== expectedChunkCount ||
      rawInlineQuestions.length > MAX_INLINE_PUBLIC_QUESTIONS ||
      hasInlineSecrets ||
      !parity.valid ||
      rawTest.hasPrivateAnswerKeys !== true;

    if (needsStorageMigrationOrResync) {
      const split = splitTestForPrivateAnswerKeys(
        {
          ...hydrated,
          marksPerCorrect: computedMarksPerCorrect
        },
        approvedTimestamp
      );
      if (!parity.valid) {
        answerKeyWrite = split.answerKeyDoc;
      }
      if (expectedStorage === 'chunks' || rawTest.questionStorage === 'chunks' || (Number(rawTest.chunkCount) || 0) > 0) {
        chunkWrites = split.candidateChunks;
        staleChunkIds = split.staleChunkIds;
      }
      sanitizedInlineQuestions = split.sanitizedTest.questions;
    } else {
      sanitizedInlineQuestions = sanitizeQuestionsForCandidatePure(questions) as unknown as Question[];
    }
  }

  const firestoreTestUpdate: Record<string, unknown> = {
    status: 'Published',
    approvalStatus: 'Approved',
    approvedBy: adminUid,
    approvedByName: adminName,
    approvedAt: approvedTimestamp,
    rejectedBy: null,
    rejectedByName: null,
    rejectedAt: null,
    rejectionReason: null,
    questions: sanitizedInlineQuestions,
    questionStorage: expectedStorage,
    chunkCount: expectedChunkCount,
    totalQuestions: computedTotalQuestions,
    maxMarks: computedMaxMarks,
    marksPerCorrect: computedMarksPerCorrect,
    hasPrivateAnswerKeys: true,
    answerKeyMigratedAt: rawTest.answerKeyMigratedAt || approvedTimestamp
  };

  if (expectedStorage === 'inline' && (rawTest.questionStorage === 'chunks' || (Number(rawTest.chunkCount) || 0) > 0)) {
    staleChunkIds = [...ALL_CANDIDATE_CHUNK_IDS];
  }

  const statePatch: Partial<Test> = {
    status: 'Published',
    approvalStatus: 'Approved',
    approvedBy: adminUid,
    approvedByName: adminName,
    approvedAt: approvedTimestamp,
    rejectedBy: undefined,
    rejectedByName: undefined,
    rejectedAt: undefined,
    rejectionReason: undefined,
    questions: hydratedQuestions,
    questionStorage: expectedStorage,
    chunkCount: expectedChunkCount,
    totalQuestions: computedTotalQuestions,
    maxMarks: computedMaxMarks,
    marksPerCorrect: computedMarksPerCorrect,
    hasPrivateAnswerKeys: true,
    answerKeyMigratedAt: rawTest.answerKeyMigratedAt || approvedTimestamp
  };

  return {
    firestoreTestUpdate,
    answerKeyWrite,
    chunkWrites,
    staleChunkIds,
    statePatch,
    migratedLegacyKeys,
    questionStorage: expectedStorage,
    chunkCount: expectedChunkCount,
    totalQuestions: computedTotalQuestions,
    maxMarks: computedMaxMarks,
    marksPerCorrect: computedMarksPerCorrect
  };
}

function APPROVAL_OPTION_E_AK_CHECK(value: unknown): boolean {
  return typeof value !== 'string' || !value.trim() || APPROVAL_OPTION_E_LEAK_REGEX.test(value);
}

/**
 * Validates schedule window and ensures scheduled assessments stay `Published`
 * (readable in Firestore rules during their `[startDate, endDate]` availability window)
 * without bypassing approval, empty-paper, or private-key requirements.
 */
export function prepareScheduleTestUpdate(params: {
  test: Test | undefined;
  startDate: string;
  endDate: string;
}): { startDate: string; endDate: string; nextStatus: 'Published' } {
  const { test } = params;
  if (!test) {
    throw new Error('Assessment not found.');
  }
  const startDate = String(params.startDate || '').trim();
  const endDate = String(params.endDate || '').trim();
  if (!startDate || !endDate) {
    throw new Error('Please provide both start and end dates for the schedule window.');
  }
  const startParsed = parseScheduleTimestampMs(startDate, false);
  const endParsed = parseScheduleTimestampMs(endDate, true);
  if (!startParsed.valid || !endParsed.valid || startParsed.ms === null || endParsed.ms === null) {
    throw new Error('Please enter valid start and end date/time values.');
  }
  if (startParsed.ms > endParsed.ms) {
    throw new Error('Schedule start date/time must be earlier than or equal to the end deadline.');
  }

  const health = evaluateEducatorTestHealth(test);
  if (health.code === 'unmigrated_legacy') {
    throw new Error('Cannot schedule legacy test without private answer keys. Approve & migrate keys first.');
  }
  if (health.code === 'empty_questions') {
    throw new Error('Cannot schedule an empty assessment (0 questions). Add MCQs first.');
  }
  if (health.code === 'count_or_marks_mismatch' || health.code === 'invalid_config') {
    if (!health.reasons.includes('invalid_schedule_window') || health.reasons.length > 1) {
      throw new Error(`Cannot schedule test: ${health.actionableHint}`);
    }
  }

  if (test.status !== 'Published' && test.status !== 'Scheduled') {
    throw new Error(
      `Cannot schedule a "${test.status}" assessment directly. Approve & Publish it first, then set its schedule window.`
    );
  }

  return {
    startDate,
    endDate,
    nextStatus: 'Published'
  };
}

export interface LegacyMigrationWarningSummary {
  totalUnmigratedCount: number;
  publishedHiddenCount: number;
  pendingUnmigratedCount: number;
  migratableFromInlineCount: number;
  missingKeysCompletelyCount: number;
  affectedTestIds: string[];
}

export function summarizeLegacyMigrationWarnings(
  tests: ReadonlyArray<Partial<Test>> | null | undefined
): LegacyMigrationWarningSummary {
  if (!Array.isArray(tests)) {
    return {
      totalUnmigratedCount: 0,
      publishedHiddenCount: 0,
      pendingUnmigratedCount: 0,
      migratableFromInlineCount: 0,
      missingKeysCompletelyCount: 0,
      affectedTestIds: []
    };
  }

  let totalUnmigratedCount = 0;
  let publishedHiddenCount = 0;
  let pendingUnmigratedCount = 0;
  let migratableFromInlineCount = 0;
  let missingKeysCompletelyCount = 0;
  const affectedTestIds: string[] = [];

  for (const t of tests) {
    if (!t || isDemoTestRecord(t) || t.status === 'Archived') continue;
    if (t.hasPrivateAnswerKeys === true) continue;

    totalUnmigratedCount++;
    if (t.id) affectedTestIds.push(t.id);
    if (t.status === 'Published') publishedHiddenCount++;
    if (t.status === 'Pending Approval') pendingUnmigratedCount++;

    const qs: Partial<Question>[] = Array.isArray(t.questions) ? t.questions : [];
    const hasInlineKeys =
      qs.length > 0 && qs.every((q: Partial<Question>) => normalizeOptionKey(q?.correctAnswer) !== null);
    if (hasInlineKeys) {
      migratableFromInlineCount++;
    } else {
      missingKeysCompletelyCount++;
    }
  }

  return {
    totalUnmigratedCount,
    publishedHiddenCount,
    pendingUnmigratedCount,
    migratableFromInlineCount,
    missingKeysCompletelyCount,
    affectedTestIds
  };
}

export interface OfficialLaunchReadinessSummary {
  overallStatus: 'checking' | 'server_unavailable' | 'no_published_tests' | 'ready';
  serverStatus: 'checking' | 'ready' | 'unavailable';
  catalogStatus: 'loading' | 'error' | 'no_published_tests' | 'ready';
  readyPublishedCount: number;
  totalPublishedDocsCount: number;
  pendingApprovalCount: number;
  draftCount: number;
  scheduledOutsideWindowCount: number;
  unmigratedLegacyCount: number;
  blockerReasons: Array<
    'catalog_error' | 'exam_server_unavailable' | 'no_published_tests' | 'unmigrated_legacy_keys'
  >;
  headline: string;
  detail: string;
}

/**
 * Clearly separates Official Exam Server availability (`adminSdkConfigured` / `/api/health`)
 * from catalog publication readiness (`0` candidate-eligible published tests vs Draft/Pending/Legacy),
 * so an offline server is never misreported as "unpublished tests" and vice versa.
 */
export function evaluateOfficialLaunchReadiness(params: {
  tests: ReadonlyArray<Partial<Test>> | null | undefined;
  officialExamServerStatus: 'checking' | 'ready' | 'unavailable';
  dataLoading?: boolean;
  dataError?: string | null;
  nowMs?: number;
}): OfficialLaunchReadinessSummary {
  const list = Array.isArray(params.tests) ? params.tests.filter(t => t && !isDemoTestRecord(t)) : [];
  const nowMs = params.nowMs ?? Date.now();
  const readyPublishedCount = filterEligibleCandidatePublishedTests(list, { allowDemo: false, nowMs }).length;
  const totalPublishedDocsCount = list.filter(t => t.status === 'Published').length;
  const pendingApprovalCount = list.filter(t => t.status === 'Pending Approval').length;
  const draftCount = list.filter(t => t.status === 'Draft').length;
  const scheduledOutsideWindowCount = list.filter(
    t => t.status === 'Published' && evaluateEducatorTestHealth(t, nowMs).code === 'outside_schedule_window'
  ).length;
  const legacySummary = summarizeLegacyMigrationWarnings(list);

  const catalogStatus: OfficialLaunchReadinessSummary['catalogStatus'] = params.dataError
    ? 'error'
    : params.dataLoading && list.length === 0
    ? 'loading'
    : readyPublishedCount > 0
    ? 'ready'
    : 'no_published_tests';

  const blockerReasons: OfficialLaunchReadinessSummary['blockerReasons'] = [];
  if (params.dataError) blockerReasons.push('catalog_error');
  if (params.officialExamServerStatus === 'unavailable') blockerReasons.push('exam_server_unavailable');
  if (catalogStatus === 'no_published_tests') blockerReasons.push('no_published_tests');
  if (legacySummary.totalUnmigratedCount > 0) blockerReasons.push('unmigrated_legacy_keys');

  if (params.officialExamServerStatus === 'checking') {
    return {
      overallStatus: 'checking',
      serverStatus: 'checking',
      catalogStatus,
      readyPublishedCount,
      totalPublishedDocsCount,
      pendingApprovalCount,
      draftCount,
      scheduledOutsideWindowCount,
      unmigratedLegacyCount: legacySummary.totalUnmigratedCount,
      blockerReasons,
      headline: 'Checking Official Exam Server',
      detail:
        readyPublishedCount > 0
          ? `${readyPublishedCount} published test(s) ready in catalog; verifying official grading server.`
          : 'Verifying official grading server status and published catalog.'
    };
  }

  if (params.officialExamServerStatus === 'unavailable') {
    return {
      overallStatus: 'server_unavailable',
      serverStatus: 'unavailable',
      catalogStatus,
      readyPublishedCount,
      totalPublishedDocsCount,
      pendingApprovalCount,
      draftCount,
      scheduledOutsideWindowCount,
      unmigratedLegacyCount: legacySummary.totalUnmigratedCount,
      blockerReasons,
      headline: 'Official Exam Server Unavailable',
      detail:
        readyPublishedCount > 0
          ? `Server Admin SDK is offline/unconfigured (${readyPublishedCount} published test(s) exist in catalog, Practice Hub stays usable).`
          : `Server Admin SDK is offline/unconfigured AND 0 candidate-ready published tests (${pendingApprovalCount} pending, ${draftCount} draft).`
    };
  }

  if (readyPublishedCount === 0) {
    const breakdownParts: string[] = [];
    if (pendingApprovalCount > 0) breakdownParts.push(`${pendingApprovalCount} pending approval`);
    if (draftCount > 0) breakdownParts.push(`${draftCount} draft`);
    if (scheduledOutsideWindowCount > 0) breakdownParts.push(`${scheduledOutsideWindowCount} outside schedule window`);
    if (legacySummary.publishedHiddenCount > 0) {
      breakdownParts.push(`${legacySummary.publishedHiddenCount} published awaiting key migration`);
    }
    const breakdownText =
      breakdownParts.length > 0 ? breakdownParts.join(', ') : 'no tests created yet';

    return {
      overallStatus: 'no_published_tests',
      serverStatus: 'ready',
      catalogStatus,
      readyPublishedCount,
      totalPublishedDocsCount,
      pendingApprovalCount,
      draftCount,
      scheduledOutsideWindowCount,
      unmigratedLegacyCount: legacySummary.totalUnmigratedCount,
      blockerReasons,
      headline: 'No Ready Published Tests',
      detail: `Official exam server is online, but 0 tests are candidate-eligible (${breakdownText}).`
    };
  }

  return {
    overallStatus: 'ready',
    serverStatus: 'ready',
    catalogStatus: 'ready',
    readyPublishedCount,
    totalPublishedDocsCount,
    pendingApprovalCount,
    draftCount,
    scheduledOutsideWindowCount,
    unmigratedLegacyCount: legacySummary.totalUnmigratedCount,
    blockerReasons,
    headline: 'Official Exams Ready',
    detail: `${readyPublishedCount} candidate-eligible published test(s) active with server grading online.`
  };
}
