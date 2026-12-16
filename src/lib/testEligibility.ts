import type { PlatformSettings, Test } from '../types/quiz.ts';
import { isDemoTestRecord } from './demoMode.ts';
import { calculateTestTotalMarks, parsePositiveMarks, roundMarks } from './questionMarks.ts';
import { MAX_INLINE_PUBLIC_QUESTIONS, MAX_TOTAL_TEST_QUESTIONS } from './testAnswerKeys.ts';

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
