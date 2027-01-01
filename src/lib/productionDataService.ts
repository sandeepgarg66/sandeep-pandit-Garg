import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromCache,
  getDocsFromServer,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  getCountFromServer,
  type QueryDocumentSnapshot
} from 'firebase/firestore';
import { db, firebaseProjectScope } from './firebase';
import {
  LEADERBOARD_PUBLIC_FETCH_LIMIT,
  LEADERBOARD_PERIOD_PAGE_SIZE,
  LEADERBOARD_PERIOD_MAX_PAGES,
  buildRankedPeriodLeaderboard,
  collectEligiblePeriodEntries,
  computeLeaderboardPeriodCutoffs,
  createCachedLeaderboardLoader,
  deriveLeaderboardBadge,
  getLeaderboardOrderField,
  getLeaderboardPeriodResetKey,
  getLeaderboardTimestampField,
  isLeaderboardEntryGlobalEligible,
  normalizeLeaderboardDocForPeriod,
  type LeaderboardFetchStrategy,
  type LeaderboardPeriod
} from './leaderboardFetch';
import {
  fetchQueryWithCacheFallbackWithMeta,
  isFirestorePermissionOrAuthError
} from './firestoreResilience';
import {
  Test,
  Question,
  TestAttempt,
  TeacherProfile,
  AdminAuditLog,
  NotificationAnnouncement,
  LeaderboardEntry,
  LeaderboardEntryDoc,
  BookmarkedQuestion,
  UserAccount,
  SubjectItem,
  PYQSet,
  PlatformSettings,
  TestAnswerKeyDoc
} from '../types/quiz';
import { AdminStudentItem } from '../context/QuizContext';
import {
  DEFAULT_QUESTION_MARKS,
  resolveQuestionMarks,
  calculateTestTotalMarks,
  summarizeTestMarkingScheme
} from './questionMarks';
import {
  aggregateStudentMetrics,
  type RankStandingEntry,
  type StudentProfileDoc
} from './studentMetrics';
import {
  assembleQuestionsFromChunks,
  sanitizeQuestionsForCandidatePure
} from './testAnswerKeys';
import { filterEligibleCandidatePublishedTests } from './testEligibility';

export function normalizeQuestionRecord(q: Question): Question {
  return {
    ...q,
    marks: resolveQuestionMarks(q.marks, DEFAULT_QUESTION_MARKS)
  };
}

export function normalizeTestRecord(
  t: Test,
  options?: { preserveStoredTotals?: boolean }
): Test {
  const normalizedQuestions = Array.isArray(t.questions)
    ? t.questions.map(q => normalizeQuestionRecord(q))
    : [];
  const preserveStoredTotals = options?.preserveStoredTotals === true;
  const hasStoredTotalQuestions =
    typeof t.totalQuestions === 'number' && Number.isFinite(t.totalQuestions);
  const totalQuestions =
    preserveStoredTotals && hasStoredTotalQuestions
      ? t.totalQuestions
      : normalizedQuestions.length > 0
      ? normalizedQuestions.length
      : Number(t.totalQuestions) || 0;
  const hasStoredMaxMarks = typeof t.maxMarks === 'number' && Number.isFinite(t.maxMarks);
  const maxMarks =
    preserveStoredTotals && hasStoredMaxMarks
      ? t.maxMarks
      : normalizedQuestions.length > 0
      ? calculateTestTotalMarks(normalizedQuestions)
      : Number(t.maxMarks) > 0
      ? Number(t.maxMarks)
      : totalQuestions * resolveQuestionMarks(t.marksPerCorrect, DEFAULT_QUESTION_MARKS);
  const scheme = summarizeTestMarkingScheme(
    normalizedQuestions,
    resolveQuestionMarks(t.marksPerCorrect, DEFAULT_QUESTION_MARKS)
  );

  return {
    ...t,
    questions: normalizedQuestions,
    totalQuestions,
    maxMarks,
    marksPerCorrect:
      normalizedQuestions.length > 0
        ? scheme.minMark
        : resolveQuestionMarks(t.marksPerCorrect, DEFAULT_QUESTION_MARKS)
  };
}

export async function fetchTestCandidateChunks(
  testId: string,
  options?: { allowCacheFallback?: boolean }
): Promise<Question[]> {
  if (!testId) return [];
  const q = query(
    collection(db, 'tests', testId, 'candidateChunks'),
    orderBy('chunkIndex', 'asc'),
    limit(10)
  );
  const snap = options?.allowCacheFallback
    ? (
        await fetchQueryWithCacheFallbackWithMeta(
          () => getDocsFromServer(q),
          () => getDocsFromCache(q)
        )
      ).snapshot
    : await getDocsFromServer(q);
  const chunks = snap.docs.map(d => d.data() as { chunkIndex?: number; questions?: Question[] });
  return assembleQuestionsFromChunks<Question>([], chunks).map(normalizeQuestionRecord);
}

async function hydrateChunkedTests(
  rawTests: Test[],
  options?: { allowCacheFallback?: boolean; sanitizePublic?: boolean; preserveStoredTotals?: boolean }
): Promise<Test[]> {
  return Promise.all(
    rawTests.map(async t => {
      const existingQuestions = Array.isArray(t.questions) ? t.questions : [];
      const needsChunks =
        t.questionStorage === 'chunks' ||
        (existingQuestions.length === 0 && Number(t.totalQuestions) > 0 && t.hasPrivateAnswerKeys === true);
      let effectiveQuestions = existingQuestions;
      if (needsChunks) {
        try {
          effectiveQuestions = await fetchTestCandidateChunks(t.id, {
            allowCacheFallback: Boolean(options?.allowCacheFallback)
          });
        } catch (err) {
          if (isFirestorePermissionOrAuthError(err)) {
            throw err;
          }
          effectiveQuestions = existingQuestions;
        }
      }
      const safeQuestions = options?.sanitizePublic
        ? (sanitizeQuestionsForCandidatePure(effectiveQuestions) as unknown as Question[])
        : effectiveQuestions;
      return normalizeTestRecord(
        {
          ...t,
          questions: safeQuestions
        },
        { preserveStoredTotals: options?.preserveStoredTotals }
      );
    })
  );
}

/**
 * PRODUCTION FIRESTORE DATA SERVICE
 * Single source of truth for all production collections:
 * - tests
 * - tests/{testId}/candidateChunks
 * - testAnswerKeys
 * - questions
 * - testAttempts
 * - users
 * - studentProfiles
 * - teacherProfiles
 * - leaderboardEntries
 * - notifications
 * - subjects
 * - pyqs
 * - platformSettings
 * - auditLogs
 * - bookmarks
 */

export async function fetchPublishedTestsWithMeta(): Promise<{ tests: Test[]; fromCache: boolean }> {
  const q = query(
    collection(db, 'tests'),
    where('status', '==', 'Published'),
    where('hasPrivateAnswerKeys', '==', true)
  );
  const { snapshot: snap, fromCache } = await fetchQueryWithCacheFallbackWithMeta(
    () => getDocsFromServer(q),
    () => getDocsFromCache(q)
  );
  const rawRecords: Test[] = [];
  snap.forEach(d => {
    rawRecords.push({ id: d.id, ...d.data() } as Test);
  });

  // Hydrate chunked questions cleanly BEFORE strict eligibility validation so stored
  // count/marks mismatches and 0-question records are caught accurately instead of masked.
  const assembledRaw = await Promise.all(
    rawRecords.map(async raw => {
      const inlineQuestions = Array.isArray(raw.questions) ? raw.questions : [];
      const needsChunks =
        raw.questionStorage === 'chunks' ||
        (inlineQuestions.length === 0 && Number(raw.totalQuestions) > 0 && raw.hasPrivateAnswerKeys === true);
      if (!needsChunks) {
        return raw;
      }
      try {
        const chunkQuestions = await fetchTestCandidateChunks(raw.id, { allowCacheFallback: fromCache });
        return { ...raw, questions: chunkQuestions };
      } catch (err) {
        if (isFirestorePermissionOrAuthError(err)) {
          throw err;
        }
        return { ...raw, questions: [] };
      }
    })
  );

  const eligibleRaw = filterEligibleCandidatePublishedTests(assembledRaw);
  const sanitizedEligible = eligibleRaw.map(t =>
    normalizeTestRecord({
      ...t,
      questions: sanitizeQuestionsForCandidatePure(t.questions || []) as unknown as Question[]
    })
  );
  return { tests: sanitizedEligible, fromCache };
}

export async function fetchPublishedTests(): Promise<Test[]> {
  const { tests } = await fetchPublishedTestsWithMeta();
  return tests;
}

export async function fetchTeacherTests(uid: string): Promise<Test[]> {
  if (!uid) return [];
  const q = query(collection(db, 'tests'), where('createdBy', '==', uid));
  const snap = await getDocs(q);
  const tests: Test[] = [];
  snap.forEach(d => {
    tests.push(
      normalizeTestRecord({ id: d.id, ...d.data() } as Test, { preserveStoredTotals: true })
    );
  });
  return hydrateChunkedTests(tests, { preserveStoredTotals: true });
}

export async function fetchRealTests(): Promise<Test[]> {
  const q = query(collection(db, 'tests'));
  const snap = await getDocs(q);
  const tests: Test[] = [];
  snap.forEach(d => {
    tests.push(
      normalizeTestRecord({ id: d.id, ...d.data() } as Test, { preserveStoredTotals: true })
    );
  });
  return hydrateChunkedTests(tests, { preserveStoredTotals: true });
}

export async function fetchTeacherTestAnswerKeys(uid: string): Promise<TestAnswerKeyDoc[]> {
  if (!uid) return [];
  const q = query(collection(db, 'testAnswerKeys'), where('createdBy', '==', uid));
  const snap = await getDocs(q);
  const keyDocs: TestAnswerKeyDoc[] = [];
  snap.forEach(d => {
    keyDocs.push({ testId: d.id, ...d.data() } as TestAnswerKeyDoc);
  });
  return keyDocs;
}

export async function fetchTeacherTestAnswerKeyById(testId: string): Promise<TestAnswerKeyDoc | null> {
  if (!testId) return null;
  const snap = await getDocFromServer(doc(db, 'testAnswerKeys', testId));
  if (!snap.exists()) return null;
  return { testId: snap.id, ...snap.data() } as TestAnswerKeyDoc;
}

export async function fetchAllTestAnswerKeys(): Promise<TestAnswerKeyDoc[]> {
  const snap = await getDocs(collection(db, 'testAnswerKeys'));
  const keyDocs: TestAnswerKeyDoc[] = [];
  snap.forEach(d => {
    keyDocs.push({ testId: d.id, ...d.data() } as TestAnswerKeyDoc);
  });
  return keyDocs;
}

export async function fetchTeacherQuestions(uid: string): Promise<Question[]> {
  if (!uid) return [];
  const q = query(collection(db, 'questions'), where('createdBy', '==', uid));
  const snap = await getDocs(q);
  const questions: Question[] = [];
  snap.forEach(d => {
    questions.push(normalizeQuestionRecord({ id: d.id, ...d.data() } as Question));
  });
  return questions;
}

export async function fetchRealQuestions(): Promise<Question[]> {
  const q = query(collection(db, 'questions'));
  const snap = await getDocs(q);
  const questions: Question[] = [];
  snap.forEach(d => {
    questions.push(normalizeQuestionRecord({ id: d.id, ...d.data() } as Question));
  });
  return questions;
}

export async function fetchRealTeachers(): Promise<TeacherProfile[]> {
  const q = query(collection(db, 'teacherProfiles'));
  const snap = await getDocs(q);
  const teachers: TeacherProfile[] = [];
  snap.forEach(d => {
    teachers.push({ id: d.id, ...d.data() } as TeacherProfile);
  });
  return teachers;
}

export async function fetchStudentProfileDoc(uid: string): Promise<StudentProfileDoc | null> {
  if (!uid) return null;
  const snap = await getDoc(doc(db, 'studentProfiles', uid));
  if (!snap.exists()) return null;
  return snap.data() as StudentProfileDoc;
}

export async function fetchRealStudents(options?: {
  attempts?: TestAttempt[];
  rankByStudentId?: Record<string, RankStandingEntry>;
  leaderboardDocs?: LeaderboardEntryDoc[];
}): Promise<AdminStudentItem[]> {
  const usersQuery = query(collection(db, 'users'), where('role', '==', 'student'));
  const [usersSnap, profilesSnap] = await Promise.all([
    getDocs(usersQuery),
    getDocs(collection(db, 'studentProfiles')).catch(() => null)
  ]);

  const studentUsers: Array<
    Pick<UserAccount, 'uid' | 'name' | 'displayName' | 'email' | 'accountStatus'> & { status?: string }
  > = [];

  usersSnap.forEach(d => {
    const u = d.data();
    studentUsers.push({
      uid: d.id,
      name: u.displayName || u.name || 'Candidate',
      displayName: u.displayName || u.name || 'Candidate',
      email: u.email || '',
      accountStatus: u.accountStatus === 'Suspended' ? 'Suspended' : 'Active',
      status: typeof u.status === 'string' ? u.status : undefined
    });
  });

  const studentProfiles: Record<string, StudentProfileDoc> = {};
  if (profilesSnap) {
    profilesSnap.forEach(d => {
      studentProfiles[d.id] = d.data() as StudentProfileDoc;
    });
  }

  const leaderboardPointsByStudentId: Record<string, { lifetimePoints: number; testsAttempted: number }> = {};
  (options?.leaderboardDocs || []).forEach(lb => {
    const sid = lb.studentId || lb.id;
    if (!sid) return;
    leaderboardPointsByStudentId[sid] = {
      lifetimePoints: Number(lb.lifetimePoints) || 0,
      testsAttempted: Number(lb.testsAttempted) || 0
    };
  });

  return aggregateStudentMetrics({
    studentUsers,
    studentProfiles,
    attempts: options?.attempts || [],
    rankByStudentId: options?.rankByStudentId || {},
    leaderboardPointsByStudentId
  });
}

export async function fetchAllTestAttempts(): Promise<TestAttempt[]> {
  const q = query(collection(db, 'testAttempts'), orderBy('submittedAt', 'desc'), limit(100));
  const snap = await getDocs(q);
  const attempts: TestAttempt[] = [];
  snap.forEach(d => {
    attempts.push({ id: d.id, ...d.data() } as TestAttempt);
  });
  return attempts;
}

export async function fetchRealNotifications(): Promise<NotificationAnnouncement[]> {
  const q = query(collection(db, 'notifications'));
  const snap = await getDocs(q);
  const notifications: NotificationAnnouncement[] = [];
  snap.forEach(d => {
    notifications.push({ id: d.id, ...d.data() } as NotificationAnnouncement);
  });
  return notifications;
}

export async function fetchRealSubjects(): Promise<SubjectItem[]> {
  const q = query(collection(db, 'subjects'));
  const snap = await getDocs(q);
  const subjects: SubjectItem[] = [];
  snap.forEach(d => {
    subjects.push({ id: d.id, ...d.data() } as SubjectItem);
  });
  return subjects;
}

export async function fetchRealPYQs(): Promise<PYQSet[]> {
  const q = query(collection(db, 'pyqs'));
  const snap = await getDocs(q);
  const pyqs: PYQSet[] = [];
  snap.forEach(d => {
    pyqs.push({ id: d.id, ...d.data() } as PYQSet);
  });
  return pyqs;
}

export async function fetchRealPlatformSettings(): Promise<PlatformSettings | null> {
  const snap = await getDoc(doc(db, 'platformSettings', 'global'));
  if (!snap.exists()) return null;
  return snap.data() as PlatformSettings;
}

export interface LeaderboardPeriodResult {
  entries: LeaderboardEntry[];
  rawDocs: LeaderboardEntryDoc[];
  rankByStudentId: Record<string, number>;
  pagesFetched: number;
  exhausted: boolean;
  complete: boolean;
  strategy: LeaderboardFetchStrategy;
}

const periodLeaderboardLoader = createCachedLeaderboardLoader<LeaderboardPeriodResult>();
const personalGlobalRankLoader = createCachedLeaderboardLoader<number | null>();

function getLeaderboardProjectScope(): string {
  return `${firebaseProjectScope.projectId}|${firebaseProjectScope.databaseId}`;
}

export function clearPublicLeaderboardCache(): void {
  periodLeaderboardLoader.clear();
  personalGlobalRankLoader.clear();
}

export function invalidatePublicLeaderboardCache(period?: LeaderboardPeriod): void {
  const projectScope = getLeaderboardProjectScope();
  if (period) {
    periodLeaderboardLoader.invalidate(`${projectScope}|${period}|`);
    if (period === 'global') {
      personalGlobalRankLoader.invalidate(`${projectScope}|`);
    }
    return;
  }
  periodLeaderboardLoader.invalidate(`${projectScope}|`);
  personalGlobalRankLoader.invalidate(`${projectScope}|`);
}

/**
 * Fetches an independent Top-N leaderboard for a single period (`daily`, `weekly`, or `global`)
 * using single-field Firestore queries only (zero composite indexes):
 * - `global`: single-field `lifetimePoints desc`, stops at `targetCount` without chasing ties.
 * - `daily`/`weekly`: fast recent-timestamp probe (`timestamp >= cutoffIso`), bounded points
 *   pagination for busy periods, and exact recent-timestamp fallback when stale rows dominate.
 */
export async function fetchLeaderboardPeriodEntries(
  period: LeaderboardPeriod,
  options?: {
    settings?: Pick<PlatformSettings, 'dailyResetAt' | 'weeklyResetAt' | 'monthlyResetAt'>;
    limitCount?: number;
    pageSize?: number;
    maxPages?: number;
    forceRefresh?: boolean;
    nowMs?: number;
  }
): Promise<LeaderboardPeriodResult> {
  const projectScope = getLeaderboardProjectScope();
  const resetKey = getLeaderboardPeriodResetKey(period, options?.settings, options?.nowMs);
  const scopeKey = `${projectScope}|${period}|${resetKey}`;
  const orderField = getLeaderboardOrderField(period);
  const timestampField = period === 'global' ? null : getLeaderboardTimestampField(period);

  return periodLeaderboardLoader.load({
    scopeKey,
    limitCount: options?.limitCount ?? LEADERBOARD_PUBLIC_FETCH_LIMIT,
    forceRefresh: options?.forceRefresh,
    fetcher: async safeLimit => {
      return collectEligiblePeriodEntries<QueryDocumentSnapshot, QueryDocumentSnapshot>({
        period,
        targetCount: safeLimit,
        pageSize: options?.pageSize ?? LEADERBOARD_PERIOD_PAGE_SIZE,
        maxPages: options?.maxPages ?? LEADERBOARD_PERIOD_MAX_PAGES,
        settings: options?.settings,
        nowMs: options?.nowMs,
        fetchPage: async ({ pageSize, cursor }) => {
          const q = cursor
            ? query(
                collection(db, 'leaderboardEntries'),
                orderBy(orderField, 'desc'),
                startAfter(cursor),
                limit(pageSize)
              )
            : query(
                collection(db, 'leaderboardEntries'),
                orderBy(orderField, 'desc'),
                limit(pageSize)
              );
          const snap = await getDocs(q);
          const docs: LeaderboardEntryDoc[] = snap.docs.map(
            d => ({ id: d.id, ...d.data() } as LeaderboardEntryDoc)
          );
          return {
            docs,
            nextCursor: snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null,
            hasMore: snap.docs.length >= pageSize
          };
        },
        fetchRecentPage: timestampField
          ? async ({ cutoffIso, pageSize, cursor }) => {
              const q = cursor
                ? query(
                    collection(db, 'leaderboardEntries'),
                    where(timestampField, '>=', cutoffIso),
                    orderBy(timestampField, 'desc'),
                    startAfter(cursor),
                    limit(pageSize)
                  )
                : query(
                    collection(db, 'leaderboardEntries'),
                    where(timestampField, '>=', cutoffIso),
                    orderBy(timestampField, 'desc'),
                    limit(pageSize)
                  );
              const snap = await getDocs(q);
              const docs: LeaderboardEntryDoc[] = snap.docs.map(
                d => ({ id: d.id, ...d.data() } as LeaderboardEntryDoc)
              );
              return {
                docs,
                nextCursor: snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null,
                hasMore: snap.docs.length >= pageSize
              };
            }
          : undefined
      });
    }
  });
}

/**
 * Fetches Global Lifetime leaderboard raw docs (delegating to the cached global period loader).
 */
export async function fetchLeaderboardEntries(options?: {
  limitCount?: number;
  forceRefresh?: boolean;
}): Promise<LeaderboardEntryDoc[]> {
  const res = await fetchLeaderboardPeriodEntries('global', {
    limitCount: options?.limitCount ?? LEADERBOARD_PUBLIC_FETCH_LIMIT,
    forceRefresh: options?.forceRefresh
  });
  return res.rawDocs;
}

/**
 * Computes exact personal global rank (`1 + count(lifetimePoints > ownLifetimePoints)`)
 * using Firestore `getCountFromServer` (single-field range query, zero composite indexes).
 * Matches public global eligibility (`testsAttempted > 0 || lifetimePoints > 0`), so official
 * attempts scoring 0 marks still receive their exact competition rank instead of "Unranked".
 */
export async function fetchPersonalGlobalRankForUser(
  uid: string,
  options?: { forceRefresh?: boolean }
): Promise<number | null> {
  if (!uid) return null;
  const projectScope = getLeaderboardProjectScope();
  const scopeKey = `${projectScope}|rank|${uid}`;

  return personalGlobalRankLoader.load({
    scopeKey,
    limitCount: 1,
    forceRefresh: options?.forceRefresh,
    fetcher: async () => {
      const ownSnap = await getDoc(doc(db, 'leaderboardEntries', uid));
      if (!ownSnap.exists()) return null;
      const ownData = ownSnap.data() || {};
      const ownLifetimePoints = Number(ownData.lifetimePoints) || 0;
      const ownTestsAttempted = Number(ownData.testsAttempted) || 0;
      if (!isLeaderboardEntryGlobalEligible({
        testsAttempted: ownTestsAttempted,
        lifetimePoints: ownLifetimePoints
      })) {
        return null;
      }

      const higherQuery = query(
        collection(db, 'leaderboardEntries'),
        where('lifetimePoints', '>', ownLifetimePoints)
      );
      const countSnap = await getCountFromServer(higherQuery);
      return 1 + countSnap.data().count;
    }
  });
}

export async function fetchRealAuditLogs(): Promise<AdminAuditLog[]> {
  const q = query(collection(db, 'auditLogs'), orderBy('timestamp', 'desc'), limit(50));
  const snap = await getDocs(q);
  const logs: AdminAuditLog[] = [];
  snap.forEach(d => {
    logs.push({ id: d.id, ...d.data() } as AdminAuditLog);
  });
  return logs;
}

export async function fetchRealBookmarks(uid: string): Promise<BookmarkedQuestion[]> {
  if (!uid) return [];
  const q = query(collection(db, 'bookmarks'), where('userId', '==', uid));
  const snap = await getDocs(q);
  const bookmarks: BookmarkedQuestion[] = [];
  snap.forEach(d => {
    const data = d.data();
    bookmarks.push({
      userId: typeof data.userId === 'string' && data.userId ? data.userId : uid,
      questionId: data.questionId,
      question: data.question,
      savedDate: data.savedDate || 'Recent',
      notes: data.notes
    });
  });
  return bookmarks;
}

/**
 * Computes Daily, Weekly, and Global Leaderboards from a provided doc set
 * using consistent competition tie ranking (`1, 1, 3`). Respects admin reset timestamps.
 */
export function computeLeaderboardsFromDocs(
  docs: LeaderboardEntryDoc[],
  settings?: Pick<PlatformSettings, 'dailyResetAt' | 'weeklyResetAt' | 'monthlyResetAt'>,
  nowMs: number = Date.now()
): {
  daily: LeaderboardEntry[];
  weekly: LeaderboardEntry[];
  monthly: LeaderboardEntry[];
  global: LeaderboardEntry[];
  rankByStudentId: Record<string, { globalRank: number; dailyPoints: number; weeklyPoints: number; monthlyPoints: number }>;
} {
  const cutoffs = computeLeaderboardPeriodCutoffs(settings, nowMs);
  const dailyBoard = buildRankedPeriodLeaderboard({
    docs,
    period: 'daily',
    settings,
    nowMs,
    limitCount: LEADERBOARD_PUBLIC_FETCH_LIMIT
  });
  const weeklyBoard = buildRankedPeriodLeaderboard({
    docs,
    period: 'weekly',
    settings,
    nowMs,
    limitCount: LEADERBOARD_PUBLIC_FETCH_LIMIT
  });
  const monthlyBoard = buildRankedPeriodLeaderboard({
    docs,
    period: 'monthly',
    settings,
    nowMs,
    limitCount: LEADERBOARD_PUBLIC_FETCH_LIMIT
  });
  const globalBoard = buildRankedPeriodLeaderboard({
    docs,
    period: 'global',
    settings,
    nowMs,
    limitCount: LEADERBOARD_PUBLIC_FETCH_LIMIT
  });

  const rankByStudentId: Record<string, { globalRank: number; dailyPoints: number; weeklyPoints: number; monthlyPoints: number }> = {};
  for (const raw of docs) {
    if (!raw) continue;
    const normalized = normalizeLeaderboardDocForPeriod(raw, cutoffs);
    const globalRank = globalBoard.rankByStudentId[normalized.studentId];
    if (globalRank) {
      rankByStudentId[normalized.studentId] = {
        globalRank,
        dailyPoints: normalized.dailyPoints,
        weeklyPoints: normalized.weeklyPoints,
        monthlyPoints: normalized.monthlyPoints
      };
    }
  }

  return {
    daily: dailyBoard.entries,
    weekly: weeklyBoard.entries,
    monthly: monthlyBoard.entries,
    global: globalBoard.entries,
    rankByStudentId
  };
}

/**
 * Fallback computation from raw TestAttempts when needed by Admin oversight.
 */
export function computeRealLeaderboards(
  attempts: TestAttempt[],
  settings?: Pick<PlatformSettings, 'dailyResetAt' | 'weeklyResetAt' | 'monthlyResetAt'>,
  nowMs: number = Date.now()
): {
  daily: LeaderboardEntry[];
  weekly: LeaderboardEntry[];
  monthly: LeaderboardEntry[];
  global: LeaderboardEntry[];
} {
  const cutoffs = computeLeaderboardPeriodCutoffs(settings, nowMs);
  const dailyStart = cutoffs.dailyCutoff;
  const weeklyStart = cutoffs.weeklyCutoff;
  const monthlyStart = cutoffs.monthlyCutoff;

  const validAttempts = attempts.filter(
    a => a.category !== ('Private Practice' as any)
  );

  function aggregatePoints(periodFilter?: (dateMs: number) => boolean): LeaderboardEntry[] {
    const studentMap: Record<
      string,
      {
        studentId: string;
        name: string;
        avatar?: string;
        points: number;
        testsAttempted: number;
        totalCorrect: number;
        totalQuestions: number;
      }
    > = {};

    validAttempts.forEach(att => {
      const submittedMs = new Date(att.submittedAt).getTime();
      if (periodFilter && !periodFilter(submittedMs)) return;

      if (!studentMap[att.studentId]) {
        studentMap[att.studentId] = {
          studentId: att.studentId,
          name: att.studentName || 'Candidate',
          points: 0,
          testsAttempted: 0,
          totalCorrect: 0,
          totalQuestions: 0
        };
      }

      const rec = studentMap[att.studentId];
      rec.testsAttempted += 1;
      rec.points += Math.round(att.obtainedMarks * 10);
      rec.totalCorrect += att.correctCount;
      rec.totalQuestions += att.correctCount + att.wrongCount;
    });

    const list = Object.values(studentMap);
    list.sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      const accA = a.totalQuestions > 0 ? a.totalCorrect / a.totalQuestions : 0;
      const accB = b.totalQuestions > 0 ? b.totalCorrect / b.totalQuestions : 0;
      return accB - accA;
    });

    let prevPoints: number | null = null;
    let currentRank = 0;
    return list.slice(0, 10).map((item, idx) => {
      const accuracy =
        item.totalQuestions > 0
          ? Math.round((item.totalCorrect / item.totalQuestions) * 1000) / 10
          : 0;

      if (prevPoints === null || item.points < prevPoints) {
        currentRank = idx + 1;
        prevPoints = item.points;
      }
      return {
        rank: currentRank,
        studentId: item.studentId,
        name: item.name,
        avatar:
          item.avatar ||
          `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(item.name)}`,
        points: item.points,
        accuracy,
        badge: deriveLeaderboardBadge(currentRank),
        testsAttempted: item.testsAttempted,
        change: 'same'
      };
    });
  }

  return {
    daily: aggregatePoints(dateMs => dateMs >= dailyStart),
    weekly: aggregatePoints(dateMs => dateMs >= weeklyStart),
    monthly: aggregatePoints(dateMs => dateMs >= monthlyStart),
    global: aggregatePoints()
  };
}

export async function fetchRealUsers(): Promise<UserAccount[]> {
  const q = query(collection(db, 'users'));
  const snap = await getDocs(q);
  const users: UserAccount[] = [];
  snap.forEach(d => {
    const u = d.data();
    const role = u.role === 'admin' || u.role === 'teacher' || u.role === 'student' ? u.role : 'student';
    users.push({
      uid: d.id,
      id: d.id,
      name: u.displayName || u.name || 'User',
      displayName: u.displayName || u.name || 'User',
      email: u.email || '',
      photoURL: u.photoURL || '',
      role,
      requestedRole: u.requestedRole === 'teacher' || u.requestedRole === 'student' ? u.requestedRole : undefined,
      accountStatus: u.accountStatus === 'Suspended' ? 'Suspended' : 'Active',
      teacherApprovalStatus: u.teacherApprovalStatus || (role === 'teacher' ? 'Pending' : 'None'),
      qualification: typeof u.qualification === 'string' ? u.qualification : undefined,
      specialization: typeof u.specialization === 'string' ? u.specialization : undefined,
      appliedAt: typeof u.appliedAt === 'string' ? u.appliedAt : undefined,
      approvedBy: typeof u.approvedBy === 'string' ? u.approvedBy : undefined,
      approvedAt: typeof u.approvedAt === 'string' ? u.approvedAt : undefined,
      rejectedBy: typeof u.rejectedBy === 'string' ? u.rejectedBy : undefined,
      rejectedAt: typeof u.rejectedAt === 'string' ? u.rejectedAt : undefined,
      rejectionReason: typeof u.rejectionReason === 'string' ? u.rejectionReason : undefined,
      lastLoginAt: typeof u.lastLoginAt === 'string' ? u.lastLoginAt : undefined,
      createdAt: u.createdAt || new Date().toISOString(),
      updatedAt: u.updatedAt || new Date().toISOString()
    });
  });
  return users;
}
