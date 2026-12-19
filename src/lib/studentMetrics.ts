import type {
  StudentProfile,
  TestAttempt,
  UserAccount
} from '../types/quiz.ts';
import { isEmailPasswordAuthEnabled } from './authConfig.ts';

export interface StudentRosterItem {
  id: string;
  name: string;
  email: string;
  attempts: number;
  points: number;
  rank: number;
  status: 'Active' | 'Suspended';
}

export interface StudentProfileDoc {
  uid?: string;
  name?: string;
  email?: string;
  photoURL?: string;
  rankTitle?: string;
  totalTestsAttempted?: number;
  totalQuestionsSolved?: number;
  averageAccuracy?: number;
  lifetimePoints?: number;
  currentDailyPoints?: number;
  currentWeeklyPoints?: number;
  currentGlobalRank?: number;
  streakDays?: number;
}

export interface RankStandingEntry {
  globalRank: number;
  dailyPoints: number;
  weeklyPoints: number;
}

export interface OptionEAnalyticsSummary {
  totalAttempts: number;
  totalQuestionsEncountered: number;
  totalOptionEUsed: number;
  optionEAdoptionPercent: string;
  meanAccuracy: string;
  avgTimeTakenSeconds: number;
  attemptsUsingOptionE: number;
  avgAccuracyWithOptionE: number | null;
  avgAccuracyWithoutOptionE: number | null;
}

/**
 * Computes real per-student metrics (attempts, lifetime points, global rank)
 * for the Admin Student Roster by combining Firestore `users`, `studentProfiles`,
 * `testAttempts`, and computed leaderboard standings. Never uses fake/zeroed constants
 * when real submission data exists; keeps rank = 0 when genuinely unranked.
 */
export function aggregateStudentMetrics(params: {
  studentUsers: Array<Pick<UserAccount, 'uid' | 'name' | 'displayName' | 'email' | 'accountStatus'> & { status?: string }>;
  studentProfiles?: Record<string, StudentProfileDoc>;
  attempts?: TestAttempt[];
  rankByStudentId?: Record<string, RankStandingEntry>;
  leaderboardPointsByStudentId?: Record<string, { lifetimePoints: number; testsAttempted: number }>;
}): StudentRosterItem[] {
  const {
    studentUsers,
    studentProfiles = {},
    attempts = [],
    rankByStudentId = {},
    leaderboardPointsByStudentId = {}
  } = params;

  const attemptsAgg: Record<string, { count: number; points: number }> = {};
  for (const att of attempts) {
    if (!att.studentId) continue;
    if (!attemptsAgg[att.studentId]) {
      attemptsAgg[att.studentId] = { count: 0, points: 0 };
    }
    attemptsAgg[att.studentId].count += 1;
    attemptsAgg[att.studentId].points += Math.round((Number(att.obtainedMarks) || 0) * 10);
  }

  return studentUsers.map(u => {
    const profile = studentProfiles[u.uid];
    const lbStanding = rankByStudentId[u.uid];
    const lbTotals = leaderboardPointsByStudentId[u.uid];
    const rawAttempts = attemptsAgg[u.uid];

    const attemptsCount = Math.max(
      Number(profile?.totalTestsAttempted) || 0,
      Number(lbTotals?.testsAttempted) || 0,
      rawAttempts?.count || 0
    );

    const points = Math.max(
      Number(profile?.lifetimePoints) || 0,
      Number(lbTotals?.lifetimePoints) || 0,
      rawAttempts?.points || 0
    );

    const rank = lbStanding?.globalRank || Number(profile?.currentGlobalRank) || 0;

    return {
      id: u.uid,
      name: u.displayName || u.name || 'Candidate',
      email: u.email || '',
      attempts: attemptsCount,
      points,
      rank,
      status: u.accountStatus === 'Suspended' || u.status === 'Suspended' ? 'Suspended' : 'Active'
    };
  });
}

/**
 * Hydrates a candidate's StudentProfile cleanly from:
 * - Firebase Auth user identity
 * - Firestore `studentProfiles/{uid}` document (preserving rankTitle, streakDays, counters)
 * - Firestore `testAttempts` for that candidate (authoritative attempt list & accuracy)
 * - Leaderboard standing (`rankByStudentId[uid]`)
 */
export function hydrateStudentProfileFromSources(params: {
  user: {
    uid: string;
    displayName?: string | null;
    email?: string | null;
    photoURL?: string | null;
  };
  profileDoc?: StudentProfileDoc | null;
  userAttempts: TestAttempt[];
  standing?: RankStandingEntry | null;
}): StudentProfile {
  const { user, profileDoc, userAttempts, standing } = params;

  const attemptCount = userAttempts.length;
  const docAttempts = Number(profileDoc?.totalTestsAttempted) || 0;
  const totalTestsAttempted = Math.max(attemptCount, docAttempts);

  const solvedFromAttempts = userAttempts.reduce(
    (acc, a) => acc + (Number(a.correctCount) || 0) + (Number(a.wrongCount) || 0),
    0
  );
  const totalQuestionsSolved = Math.max(
    solvedFromAttempts,
    Number(profileDoc?.totalQuestionsSolved) || 0
  );

  const averageAccuracy =
    attemptCount > 0
      ? Math.round(
          (userAttempts.reduce((acc, a) => acc + (Number(a.accuracy) || 0), 0) / attemptCount) * 10
        ) / 10
      : Number(profileDoc?.averageAccuracy) || 0;

  const pointsFromAttempts = userAttempts.reduce(
    (acc, a) => acc + Math.round((Number(a.obtainedMarks) || 0) * 10),
    0
  );
  const lifetimePoints = Math.max(
    pointsFromAttempts,
    Number(profileDoc?.lifetimePoints) || 0
  );

  const recentTestActivity = userAttempts.slice(0, 5).map(att => ({
    testName: getStudentFacingTestTitle({ title: att.testTitle, subject: att.subject }),
    date: new Date(att.submittedAt).toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    }),
    score: att.obtainedMarks,
    maxScore: att.maxMarks,
    accuracy: att.accuracy
  }));

  const resolvedName =
    user.displayName || profileDoc?.name || 'Candidate Aspirant';

  return {
    uid: user.uid,
    name: resolvedName,
    email: user.email || profileDoc?.email || '',
    photoURL:
      user.photoURL ||
      profileDoc?.photoURL ||
      `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(resolvedName || user.uid)}`,
    rankTitle:
      profileDoc?.rankTitle ||
      (totalTestsAttempted > 0 ? 'Verified Aspirant' : 'Candidate Aspirant'),
    totalTestsAttempted,
    totalQuestionsSolved,
    averageAccuracy,
    lifetimePoints,
    currentDailyPoints: standing ? standing.dailyPoints : Number(profileDoc?.currentDailyPoints) || 0,
    currentWeeklyPoints: standing ? standing.weeklyPoints : Number(profileDoc?.currentWeeklyPoints) || 0,
    currentGlobalRank: standing ? standing.globalRank : Number(profileDoc?.currentGlobalRank) || 0,
    streakDays:
      typeof profileDoc?.streakDays === 'number' && profileDoc.streakDays >= 0
        ? Math.max(profileDoc.streakDays, totalTestsAttempted > 0 ? 1 : 0)
        : totalTestsAttempted > 0
        ? 1
        : 0,
    recentTestActivity
  };
}

/**
 * Computes strictly real, non-fabricated Option E and test performance telemetry.
 */
export function computeOptionEAnalytics(attempts: TestAttempt[]): OptionEAnalyticsSummary {
  const totalAttempts = attempts.length;
  const meanAccuracy =
    totalAttempts > 0
      ? (attempts.reduce((acc, a) => acc + (Number(a.accuracy) || 0), 0) / totalAttempts).toFixed(1)
      : '0.0';

  const totalQuestionsEncountered = attempts.reduce(
    (acc, a) => acc + (a.correctCount || 0) + (a.wrongCount || 0) + (a.unansweredCount || 0),
    0
  );
  const totalOptionEUsed = attempts.reduce((acc, a) => acc + (a.unansweredCount || 0), 0);
  const optionEAdoptionPercent =
    totalQuestionsEncountered > 0
      ? ((totalOptionEUsed / totalQuestionsEncountered) * 100).toFixed(1)
      : '0.0';

  const avgTimeTakenSeconds =
    totalAttempts > 0
      ? Math.round(attempts.reduce((acc, a) => acc + (a.timeTakenSeconds || 0), 0) / totalAttempts)
      : 0;

  const withOptionE = attempts.filter(a => (a.unansweredCount || 0) > 0);
  const withoutOptionE = attempts.filter(a => (a.unansweredCount || 0) === 0);

  const avgAccuracyWithOptionE =
    withOptionE.length > 0
      ? Math.round(
          (withOptionE.reduce((acc, a) => acc + (Number(a.accuracy) || 0), 0) / withOptionE.length) *
            10
        ) / 10
      : null;

  const avgAccuracyWithoutOptionE =
    withoutOptionE.length > 0
      ? Math.round(
          (withoutOptionE.reduce((acc, a) => acc + (Number(a.accuracy) || 0), 0) /
            withoutOptionE.length) *
            10
        ) / 10
      : null;

  return {
    totalAttempts,
    totalQuestionsEncountered,
    totalOptionEUsed,
    optionEAdoptionPercent,
    meanAccuracy,
    avgTimeTakenSeconds,
    attemptsUsingOptionE: withOptionE.length,
    avgAccuracyWithOptionE,
    avgAccuracyWithoutOptionE
  };
}

/**
 * Counts only Published tests that contain at least 1 question and are actually runnable.
 */
export function countReadyPublishedTests(
  tests: ReadonlyArray<{ status?: string; questions?: ReadonlyArray<unknown> | null }>
): number {
  return tests.filter(
    t => t.status === 'Published' && Array.isArray(t.questions) && t.questions.length > 0
  ).length;
}

/**
 * Counts runnable Published tests in a specific test category.
 */
export function countReadyPublishedTestsByCategory(
  tests: ReadonlyArray<{
    status?: string;
    category?: string;
    questions?: ReadonlyArray<unknown> | null;
  }>,
  category: string
): number {
  return tests.filter(
    t =>
      t.status === 'Published' &&
      t.category === category &&
      Array.isArray(t.questions) &&
      t.questions.length > 0
  ).length;
}

export interface SafeTestDisplayMeta {
  title: string;
  description: string;
  subject: string;
  topic: string;
  category: string;
  faculty: string;
  durationLabel: string;
  questionCount: number;
  hasQuestions: boolean;
  hasNegativePenalty: boolean;
  negativeMarksAmount: number;
}

const GENERIC_TEST_TITLE_PLACEHOLDERS = new Set([
  'untitled assessment',
  'untitled test',
  'new assessment',
  'new test',
  'test title',
  'untitled',
  'assessment details pending'
]);

const GENERIC_META_FIELD_PLACEHOLDERS = new Set([
  'unspecified',
  'general topic',
  'subject',
  'topic',
  'none',
  'n/a',
  'na',
  'tbd',
  'null',
  'undefined',
  'test',
  '—',
  '-'
]);

function cleanDisplayText(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function isRealMetaField(value: unknown): string {
  const cleaned = cleanDisplayText(value);
  if (cleaned.length < 2) return '';
  if (GENERIC_META_FIELD_PLACEHOLDERS.has(cleaned.toLowerCase())) return '';
  return cleaned;
}

/**
 * Resolves a student-facing assessment title without modifying stored Firestore records.
 * Treats blank strings, 1–2 char placeholder codes, and generic placeholder names
 * (Untitled Assessment/Test, New Assessment/Test, Test Title) as missing; shows
 * real subject/topic when present, else "Assessment details pending".
 */
export function getStudentFacingTestTitle(input: {
  title?: unknown;
  subject?: unknown;
  topic?: unknown;
}): string {
  const rawTitle = cleanDisplayText(input.title);
  if (rawTitle.length >= 3 && !GENERIC_TEST_TITLE_PLACEHOLDERS.has(rawTitle.toLowerCase())) {
    return rawTitle;
  }

  const realSubject = isRealMetaField(input.subject);
  const realTopic = isRealMetaField(input.topic);

  if (realSubject && realTopic) {
    if (realSubject.toLowerCase() === realTopic.toLowerCase()) {
      return realSubject;
    }
    return `${realSubject} — ${realTopic}`;
  }
  if (realSubject) return realSubject;
  if (realTopic) return realTopic;
  return 'Assessment details pending';
}

/** Returns false for obvious placeholder text in student-facing practice prompts. */
export function isStudentFacingQuestionTextUsable(value: unknown): boolean {
  const text = typeof value === 'string' ? value.trim().replace(/[.!?]+$/, '').trim() : '';
  if (text.length < 3) return false;
  if (/^([a-z])\1+$/i.test(text)) return false;
  if (text.toLowerCase() === 'ddfcdd') return false;
  return true;
}

/**
 * Normalizes public test card display fields safely without inventing subject content
 * or mutating stored Firestore documents when a test contains empty/malformed fields.
 */
export function getSafeTestDisplayMeta(test: {
  title?: unknown;
  description?: unknown;
  subject?: unknown;
  topic?: unknown;
  category?: unknown;
  teacherName?: unknown;
  createdBy?: unknown;
  durationMinutes?: unknown;
  negativeMarkingEnabled?: unknown;
  negativeMarks?: unknown;
  questions?: ReadonlyArray<unknown> | null;
}): SafeTestDisplayMeta {
  const cleanStr = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const title = getStudentFacingTestTitle({
    title: test.title,
    subject: test.subject,
    topic: test.topic
  });
  const rawDescription = cleanStr(test.description);
  const description = rawDescription.length > 2 && !/^(?:x|mm)$/i.test(rawDescription)
    ? rawDescription
    : '';
  const subject = cleanStr(test.subject) || 'Unspecified';
  const topic = cleanStr(test.topic) || 'Unspecified';
  const category = cleanStr(test.category) || 'Assessment';
  const faculty = cleanStr(test.teacherName) || cleanStr(test.createdBy) || 'Platform Faculty';
  const mins = Number(test.durationMinutes);
  const durationLabel = Number.isFinite(mins) && mins > 0 ? `${Math.round(mins)} Minutes` : '—';
  const questionCount = Array.isArray(test.questions) ? test.questions.length : 0;
  const hasQuestions = questionCount > 0;
  const negRaw = Number(test.negativeMarks);
  const hasNegativePenalty = Boolean(test.negativeMarkingEnabled) && Number.isFinite(negRaw) && negRaw > 0;

  return {
    title,
    description,
    subject,
    topic,
    category,
    faculty,
    durationLabel,
    questionCount,
    hasQuestions,
    hasNegativePenalty,
    negativeMarksAmount: hasNegativePenalty ? negRaw : 0
  };
}

/**
 * Places playable tests (with >= 1 question) ahead of 0-question pending placeholders
 * while preserving relative order within each group.
 */
export function sortPublishedTestsReadyFirst<T extends { questions?: ReadonlyArray<unknown> | null }>(
  tests: ReadonlyArray<T>
): T[] {
  return [...tests].sort((a, b) => {
    const aReady = Array.isArray(a.questions) && a.questions.length > 0 ? 1 : 0;
    const bReady = Array.isArray(b.questions) && b.questions.length > 0 ? 1 : 0;
    return bReady - aReady;
  });
}

export const PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE =
  'Assessments are temporarily unavailable. Please try again later or contact the site owner.';
export const PUBLIC_ASSESSMENTS_PERMISSION_MESSAGE =
  'आपको इन परीक्षाओं को देखने की अनुमति नहीं है या आपका सत्र समाप्त हो गया है। कृपया पुनः साइन इन करें। (You do not have permission to view these assessments or your session expired. Please sign in again.)';
export const PUBLIC_LEADERBOARD_UNAVAILABLE_MESSAGE =
  'Rankings are temporarily unavailable. Please try again later or contact the site owner.';
export const PUBLIC_PRACTICE_UNAVAILABLE_MESSAGE =
  'Practice questions are temporarily unavailable. Please try again later or contact the site owner.';
export const PUBLIC_RECORDS_UNAVAILABLE_MESSAGE =
  'Your records are temporarily unavailable. Please try again later or contact the site owner.';
export const PUBLIC_AUTH_UNAVAILABLE_MESSAGE =
  'साइन-इन सेवा अभी अस्थायी रूप से अनुपलब्ध है। कृपया कुछ समय बाद पुनः प्रयास करें। (Sign-in is temporarily unavailable. Please try again later or contact the site owner.)';
export const OFFICIAL_EXAM_SERVICE_UNAVAILABLE_MESSAGE =
  'आधिकारिक परीक्षा सेवा अभी अस्थायी रूप से अनुपलब्ध है। कृपया कुछ समय बाद पुनः प्रयास करें या अभ्यास केंद्र (Practice Hub) का उपयोग करें। (Official examination service is temporarily unavailable right now. Please retry shortly or use Practice Hub.)';

export type OfficialExamStartBlockReason =
  | 'ready'
  | 'attempted'
  | 'no_questions'
  | 'missing_keys'
  | 'server_checking'
  | 'server_unavailable';

export function resolveOfficialExamStartState(params: {
  isDemo: boolean;
  attempted: boolean;
  hasQuestions: boolean;
  serverStatus: 'checking' | 'ready' | 'unavailable';
  hasPrivateAnswerKeys?: boolean;
}): {
  canStart: boolean;
  reason: OfficialExamStartBlockReason;
  buttonLabel: string;
} {
  if (params.attempted) {
    return { canStart: false, reason: 'attempted', buttonLabel: 'Scorecard' };
  }
  if (!params.hasQuestions) {
    return { canStart: false, reason: 'no_questions', buttonLabel: 'Unavailable' };
  }
  if (!params.isDemo && params.hasPrivateAnswerKeys === false) {
    return { canStart: false, reason: 'missing_keys', buttonLabel: 'Awaiting Key Migration' };
  }
  if (params.isDemo) {
    return { canStart: true, reason: 'ready', buttonLabel: 'Start Demo' };
  }
  if (params.serverStatus === 'checking') {
    return { canStart: false, reason: 'server_checking', buttonLabel: 'Checking Service…' };
  }
  if (params.serverStatus === 'unavailable') {
    return { canStart: false, reason: 'server_unavailable', buttonLabel: 'Exam Service Offline' };
  }
  return { canStart: true, reason: 'ready', buttonLabel: 'Start Test' };
}

const TECHNICAL_ERROR_PATTERN =
  /firebase|firestore|admin\s*sdk|server-side|credential|service.?account|application.?default|google_application|cloud\s*run|metadata\s*server|econnrefused|api\s*key|\bapi\b|auth\/|permission-denied|unauthenticated|\benv\b|database|rpc|quota|authorized\s*domains|firebase\s*console|configuration|internal\s+server\s+error|डेटाबेस|अनुमति/i;

/**
 * Ensures student-facing UI never leaks credential, Firebase Admin, Firestore,
 * API, or server configuration details while keeping technical logs in developer consoles.
 */
export function sanitizeStudentFacingError(
  rawError: unknown,
  fallbackMessage: string = PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE
): string {
  if (typeof rawError !== 'string') return fallbackMessage;
  const cleaned = rawError.trim();
  if (!cleaned) return fallbackMessage;
  if (TECHNICAL_ERROR_PATTERN.test(cleaned)) {
    return fallbackMessage;
  }
  return cleaned;
}

export type AssessmentCatalogStatus = 'loading' | 'error' | 'empty' | 'filtered_empty' | 'ready';
export type LiveCatalogStatus = 'loading' | 'error' | 'empty' | 'ready';
export type CatalogErrorKind = 'permission_or_auth' | 'unavailable' | 'unknown' | null;

export interface CatalogBilingualGuidance {
  titleHi: string;
  titleEn: string;
  detailHi: string;
  detailEn: string;
}

export function getBilingualCatalogGuidance(params: {
  status: AssessmentCatalogStatus;
  liveStatus: LiveCatalogStatus;
  errorKind: 'permission_or_auth' | 'unavailable' | null;
}): CatalogBilingualGuidance | null {
  if (params.status === 'error' || params.liveStatus === 'error') {
    if (params.errorKind === 'permission_or_auth') {
      return {
        titleHi: 'अनुमति या पुनः साइन-इन आवश्यक है',
        titleEn: 'Permission or Sign-In Required',
        detailHi:
          'आपको इन परीक्षाओं को देखने की अनुमति नहीं है या आपका सत्र समाप्त हो गया है। कृपया पुनः साइन इन करें और दोबारा प्रयास करें।',
        detailEn:
          'You do not have permission to view these assessments, or your session has expired. Please sign in again and retry.'
      };
    }
    return {
      titleHi: 'परीक्षा सेवा अस्थायी रूप से अनुपलब्ध है',
      titleEn: 'Assessment Service Temporarily Unavailable',
      detailHi:
        'अभी परीक्षा डेटा लोड नहीं हो पा रहा है। कृपया इंटरनेट कनेक्शन जांचें या कुछ समय बाद पुनः प्रयास करें।',
      detailEn:
        'Unable to reach the assessment service right now. Please check your connection and try again.'
    };
  }

  if (params.status === 'empty' || params.liveStatus === 'empty') {
    return {
      titleHi: 'अभी कोई सक्रिय परीक्षा उपलब्ध नहीं है',
      titleEn: 'No Active Published Assessments Yet',
      detailHi:
        'अभी उम्मीदवारों के लिए कोई वैध प्रकाशित परीक्षा उपलब्ध नहीं है। शिक्षक या एडमिन द्वारा नई परीक्षा प्रकाशित करने पर यहाँ दिखाई देगी।',
      detailEn:
        'There are currently no valid published assessments available for candidates. New verified exams will appear here once published.'
    };
  }

  if (params.status === 'filtered_empty') {
    return {
      titleHi: 'फ़िल्टर से मेल खाती कोई परीक्षा नहीं मिली',
      titleEn: 'No Assessments Match Your Current Filters',
      detailHi:
        'सभी उपलब्ध सक्रिय परीक्षाएँ देखने के लिए खोज या श्रेणी फ़िल्टर रीसेट करें।',
      detailEn:
        'Reset your search or category filters to view all currently eligible assessments.'
    };
  }

  return null;
}

export function resolveAssessmentCatalogState(params: {
  dataLoading: boolean;
  dataError: string | null;
  dataErrorType?: CatalogErrorKind;
  rawLiveTestsCount: number;
  readyLiveTestsCount: number;
  displayedTestsCount: number;
  hasActiveFilters: boolean;
  isDemoMode?: boolean;
  demoTestsCount?: number;
  isFromCache?: boolean;
}): {
  status: AssessmentCatalogStatus;
  liveStatus: LiveCatalogStatus;
  errorKind: 'permission_or_auth' | 'unavailable' | null;
  liveErrorMessage: string | null;
  bilingualGuidance: CatalogBilingualGuidance | null;
  summaryCountLabel: string;
} {
  const {
    dataLoading,
    dataError,
    dataErrorType = null,
    rawLiveTestsCount,
    readyLiveTestsCount,
    displayedTestsCount,
    hasActiveFilters,
    isDemoMode = false,
    demoTestsCount = 0,
    isFromCache = false
  } = params;

  const liveStatus: LiveCatalogStatus =
    dataLoading && rawLiveTestsCount === 0
      ? 'loading'
      : !dataLoading && Boolean(dataError) && rawLiveTestsCount === 0
      ? 'error'
      : readyLiveTestsCount === 0
      ? 'empty'
      : 'ready';

  const errorKind: 'permission_or_auth' | 'unavailable' | null =
    liveStatus === 'error'
      ? dataErrorType === 'permission_or_auth'
        ? 'permission_or_auth'
        : 'unavailable'
      : null;

  const readySourceSuffix = isFromCache ? 'Cached' : 'Live';
  const summaryCountLabel = isDemoMode
    ? liveStatus === 'loading'
      ? `${demoTestsCount} Demo • Checking Live…`
      : liveStatus === 'error'
      ? `${demoTestsCount} Demo • Live Unavailable`
      : `${demoTestsCount} Demo + ${readyLiveTestsCount} ${readySourceSuffix}`
    : liveStatus === 'loading'
    ? '…'
    : liveStatus === 'error'
    ? errorKind === 'permission_or_auth'
      ? 'Access Restricted'
      : 'Unavailable'
    : isFromCache
    ? `${readyLiveTestsCount} Cached`
    : `${readyLiveTestsCount} Ready`;

  let status: AssessmentCatalogStatus;
  if (displayedTestsCount > 0) {
    status = 'ready';
  } else if (liveStatus === 'loading') {
    status = 'loading';
  } else if (liveStatus === 'error') {
    status = 'error';
  } else if (hasActiveFilters) {
    status = 'filtered_empty';
  } else {
    status = 'empty';
  }

  const bilingualGuidance = getBilingualCatalogGuidance({
    status,
    liveStatus,
    errorKind
  });

  return {
    status,
    liveStatus,
    errorKind,
    liveErrorMessage:
      liveStatus === 'error'
        ? errorKind === 'permission_or_auth'
          ? PUBLIC_ASSESSMENTS_PERMISSION_MESSAGE
          : sanitizeStudentFacingError(dataError, PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE)
        : null,
    bilingualGuidance,
    summaryCountLabel
  };
}

/**
 * Formats auth errors into safe, nontechnical student-facing bilingual guidance
 * without exposing Firebase project, console, API key, or disabled-provider options.
 */
export function formatFriendlyAuthError(
  err: unknown,
  options?: { emailPasswordEnabled?: boolean }
): string {
  const obj = typeof err === 'object' && err !== null ? (err as { code?: unknown; message?: unknown }) : {};
  const code = typeof obj.code === 'string' ? obj.code : '';
  const message = typeof obj.message === 'string' ? obj.message : '';
  const emailPasswordEnabled = options?.emailPasswordEnabled ?? isEmailPasswordAuthEnabled();

  if (code === 'auth/unauthorized-domain' || message.includes('auth/unauthorized-domain')) {
    return emailPasswordEnabled
      ? 'इस वेबसाइट पते पर Google साइन-इन अभी उपलब्ध नहीं है। कृपया Email व पासवर्ड से साइन इन करें या साइट स्वामी से संपर्क करें। (Google Sign-In is currently unavailable on this site. Please sign in with Email & Password, or contact the site owner.)'
      : 'इस वेबसाइट पते पर Google साइन-इन अभी अनुमति प्राप्त नहीं है। कृपया आधिकारिक साइट लिंक से खोलें या साइट स्वामी से संपर्क करें। (Google Sign-In is not currently enabled on this site address. Please open the official site URL or contact the site owner.)';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'साइन-इन पूरा होने से पहले Google पॉप-अप बंद हो गया। जारी रखने के लिए पुनः प्रयास करें। (Google sign-in popup was closed before completion. Please try again.)';
  }
  if (code === 'auth/popup-blocked') {
    return emailPasswordEnabled
      ? 'आपके ब्राउज़र ने साइन-इन पॉप-अप ब्लॉक कर दिया है। कृपया पॉप-अप अनुमति चालू करें या Email व पासवर्ड से साइन इन करें। (Sign-in popup was blocked by your browser. Please allow popups for this site or sign in with Email & Password.)'
      : 'आपके ब्राउज़र ने Google साइन-इन पॉप-अप ब्लॉक कर दिया है। कृपया ब्राउज़र में पॉप-अप अनुमति (Allow Pop-ups) चालू करें और पुनः प्रयास करें। (Sign-in popup was blocked by your browser. Please allow popups for this site and retry Google Sign-In.)';
  }
  if (code === 'auth/operation-not-allowed') {
    return emailPasswordEnabled
      ? 'यह साइन-इन विकल्प अभी सक्रिय नहीं है। कृपया Google या किसी अन्य सक्रिय विकल्प से साइन इन करें। (This sign-in method is currently disabled. Please use an active sign-in option.)'
      : 'यह साइन-इन विकल्प अभी सक्रिय नहीं है। कृपया जारी रखने के लिए केवल Google साइन-इन का उपयोग करें। (This sign-in method is disabled. Please continue with Google Sign-In.)';
  }
  if (code === 'auth/email-already-in-use') {
    return 'इस ईमेल पते से खाता पहले से मौजूद है। कृपया साइन इन करें। (An account with this email address already exists. Please sign in instead.)';
  }
  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found'
  ) {
    return 'ईमेल पता या पासवर्ड गलत है। कृपया विवरण जांचकर पुनः प्रयास करें। (Invalid email address or password. Please check your details and try again.)';
  }
  if (code === 'auth/weak-password') {
    return 'पासवर्ड बहुत कमजोर है। कृपया कम से कम 6 अक्षरों का पासवर्ड दर्ज करें। (Password is too weak. Please enter at least 6 characters.)';
  }
  if (code === 'auth/invalid-email') {
    return 'कृपया एक मान्य ईमेल पता दर्ज करें। (Please enter a valid email address.)';
  }
  if (code === 'auth/too-many-requests') {
    return emailPasswordEnabled
      ? 'बहुत अधिक असफल प्रयास हुए हैं। कृपया कुछ मिनट प्रतीक्षा करें या पासवर्ड रीसेट का उपयोग करें। (Too many failed sign-in attempts. Please wait a few minutes or use password reset.)'
      : 'बहुत अधिक साइन-इन प्रयास हुए हैं। कृपया कुछ मिनट प्रतीक्षा करें और फिर से Google साइन-इन का प्रयास करें। (Too many failed sign-in attempts. Please wait a few minutes and try Google Sign-In again.)';
  }
  if (code === 'auth/user-disabled') {
    return 'यह खाता निष्क्रिय कर दिया गया है। सहायता के लिए साइट स्वामी से संपर्क करें। (This account has been disabled. Please contact the site owner.)';
  }
  if (code === 'auth/network-request-failed') {
    return 'नेटवर्क त्रुटि हुई। कृपया अपना इंटरनेट कनेक्शन जांचें और पुनः प्रयास करें। (Network error occurred. Please check your internet connection and try again.)';
  }
  return PUBLIC_AUTH_UNAVAILABLE_MESSAGE;
}


