import React, { createContext, useContext, useState, useEffect, useRef, useCallback, ReactNode } from 'react';
import {
  Test,
  Question,
  TestAttempt,
  StudentProfile,
  StudentResponseKey,
  QuestionState,
  UserRole,
  BookmarkedQuestion,
  TeacherProfile,
  AdminAuditLog,
  NotificationAnnouncement,
  PYQSet,
  PlatformSettings,
  SubjectItem,
  UserAccount,
  TestStatus,
  LeaderboardEntry,
  LeaderboardEntryDoc,
  SanitizedExamQuestion,
  ActiveExamTest,
  TestAnswerKeyDoc
} from '../types/quiz';
import {
  INITIAL_STUDENT_PROFILE,
  INITIAL_PLATFORM_SETTINGS,
  SUBJECTS_LIST
} from '../data/mockData';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
  signInWithGoogle,
  logOutUser
} from '../lib/firebase';
import { onAuthStateChanged, User as FirebaseUser } from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  runTransaction,
  onSnapshot,
  type UpdateData,
  type DocumentData
} from 'firebase/firestore';
import type { RoleActionId } from '../lib/roleManagementRules';
import {
  buildOnboardingPayloads,
  extractSignInProviderFromClaims,
  isSparkBootstrapScope,
  isVerifiedRootOwner,
  PROFILE_SYNC_RETRY_MESSAGE,
  stripUndefinedDeep
} from '../lib/authConfig';
import {
  buildAccessTokenRefreshKey,
  createAccessSnapshotState,
  resolveLiveAccountAccessState,
  shouldForceTokenRefreshForAccessChange,
  type LiveAccessSnapshotState
} from '../lib/teacherAccessSync';
import {
  runGuardedAdminDirectoryRefresh,
  shouldRunPostMutationAdminRefresh,
  type AdminDirectoryRuntimeState
} from '../lib/adminDirectoryRefresh';
import { hydrateStudentProfileFromSources } from '../lib/studentMetrics';
import {
  ExamApiError,
  type ExamApiErrorCode,
  type OfficialExamServerStatus,
  checkStudentAttempted,
  initializeExamSession,
  persistExamSession,
  clearExamSession,
  evaluateTestAttempt,
  fetchCandidateSubmissions,
  OFFICIAL_EXAM_READINESS_FRESH_TTL_MS,
  fetchOfficialExamReviewViaApi,
  fetchOfficialExamServerReadiness,
  readStoredActiveExamSession,
  sanitizeTestForCandidate,
  startOfficialExamViaApi,
  submitOfficialExamViaApi,
  syncSessionWithServerMetadata
} from '../lib/examService';
import {
  isExamMutationStillValid,
  resolveSubmitFailureRecovery,
  shouldAutoRetryOfficialSubmitOnReconnect,
  shouldClearLocalSessionOnExamError,
  shouldFreezeExamAnswers
} from '../lib/examLifecycleResilience';
import {
  isStoredSessionResumable,
  resolvePostSubmissionNavigation,
  shouldCallStartApiOnBeginExam,
  shouldCreateServerSessionInInstructions
} from '../lib/examUiFlow';
import { DEMO_SCORE_NOTICE, isDemoModeEnvironment, isDemoTestRecord } from '../lib/demoMode';
import {
  type CatalogErrorKind,
  OFFICIAL_EXAM_SERVICE_UNAVAILABLE_MESSAGE,
  PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE,
  sanitizeStudentFacingError
} from '../lib/studentMetrics';
import {
  canAccessPrivateEducatorState,
  createIdleActiveExamState,
  isFirestorePermissionOrAuthError,
  isFirestoreUnavailableError,
  resolveCatalogLoadFailure,
  sanitizeRetainedPublicTests
} from '../lib/firestoreResilience';
import {
  SECTION_TO_PATH,
  buildStudentRankPath,
  parseStudentRankTarget,
  resolveSectionFromLocation,
  type StudentRankTarget
} from '../lib/routing';
import {
  evaluateCandidateTestEligibility,
  getCandidateBlockReasonMessage,
  prepareScheduleTestUpdate,
  prepareTestForApprovalAndPublish
} from '../lib/testEligibility';
import {
  fetchPublishedTestsWithMeta,
  fetchTeacherTests,
  fetchTeacherTestAnswerKeys,
  fetchAllTestAnswerKeys,
  fetchTeacherQuestions,
  fetchTestCandidateChunks,
  fetchRealTests,
  fetchRealQuestions,
  fetchRealTeachers,
  fetchRealStudents,
  fetchStudentProfileDoc,
  fetchAllTestAttempts,
  fetchRealNotifications,
  fetchRealAuditLogs,
  fetchRealBookmarks,
  fetchRealSubjects,
  fetchRealPYQs,
  fetchRealPlatformSettings,
  fetchLeaderboardEntries,
  fetchLeaderboardPeriodEntries,
  fetchPersonalGlobalRankForUser,
  invalidatePublicLeaderboardCache,
  computeLeaderboardsFromDocs,
  computeRealLeaderboards,
  fetchRealUsers,
  normalizeTestRecord
} from '../lib/productionDataService';
import {
  computeLeaderboardPeriodCutoffs,
  isLeaderboardEntryGlobalEligible,
  normalizeLeaderboardDocForPeriod,
  shouldFetchPersonalGlobalRank,
  shouldLoadLeaderboardForSection,
  type LeaderboardPeriod,
  type PersonalGlobalRankStatus
} from '../lib/leaderboardFetch';
import {
  DEFAULT_QUESTION_MARKS,
  applyOfficialFixedMarkingScheme,
  calculateTestTotalMarks,
  summarizeTestMarkingScheme,
  validatePositiveMarks
} from '../lib/questionMarks';
import { examFullscreenController } from '../lib/examFullscreen';
import {
  ALL_CANDIDATE_CHUNK_IDS,
  MAX_INLINE_PUBLIC_QUESTIONS,
  MAX_TOTAL_TEST_QUESTIONS,
  hydrateTestWithPrivateAnswerKeys,
  sanitizeQuestionsForCandidatePure,
  splitTestForPrivateAnswerKeys,
  validateCompletePrivateAnswerKeys
} from '../lib/testAnswerKeys';
import {
  DraftEditError,
  executeTransactionalDraftUpdate,
  type DraftConcurrencyToken,
  type DraftEditTargetStatus,
  type DraftUpdatePayload
} from '../lib/draftEdit';

export interface AdminStudentItem {
  id: string;
  name: string;
  email: string;
  attempts: number;
  points: number;
  rank: number;
  status: 'Active' | 'Suspended';
}

export interface ActionBannerState {
  type: 'error' | 'info' | 'warning' | 'success';
  message: string;
}

interface ActiveExamState {
  test: ActiveExamTest | null;
  status: 'idle' | 'instructions' | 'in_progress' | 'submitted' | 'review';
  currentQuestionIndex: number;
  answers: Record<string, StudentResponseKey>;
  questionStates: Record<string, QuestionState>;
  remainingSeconds: number;
  lastAttemptResult: TestAttempt | null;
  serverDeadlineMs: number;
  startedAt: string;
}

export interface ExamSubmitErrorState {
  message: string;
  code: ExamApiErrorCode;
  retryable: boolean;
  requiresReAuth?: boolean;
}

interface QuizContextType {
  // Navigation & Role
  currentRole: UserRole;
  verifiedRole: UserRole | null;
  isVerifiedPlatformOwner: boolean;
  authLoading: boolean;
  dataLoading: boolean;
  dataError: string | null;
  dataErrorType: CatalogErrorKind;
  isCatalogFromCache: boolean;
  officialExamServerStatus: OfficialExamServerStatus;
  retryExamServerCheck: (options?: { reuseFreshReady?: boolean }) => Promise<'ready' | 'unavailable'>;
  retryLoadData: () => void;
  actionBanner: ActionBannerState | null;
  showActionBanner: (type: ActionBannerState['type'], message: string) => void;
  dismissActionBanner: () => void;
  setCurrentRole: (role: UserRole) => void;
  activeSection: string;
  setActiveSection: (section: string) => void;
  selectedRankTarget: StudentRankTarget | null;
  openTestRank: (testId: string, attemptId?: string) => void;
  clearSelectedRankTarget: () => void;
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  isSearchOpen: boolean;
  setIsSearchOpen: (open: boolean) => void;
  selectedTestCategory: string;
  setSelectedTestCategory: (category: string) => void;

  // Data Stores
  tests: Test[];
  demoModeAvailable: boolean;
  isDemoMode: boolean;
  setIsDemoMode: React.Dispatch<React.SetStateAction<boolean>>;
  demoTests: Test[];
  questions: Question[];
  studentProfile: StudentProfile;
  setStudentProfile: React.Dispatch<React.SetStateAction<StudentProfile>>;
  completedAttempts: TestAttempt[];
  adminAllAttempts: TestAttempt[];
  bookmarks: BookmarkedQuestion[];
  dailyLeaderboard: LeaderboardEntry[];
  weeklyLeaderboard: LeaderboardEntry[];
  monthlyLeaderboard: LeaderboardEntry[];
  globalLeaderboard: LeaderboardEntry[];
  leaderboardPeriodStatus: Record<LeaderboardPeriod, 'idle' | 'loading' | 'ready' | 'error'>;
  leaderboardPeriodError: Record<LeaderboardPeriod, string | null>;
  leaderboardPeriodComplete: Record<LeaderboardPeriod, boolean>;
  personalGlobalRankStatus: PersonalGlobalRankStatus;
  isCurrentUserInGlobalTop10: boolean;
  ensureLeaderboardPeriodLoaded: (
    period: LeaderboardPeriod,
    options?: {
      forceRefresh?: boolean;
      settingsOverride?: Pick<PlatformSettings, 'dailyResetAt' | 'weeklyResetAt' | 'monthlyResetAt'>;
    }
  ) => Promise<void>;
  teachers: TeacherProfile[];
  auditLogs: AdminAuditLog[];
  notifications: NotificationAnnouncement[];
  pyqs: PYQSet[];
  platformSettings: PlatformSettings;
  subjects: SubjectItem[];
  allStudents: AdminStudentItem[];

  // Examination Engine
  activeExam: ActiveExamState;
  isStartingExam: boolean;
  examStartError: string | null;
  clearExamStartError: () => void;
  isSubmittingExam: boolean;
  examSubmitError: ExamSubmitErrorState | null;
  clearExamSubmitError: () => void;
  startTestInstructions: (test: Test) => Promise<void>;
  beginExamination: () => Promise<void>;
  selectAnswer: (questionId: string, option: StudentResponseKey) => void;
  clearResponse: (questionId: string) => void;
  markForReview: (questionId: string) => void;
  saveAndNext: () => void;
  previousQuestion: () => void;
  jumpToQuestion: (index: number) => void;
  submitTest: () => Promise<boolean>;
  cancelExam: () => void;
  startReview: () => void;

  // Question & Attempt Operations
  hasAttempted: (testId: string) => boolean;
  getAttemptForTest: (testId: string) => TestAttempt | undefined;
  toggleBookmark: (question: Question | SanitizedExamQuestion) => void;
  isBookmarked: (questionId: string) => boolean;

  // Teacher & Admin Actions
  addQuestion: (q: Omit<Question, 'id'>) => Promise<Question>;
  addBulkQuestions: (questionsList: Omit<Question, 'id'>[]) => Promise<{
    added: number;
    duplicates: number;
    failed: number;
    committedIndexes: number[];
    errorMessages: string[];
  }>;
  addQuestionsToTest: (testId: string, questionsList: Question[]) => Promise<{
    added: number;
    duplicates: number;
    skippedInvalid: number;
    totalQuestions: number;
    maxMarks: number;
    newStatus: TestStatus;
    movedFromPublishedToPending: boolean;
    testTitle: string;
  }>;
  updateQuestion: (id: string, updated: Partial<Question>) => Promise<void>;
  deleteQuestion: (id: string) => Promise<void>;
  createTest: (testData: Omit<Test, 'id' | 'createdAt' | 'status'> & { status?: TestStatus }) => Promise<Test>;
  approveTest: (testId: string) => Promise<void>;
  rejectTest: (testId: string, reason?: string) => Promise<void>;
  publishTest: (testId: string) => Promise<void>;
  unpublishTest: (testId: string) => Promise<void>;
  scheduleTest: (testId: string, startDate: string, endDate: string) => Promise<void>;
  archiveTest: (testId: string) => Promise<void>;
  updateTest: (testId: string, updatedData: Partial<Test>) => Promise<void>;
  updateDraftTest: (params: {
    testId: string;
    targetStatus: DraftEditTargetStatus;
    draftPayload: DraftUpdatePayload;
    expectedConcurrency?: DraftConcurrencyToken | null;
  }) => Promise<Test>;
  deleteTest: (testId: string) => Promise<void>;

  // Admin Specific Controls
  allUsers: UserAccount[];
  adminSdkConfigured: boolean;
  authMetadataMap: Record<string, { lastSignInTime?: string; creationTime?: string }>;
  refreshAdminDirectoryData: () => Promise<void>;
  changeUserRoleViaBackend: (params: {
    targetUid: string;
    newRole: UserRole;
    actionId?: RoleActionId;
    reason?: string;
    confirmAdminPrivilegeChange?: boolean;
  }) => Promise<{ customClaimsSynced: boolean; auditLog: AdminAuditLog }>;
  changeUserStatusViaBackend: (params: {
    targetUid: string;
    newStatus: 'Active' | 'Suspended';
    reason?: string;
  }) => Promise<{ customClaimsSynced: boolean; auditLog: AdminAuditLog }>;
  reviewTeacherRequestViaBackend: (params: {
    targetUid: string;
    decision: 'approve_teacher' | 'reject' | 'assign_student' | 'assign_admin';
    reason?: string;
    confirmAdminPrivilegeChange?: boolean;
  }) => Promise<{ customClaimsSynced: boolean; auditLog: AdminAuditLog }>;
  deleteUserAccountViaBackend: (params: {
    targetUid: string;
    confirmDelete: boolean;
    reason?: string;
  }) => Promise<{ auditLog: AdminAuditLog }>;
  updateStudentStatus: (studentId: string, status: 'Active' | 'Suspended') => Promise<void>;
  approveTeacher: (teacherId: string) => Promise<void>;
  rejectTeacher: (teacherId: string, reason?: string) => Promise<void>;
  suspendTeacher: (teacherId: string) => Promise<void>;
  promoteUserToAdmin: (targetUid: string) => Promise<void>;
  revokeAdminRole: (targetUid: string, fallbackRole?: 'student' | 'teacher') => Promise<void>;
  addNotification: (notif: Omit<NotificationAnnouncement, 'id' | 'createdAt'>) => void;
  toggleNotificationStatus: (id: string) => void;
  deleteNotification: (id: string) => void;
  addPYQ: (pyq: Omit<PYQSet, 'id'>) => void;
  updatePlatformSettings: (settings: Partial<PlatformSettings>) => void;
  addAuditLog: (log: Omit<AdminAuditLog, 'id' | 'timestamp'>) => void;
  addSubject: (subject: SubjectItem) => void;
  updateSubject: (id: string, updated: Partial<SubjectItem>) => void;
  resetLeaderboard: (type: 'daily' | 'weekly') => void;

  // Real Firebase Auth & Modal Controls
  firebaseUser: FirebaseUser | null;
  accountStatus: 'Active' | 'Suspended' | null;
  teacherStatus: 'Approved' | 'Pending' | 'Rejected' | 'Suspended' | null;
  teacherRejectionReason: string | null;
  profileLoadError: string | null;
  retryProfileSync: () => Promise<void>;
  isAuthModalOpen: boolean;
  setIsAuthModalOpen: (open: boolean) => void;
  authModalMode: 'login' | 'register';
  openAuthModal: (mode: 'login' | 'register') => void;
  closeAuthModal: () => void;
  isRoleSelectionModalOpen: boolean;
  setIsRoleSelectionModalOpen: (open: boolean) => void;
  assignRoleToCurrentUser: (role: 'student' | 'teacher', details?: { qualification?: string; specialization?: string }) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
}

const QuizContext = createContext<QuizContextType | undefined>(undefined);

export const QuizProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [currentRole, setCurrentRoleState] = useState<UserRole>('student');
  const [verifiedRole, setVerifiedRole] = useState<UserRole | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [activeSection, setActiveSectionState] = useState<string>(() => resolveSectionFromLocation());
  const [selectedRankTarget, setSelectedRankTarget] = useState<StudentRankTarget | null>(() => {
    if (typeof window === 'undefined') return null;
    if (resolveSectionFromLocation() !== 'student-previous-rank') return null;
    return parseStudentRankTarget(window.location.search, window.location.hash);
  });
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isSearchOpen, setIsSearchOpen] = useState<boolean>(false);
  const [selectedTestCategory, setSelectedTestCategory] = useState<string>('All');
  const [demoModeAvailable] = useState<boolean>(() => isDemoModeEnvironment());
  const [isDemoModeState, setIsDemoModeState] = useState<boolean>(false);
  const [demoTests, setDemoTests] = useState<Test[]>([]);

  const isDemoMode = demoModeAvailable && isDemoModeState;
  const setIsDemoMode: React.Dispatch<React.SetStateAction<boolean>> = useCallback(
    value => {
      if (!demoModeAvailable) {
        setIsDemoModeState(false);
        return;
      }
      setIsDemoModeState(value);
    },
    [demoModeAvailable]
  );

  useEffect(() => {
    if (typeof __ENABLE_LOCAL_DEMO__ === 'undefined' || __ENABLE_LOCAL_DEMO__ !== true) {
      setDemoTests([]);
      return;
    }
    if (!demoModeAvailable || !isDemoMode) {
      setDemoTests([]);
      return;
    }
    let cancelled = false;
    import('../data/demoTests')
      .then(mod => {
        if (!cancelled) {
          setDemoTests(mod.getDemoTestsForPreview());
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDemoTests([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [demoModeAvailable, isDemoMode]);

  const setActiveSection = useCallback((section: string) => {
    setActiveSectionState(section);
    if (section !== 'student-previous-rank') {
      setSelectedRankTarget(null);
    }
    if (typeof window !== 'undefined' && section !== 'exam') {
      const targetPath = SECTION_TO_PATH[section] || '/';
      if (
        window.location.pathname !== targetPath ||
        window.location.search ||
        window.location.hash
      ) {
        try {
          window.history.pushState({ section }, '', targetPath);
        } catch {
          // Ignore pushState restrictions in sandboxed environments
        }
      }
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, []);

  const openTestRank = useCallback((testId: string, attemptId?: string) => {
    const nextPath = buildStudentRankPath({ testId, attemptId });
    const parsedTarget = parseStudentRankTarget(nextPath.includes('?') ? nextPath.slice(nextPath.indexOf('?')) : '');
    setSelectedRankTarget(parsedTarget);
    setActiveSectionState('student-previous-rank');
    if (typeof window !== 'undefined') {
      const currentFull = `${window.location.pathname}${window.location.search}`;
      if (currentFull !== nextPath || window.location.hash) {
        try {
          window.history.pushState({ section: 'student-previous-rank', rankTarget: parsedTarget }, '', nextPath);
        } catch {
          // Ignore pushState restrictions in sandboxed environments
        }
      }
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, []);

  const clearSelectedRankTarget = useCallback(() => {
    setSelectedRankTarget(null);
    if (typeof window !== 'undefined' && resolveSectionFromLocation() === 'student-previous-rank') {
      const basePath = SECTION_TO_PATH['student-previous-rank'] || '/student/rank';
      if (window.location.search || window.location.hash) {
        try {
          window.history.replaceState({ section: 'student-previous-rank' }, '', basePath);
        } catch {
          // Ignore replaceState restrictions in sandboxed environments
        }
      }
    }
  }, []);

  // Strict Role Switcher Guard: prevents client-side escalation above verifiedRole
  const setCurrentRole = (requestedRole: UserRole) => {
    if (verifiedRole === 'admin') {
      setCurrentRoleState(requestedRole);
      return;
    }
    if (verifiedRole === 'teacher') {
      if (requestedRole === 'teacher' || requestedRole === 'student') {
        setCurrentRoleState(requestedRole);
      } else {
        setCurrentRoleState('student');
      }
      return;
    }
    setCurrentRoleState('student');
  };

  useEffect(() => {
    const onPopState = () => {
      const nextSection = resolveSectionFromLocation();
      setActiveSectionState(nextSection);
      if (nextSection === 'student-previous-rank') {
        setSelectedRankTarget(parseStudentRankTarget(window.location.search, window.location.hash));
      } else {
        setSelectedRankTarget(null);
      }
    };
    window.addEventListener('popstate', onPopState);
    window.addEventListener('hashchange', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('hashchange', onPopState);
    };
  }, []);

  const [tests, setTests] = useState<Test[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [studentProfile, setStudentProfile] = useState<StudentProfile>(INITIAL_STUDENT_PROFILE);
  const [completedAttempts, setCompletedAttempts] = useState<TestAttempt[]>([]);
  const [adminAllAttempts, setAdminAllAttempts] = useState<TestAttempt[]>([]);
  const [bookmarks, setBookmarks] = useState<BookmarkedQuestion[]>([]);
  const [teachers, setTeachers] = useState<TeacherProfile[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLog[]>([]);
  const [notifications, setNotifications] = useState<NotificationAnnouncement[]>([]);
  const [pyqs, setPYQs] = useState<PYQSet[]>([]);
  const [platformSettings, setPlatformSettings] = useState<PlatformSettings>(INITIAL_PLATFORM_SETTINGS);
  const [subjects, setSubjects] = useState<SubjectItem[]>(SUBJECTS_LIST);
  const [dailyLeaderboardState, setDailyLeaderboardState] = useState<LeaderboardEntry[]>([]);
  const [weeklyLeaderboardState, setWeeklyLeaderboardState] = useState<LeaderboardEntry[]>([]);
  const [monthlyLeaderboardState, setMonthlyLeaderboardState] = useState<LeaderboardEntry[]>([]);
  const [globalLeaderboardState, setGlobalLeaderboardState] = useState<LeaderboardEntry[]>([]);
  const [leaderboardPeriodStatus, setLeaderboardPeriodStatus] = useState<
    Record<LeaderboardPeriod, 'idle' | 'loading' | 'ready' | 'error'>
  >({ daily: 'idle', weekly: 'idle', monthly: 'idle', global: 'idle' });
  const [leaderboardPeriodError, setLeaderboardPeriodError] = useState<
    Record<LeaderboardPeriod, string | null>
  >({ daily: null, weekly: null, monthly: null, global: null });
  const [leaderboardPeriodComplete, setLeaderboardPeriodComplete] = useState<
    Record<LeaderboardPeriod, boolean>
  >({ daily: true, weekly: true, monthly: true, global: true });
  const [personalGlobalRankStatus, setPersonalGlobalRankStatus] =
    useState<PersonalGlobalRankStatus>('idle');
  const [isCurrentUserInGlobalTop10, setIsCurrentUserInGlobalTop10] = useState<boolean>(false);

  const [dataLoading, setDataLoading] = useState<boolean>(true);
  const [dataError, setDataError] = useState<string | null>(null);
  const [dataErrorType, setDataErrorType] = useState<CatalogErrorKind>(null);
  const [isCatalogFromCache, setIsCatalogFromCache] = useState<boolean>(false);
  const [reloadCounter, setReloadCounter] = useState<number>(0);
  const [actionBanner, setActionBanner] = useState<ActionBannerState | null>(null);

  const activeExamTestRef = useRef<ActiveExamTest | Test | null>(null);
  const isStartingExamRef = useRef<boolean>(false);
  const startAttemptIdRef = useRef<number>(0);
  const isSubmittingRef = useRef<boolean>(false);
  const autoSubmitAttemptedRef = useRef<boolean>(false);
  const reconnectRetryAttemptedKeyRef = useRef<string | null>(null);
  const latestLeaderboardDocsRef = useRef<LeaderboardEntryDoc[]>([]);
  const latestRankMapRef = useRef<
    Record<string, { globalRank: number; dailyPoints: number; weeklyPoints: number; monthlyPoints?: number }>
  >({});
  const leaderboardLoadedKeyRef = useRef<string | null>(null);
  const leaderboardPeriodStatusRef = useRef(leaderboardPeriodStatus);
  leaderboardPeriodStatusRef.current = leaderboardPeriodStatus;
  const globalRankFetchKeyRef = useRef<string | null>(null);
  const personalRankEpochRef = useRef<number>(0);
  const studentProfileRef = useRef<StudentProfile>(studentProfile);
  studentProfileRef.current = studentProfile;
  const activeSectionRef = useRef<string>(activeSection);
  activeSectionRef.current = activeSection;
  const lastAuthUidRef = useRef<string | null>(null);
  const authEpochRef = useRef<number>(0);
  const lastAuthTokenKeyRef = useRef<string | null>(null);
  const adminDirectoryRefreshEpochRef = useRef<number>(0);
  const healthCheckEpochRef = useRef<number>(0);
  const lastReadyCheckRef = useRef<{ status: 'ready' | 'unavailable'; checkedAtMs: number } | null>(null);
  const inFlightHealthCheckRef = useRef<Promise<'ready' | 'unavailable'> | null>(null);
  const examSessionEpochRef = useRef<number>(0);
  const submissionAttemptIdRef = useRef<number>(0);

  const showActionBanner = useCallback((type: ActionBannerState['type'], message: string) => {
    setActionBanner({ type, message });
  }, []);

  const dismissActionBanner = useCallback(() => {
    setActionBanner(null);
  }, []);

  const [officialExamServerStatus, setOfficialExamServerStatus] =
    useState<OfficialExamServerStatus>('checking');
  const [adminSdkConfigured, setAdminSdkConfigured] = useState<boolean>(false);

  const retryExamServerCheck = useCallback(
    async (options?: { reuseFreshReady?: boolean }): Promise<'ready' | 'unavailable'> => {
      if (options?.reuseFreshReady) {
        const cached = lastReadyCheckRef.current;
        if (
          cached &&
          cached.status === 'ready' &&
          Date.now() - cached.checkedAtMs < OFFICIAL_EXAM_READINESS_FRESH_TTL_MS
        ) {
          return 'ready';
        }
        if (inFlightHealthCheckRef.current) {
          return inFlightHealthCheckRef.current;
        }
      }

      const checkEpoch = ++healthCheckEpochRef.current;
      setOfficialExamServerStatus('checking');
      const checkPromise = (async (): Promise<'ready' | 'unavailable'> => {
        const readiness = await fetchOfficialExamServerReadiness();
        if (healthCheckEpochRef.current === checkEpoch) {
          lastReadyCheckRef.current = {
            status: readiness.status,
            checkedAtMs: readiness.checkedAtMs
          };
          setOfficialExamServerStatus(readiness.status);
          setAdminSdkConfigured(readiness.status === 'ready');
        }
        return readiness.status;
      })();

      inFlightHealthCheckRef.current = checkPromise;
      try {
        return await checkPromise;
      } finally {
        if (inFlightHealthCheckRef.current === checkPromise) {
          inFlightHealthCheckRef.current = null;
        }
      }
    },
    []
  );

  useEffect(() => {
    void retryExamServerCheck();
  }, [retryExamServerCheck]);

  const retryLoadData = useCallback(() => {
    invalidatePublicLeaderboardCache();
    globalRankFetchKeyRef.current = null;
    leaderboardLoadedKeyRef.current = null;
    setLeaderboardPeriodStatus({ daily: 'idle', weekly: 'idle', monthly: 'idle', global: 'idle' });
    setLeaderboardPeriodError({ daily: null, weekly: null, monthly: null, global: null });
    setLeaderboardPeriodComplete({ daily: true, weekly: true, monthly: true, global: true });
    setIsCurrentUserInGlobalTop10(false);
    setPersonalGlobalRankStatus('idle');
    setReloadCounter(c => c + 1);
    void retryExamServerCheck();
  }, [retryExamServerCheck]);

  const [allStudents, setAllStudents] = useState<AdminStudentItem[]>([]);

  const [activeExam, setActiveExam] = useState<ActiveExamState>(() => createIdleActiveExamState());
  const activeExamRef = useRef<ActiveExamState>(activeExam);
  activeExamRef.current = activeExam;
  const [isStartingExam, setIsStartingExam] = useState<boolean>(false);
  const [examStartError, setExamStartError] = useState<string | null>(null);
  const [isSubmittingExam, setIsSubmittingExam] = useState<boolean>(false);
  const [examSubmitError, setExamSubmitError] = useState<ExamSubmitErrorState | null>(null);
  const examSubmitErrorRef = useRef<ExamSubmitErrorState | null>(examSubmitError);
  examSubmitErrorRef.current = examSubmitError;
  const clearExamStartError = useCallback(() => setExamStartError(null), []);
  const clearExamSubmitError = useCallback(() => setExamSubmitError(null), []);

  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [authSignInProvider, setAuthSignInProvider] = useState<string | null>(null);
  const authSignInProviderRef = useRef<string | null>(null);
  const isVerifiedPlatformOwner = isVerifiedRootOwner(
    firebaseUser
      ? {
          email: firebaseUser.email,
          emailVerified: firebaseUser.emailVerified,
          signInProvider: authSignInProvider
        }
      : null
  );
  const isCurrentUserVerifiedRootOwner = () => {
    const current = auth.currentUser;
    if (!current) return false;
    return isVerifiedRootOwner({
      email: current.email,
      emailVerified: current.emailVerified,
      signInProvider: authSignInProviderRef.current
    });
  };
  const [accountStatus, setAccountStatus] = useState<'Active' | 'Suspended' | null>(null);
  const [teacherStatus, setTeacherStatus] = useState<'Approved' | 'Pending' | 'Rejected' | 'Suspended' | null>(null);
  const [teacherRejectionReason, setTeacherRejectionReason] = useState<string | null>(null);
  const [profileLoadError, setProfileLoadError] = useState<string | null>(null);
  const [allUsers, setAllUsers] = useState<UserAccount[]>([]);
  const [authMetadataMap, setAuthMetadataMap] = useState<Record<string, { lastSignInTime?: string; creationTime?: string }>>({});
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'login' | 'register'>('login');
  const [isRoleSelectionModalOpen, setIsRoleSelectionModalOpen] = useState(false);

  const verifiedRoleRef = useRef<UserRole | null>(verifiedRole);
  verifiedRoleRef.current = verifiedRole;
  const accountStatusRef = useRef<'Active' | 'Suspended' | null>(accountStatus);
  accountStatusRef.current = accountStatus;
  const adminAllAttemptsRef = useRef<TestAttempt[]>(adminAllAttempts);
  adminAllAttemptsRef.current = adminAllAttempts;
  const platformSettingsRef = useRef<PlatformSettings>(platformSettings);
  platformSettingsRef.current = platformSettings;

  const clearAdminDirectoryCache = useCallback(() => {
    adminDirectoryRefreshEpochRef.current += 1;
    setTeachers([]);
    setAuditLogs([]);
    setAdminAllAttempts([]);
    setAllUsers([]);
    setAllStudents([]);
    setAuthMetadataMap({});
    setNotifications([]);
  }, []);

  const getAdminDirectoryRuntimeState = useCallback((): AdminDirectoryRuntimeState => {
    const authUid = auth.currentUser?.uid || null;
    const syncedUid =
      authUid && lastAuthUidRef.current && authUid !== lastAuthUidRef.current ? null : authUid;
    return {
      authEpoch: authEpochRef.current,
      currentUid: syncedUid,
      verifiedRole: verifiedRoleRef.current,
      accountStatus: accountStatusRef.current,
      activeRefreshId: adminDirectoryRefreshEpochRef.current
    };
  }, []);

  const openAuthModal = (m: 'login' | 'register') => {
    setAuthModalMode(m);
    setIsAuthModalOpen(true);
  };
  const closeAuthModal = () => setIsAuthModalOpen(false);

  // Load role-scoped data from Firestore whenever verifiedRole / user / reloadCounter changes
  useEffect(() => {
    let isMounted = true;
    const loadAuthEpoch = authEpochRef.current;
    const loadUid = firebaseUser?.uid || null;
    async function loadRoleScopedData() {
      const educatorAccessAllowed = canAccessPrivateEducatorState({
        verifiedRole,
        accountStatus,
        teacherStatus,
        uid: firebaseUser?.uid
      });

      const isAdminAccessAllowed = Boolean(
        firebaseUser?.uid && verifiedRole === 'admin' && accountStatus !== 'Suspended'
      );
      const isAdminLoadStillValid = () =>
        isMounted &&
        isAdminAccessAllowed &&
        authEpochRef.current === loadAuthEpoch &&
        lastAuthUidRef.current === loadUid &&
        verifiedRoleRef.current === 'admin' &&
        accountStatusRef.current !== 'Suspended';

      // Fail closed immediately on losing admin access (including demotion to approved teacher)
      if (!isAdminAccessAllowed) {
        clearAdminDirectoryCache();
      }
      // Fail closed immediately on role downgrade, role loss, suspension, or unverified session
      // so private or unpublished records from a prior user/role never linger in memory.
      if (!educatorAccessAllowed) {
        setQuestions([]);
        setTests(prev => sanitizeRetainedPublicTests(prev));
      }
      if (!firebaseUser?.uid || verifiedRole === null || accountStatus === 'Suspended') {
        setCompletedAttempts([]);
        setBookmarks([]);
        setNotifications([]);
        setStudentProfile(INITIAL_STUDENT_PROFILE);
        if (accountStatus === 'Suspended') {
          activeExamTestRef.current = null;
          setActiveExam(createIdleActiveExamState());
        }
      }

      setDataLoading(true);
      setDataError(null);
      setDataErrorType(null);
      setIsCatalogFromCache(false);

      try {
        let publishedLoadError: unknown = null;
        const shouldFetchLbNow =
          isAdminAccessAllowed || shouldLoadLeaderboardForSection(activeSectionRef.current);
        const lbLoadKey = `${firebaseUser?.uid || 'anon'}|${reloadCounter}`;
        let lbFetchedSuccessfully = false;
        const [publishedResult, globalLbResult, realSubjects, realPyqs, fetchedSettings] = await Promise.all([
          fetchPublishedTestsWithMeta().catch(err => {
            publishedLoadError = err;
            return { tests: [] as Test[], fromCache: false };
          }),
          shouldFetchLbNow
            ? fetchLeaderboardPeriodEntries('global', {
                settings: platformSettingsRef.current
              })
                .then(res => {
                  lbFetchedSuccessfully = true;
                  return res;
                })
                .catch(err => {
                  setLeaderboardPeriodStatus(prev => ({ ...prev, global: 'error' }));
                  setLeaderboardPeriodError(prev => ({
                    ...prev,
                    global: sanitizeStudentFacingError(err, 'Unable to load leaderboard right now.')
                  }));
                  return null;
                })
            : Promise.resolve(null),
          fetchRealSubjects().catch(() => [] as SubjectItem[]),
          fetchRealPYQs().catch(() => [] as PYQSet[]),
          fetchRealPlatformSettings().catch(() => null)
        ]);
        const lbDocs = globalLbResult ? globalLbResult.rawDocs : null;
        if (!isMounted) return;
        const publishedTests = publishedResult.tests;
        let resolvedFromCache = publishedResult.fromCache;

        if (publishedLoadError) {
          if (isFirestorePermissionOrAuthError(publishedLoadError)) {
            console.error('Permission or authentication error while loading assessments:', publishedLoadError);
            const failure = resolveCatalogLoadFailure({
              error: publishedLoadError,
              existingTests: []
            });
            setTests(failure.tests);
            setIsCatalogFromCache(failure.isCatalogFromCache);
            setDataError(failure.errorMessage);
            setDataErrorType('permission_or_auth');
          } else if (isFirestoreUnavailableError(publishedLoadError)) {
            console.warn('Firestore assessments temporarily unavailable:', publishedLoadError);
            setDataError(PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE);
            setDataErrorType('unavailable');
          } else {
            console.error('Failed to load Firestore data:', publishedLoadError);
            setDataError(PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE);
            setDataErrorType('unavailable');
          }
        }

        const effectiveSettings: PlatformSettings = fetchedSettings
          ? { ...INITIAL_PLATFORM_SETTINGS, ...fetchedSettings }
          : INITIAL_PLATFORM_SETTINGS;
        setPlatformSettings(effectiveSettings);

        if (realSubjects && realSubjects.length > 0) {
          setSubjects(realSubjects);
        } else {
          setSubjects(SUBJECTS_LIST);
        }

        setPYQs(realPyqs || []);

        if (globalLbResult !== null && lbFetchedSuccessfully) {
          leaderboardLoadedKeyRef.current = lbLoadKey;
          latestLeaderboardDocsRef.current = globalLbResult.rawDocs;
          const cutoffs = computeLeaderboardPeriodCutoffs(effectiveSettings);
          const nextRankMap: Record<
            string,
            { globalRank: number; dailyPoints: number; weeklyPoints: number; monthlyPoints: number }
          > = {};
          for (const raw of globalLbResult.rawDocs) {
            const norm = normalizeLeaderboardDocForPeriod(raw, cutoffs);
            const gRank = globalLbResult.rankByStudentId[norm.studentId];
            if (gRank) {
              nextRankMap[norm.studentId] = {
                globalRank: gRank,
                dailyPoints: norm.dailyPoints,
                weeklyPoints: norm.weeklyPoints,
                monthlyPoints: norm.monthlyPoints
              };
            }
          }
          latestRankMapRef.current = nextRankMap;
          setGlobalLeaderboardState(globalLbResult.entries);
          setLeaderboardPeriodComplete(prev => ({ ...prev, global: globalLbResult.complete }));
          setLeaderboardPeriodStatus(prev => ({ ...prev, global: 'ready' }));
          setLeaderboardPeriodError(prev => ({ ...prev, global: null }));

          if (firebaseUser?.uid) {
            const standing = nextRankMap[firebaseUser.uid];
            if (standing) {
              globalRankFetchKeyRef.current = `${firebaseUser.uid}|${reloadCounter}|top10`;
              setIsCurrentUserInGlobalTop10(true);
              setPersonalGlobalRankStatus('ready');
              setStudentProfile(prev =>
                prev.uid === firebaseUser.uid
                  ? {
                      ...prev,
                      currentGlobalRank: standing.globalRank,
                      currentDailyPoints: standing.dailyPoints,
                      currentWeeklyPoints: standing.weeklyPoints,
                      currentMonthlyPoints: standing.monthlyPoints
                    }
                  : prev
              );
            } else {
              setIsCurrentUserInGlobalTop10(false);
            }
          }
        }

        if (!isAdminAccessAllowed) {
          setNotifications([]);
        }

        const hydrateEducatorTests = (rawTests: Test[], keyDocs: TestAnswerKeyDoc[]): Test[] => {
          const keyMap = new Map<string, TestAnswerKeyDoc>();
          keyDocs.forEach(k => {
            if (k?.testId) keyMap.set(k.testId, k);
          });
          return rawTests.map(t => {
            const keyDoc = keyMap.get(t.id);
            if (keyDoc) {
              const hydrated = hydrateTestWithPrivateAnswerKeys(t, keyDoc);
              if (hydrated) return hydrated;
            }
            return t;
          });
        };

        if (isAdminAccessAllowed) {
          const [realTests, allAnswerKeys, realQuestions, realTeachers, realLogs, realUsers, realNotifs, allAttempts, authMeta] =
            await Promise.all([
              fetchRealTests(),
              fetchAllTestAnswerKeys().catch(err => {
                if (isFirestorePermissionOrAuthError(err)) throw err;
                return [] as TestAnswerKeyDoc[];
              }),
              fetchRealQuestions(),
              fetchRealTeachers(),
              fetchRealAuditLogs(),
              fetchRealUsers(),
              fetchRealNotifications().catch(() => [] as NotificationAnnouncement[]),
              fetchAllTestAttempts(),
              import('../lib/adminRoleApi')
                .then(({ apiFetchAuthMetadata }) => apiFetchAuthMetadata())
                .catch(() => ({ adminSdkConfigured: false, metadata: {} }))
            ]);
          if (!isAdminLoadStillValid()) return;
          const realStudents = await fetchRealStudents({
            attempts: allAttempts || [],
            rankByStudentId: latestRankMapRef.current,
            leaderboardDocs: lbDocs || latestLeaderboardDocsRef.current
          });
          if (!isAdminLoadStillValid()) return;
          const usingFallback = !(realTests && realTests.length > 0);
          const baseTests = usingFallback ? publishedTests || [] : realTests;
          if (!usingFallback) {
            resolvedFromCache = false;
          }
          setIsCatalogFromCache(resolvedFromCache);
          setTests(hydrateEducatorTests(baseTests, allAnswerKeys || []));
          setQuestions(realQuestions || []);
          setTeachers(realTeachers || []);
          setAllStudents(realStudents || []);
          setAllUsers(realUsers || []);
          setAuditLogs(realLogs || []);
          setNotifications(realNotifs || []);
          setAdminSdkConfigured(authMeta.adminSdkConfigured);
          setAuthMetadataMap(authMeta.metadata || {});
          setAdminAllAttempts(allAttempts || []);
          if (allAttempts && allAttempts.length > 0 && (!lbDocs || lbDocs.length === 0)) {
            const fallbackBoards = computeRealLeaderboards(allAttempts, effectiveSettings);
            setGlobalLeaderboardState(fallbackBoards.global);
            setDailyLeaderboardState(prev => (prev.length === 0 ? fallbackBoards.daily : prev));
            setWeeklyLeaderboardState(prev => (prev.length === 0 ? fallbackBoards.weekly : prev));
            setMonthlyLeaderboardState(prev => (prev.length === 0 ? fallbackBoards.monthly : prev));
          }
        } else if (
          verifiedRole === 'teacher' &&
          teacherStatus === 'Approved' &&
          accountStatus !== 'Suspended' &&
          firebaseUser?.uid
        ) {
          const [teacherTests, teacherKeyDocs, teacherQuestions] = await Promise.all([
            fetchTeacherTests(firebaseUser.uid),
            fetchTeacherTestAnswerKeys(firebaseUser.uid).catch(err => {
              if (isFirestorePermissionOrAuthError(err)) throw err;
              return [] as TestAnswerKeyDoc[];
            }),
            fetchTeacherQuestions(firebaseUser.uid)
          ]);
          if (!isMounted) return;
          const hydratedTeacherTests = hydrateEducatorTests(teacherTests || [], teacherKeyDocs || []);
          const mergedMap = new Map<string, Test>();
          [...(publishedTests || []), ...hydratedTeacherTests].forEach(t => mergedMap.set(t.id, t));
          if (hydratedTeacherTests.length > 0 && publishedTests.length === 0) {
            resolvedFromCache = false;
          }
          setIsCatalogFromCache(resolvedFromCache);
          setTests(Array.from(mergedMap.values()));
          setQuestions(teacherQuestions || []);
          setTeachers([]);
          setAuditLogs([]);
          setAdminAllAttempts([]);
          setAllUsers([]);
          setAllStudents([]);
          setAuthMetadataMap({});
          setNotifications([]);
        } else {
          setIsCatalogFromCache(resolvedFromCache && (publishedTests || []).length > 0);
          setTests(publishedTests || []);
          setQuestions([]);
          setTeachers([]);
          setAuditLogs([]);
          setAdminAllAttempts([]);
          setAllUsers([]);
          setAllStudents([]);
          setAuthMetadataMap({});
          setNotifications([]);
        }
      } catch (err) {
        if (isMounted) {
          setQuestions([]);
          const failure = resolveCatalogLoadFailure({ error: err, existingTests: [] });
          if (failure.errorType === 'permission_or_auth') {
            console.error('Permission or authentication error loading Firestore data:', err);
            setTests([]);
            setIsCatalogFromCache(false);
            setDataErrorType('permission_or_auth');
          } else if (failure.errorType === 'unavailable') {
            console.warn('Firestore data temporarily unavailable:', err);
            setTests(prev => sanitizeRetainedPublicTests(prev));
            setIsCatalogFromCache(false);
            setDataErrorType('unavailable');
          } else {
            console.error('Failed to load Firestore data:', err);
            setDataErrorType('unavailable');
          }
          setDataError(failure.errorMessage);
        }
      } finally {
        if (isMounted) {
          setDataLoading(false);
        }
      }
    }

    loadRoleScopedData();
    return () => {
      isMounted = false;
    };
  }, [verifiedRole, teacherStatus, accountStatus, firebaseUser?.uid, reloadCounter]);

  const ensureLeaderboardPeriodLoaded = useCallback(
    async (
      period: LeaderboardPeriod,
      options?: {
        forceRefresh?: boolean;
        settingsOverride?: Pick<PlatformSettings, 'dailyResetAt' | 'weeklyResetAt' | 'monthlyResetAt'>;
      }
    ) => {
      if (!options?.forceRefresh && leaderboardPeriodStatusRef.current[period] === 'ready') {
        return;
      }
      const effectEpoch = authEpochRef.current;
      const effectUid = firebaseUser?.uid || null;
      const effectiveSettings = options?.settingsOverride || platformSettingsRef.current;

      setLeaderboardPeriodStatus(prev => ({ ...prev, [period]: 'loading' }));
      setLeaderboardPeriodError(prev => ({ ...prev, [period]: null }));

      try {
        const res = await fetchLeaderboardPeriodEntries(period, {
          settings: effectiveSettings,
          forceRefresh: options?.forceRefresh
        });
        if (authEpochRef.current !== effectEpoch) return;

        if (period === 'daily') {
          setDailyLeaderboardState(res.entries);
        } else if (period === 'weekly') {
          setWeeklyLeaderboardState(res.entries);
        } else if (period === 'monthly') {
          setMonthlyLeaderboardState(res.entries);
        } else {
          leaderboardLoadedKeyRef.current = `${effectUid || 'anon'}|${reloadCounter}`;
          latestLeaderboardDocsRef.current = res.rawDocs;
          const cutoffs = computeLeaderboardPeriodCutoffs(effectiveSettings);
          const nextRankMap: Record<
            string,
            { globalRank: number; dailyPoints: number; weeklyPoints: number; monthlyPoints: number }
          > = {};
          for (const raw of res.rawDocs) {
            const norm = normalizeLeaderboardDocForPeriod(raw, cutoffs);
            const gRank = res.rankByStudentId[norm.studentId];
            if (gRank) {
              nextRankMap[norm.studentId] = {
                globalRank: gRank,
                dailyPoints: norm.dailyPoints,
                weeklyPoints: norm.weeklyPoints,
                monthlyPoints: norm.monthlyPoints
              };
            }
          }
          latestRankMapRef.current = nextRankMap;
          setGlobalLeaderboardState(res.entries);

          if (effectUid) {
            const standing = nextRankMap[effectUid];
            if (standing) {
              globalRankFetchKeyRef.current = `${effectUid}|${reloadCounter}|top10`;
              setIsCurrentUserInGlobalTop10(true);
              setPersonalGlobalRankStatus('ready');
              setStudentProfile(prev =>
                prev.uid === effectUid
                  ? {
                      ...prev,
                      currentGlobalRank: standing.globalRank,
                      currentDailyPoints: standing.dailyPoints,
                      currentWeeklyPoints: standing.weeklyPoints,
                      currentMonthlyPoints: standing.monthlyPoints
                    }
                  : prev
              );
            } else {
              setIsCurrentUserInGlobalTop10(false);
            }
          }
        }
        setLeaderboardPeriodComplete(prev => ({ ...prev, [period]: res.complete }));
        setLeaderboardPeriodStatus(prev => ({ ...prev, [period]: 'ready' }));
        setLeaderboardPeriodError(prev => ({ ...prev, [period]: null }));
      } catch (err) {
        if (authEpochRef.current !== effectEpoch) return;
        setLeaderboardPeriodStatus(prev => ({ ...prev, [period]: 'error' }));
        setLeaderboardPeriodError(prev => ({
          ...prev,
          [period]: sanitizeStudentFacingError(err, 'Unable to load leaderboard right now.')
        }));
      }
    },
    [firebaseUser?.uid, reloadCounter]
  );

  // Lazy-load cached Global Top-10 leaderboard only when entering a section that displays it.
  // Daily and Weekly leaderboards load independently only when their respective tabs are opened.
  useEffect(() => {
    if (!shouldLoadLeaderboardForSection(activeSection)) return;
    const lbLoadKey = `${firebaseUser?.uid || 'anon'}|${reloadCounter}`;
    if (leaderboardLoadedKeyRef.current === lbLoadKey) return;
    void ensureLeaderboardPeriodLoaded('global');
  }, [activeSection, firebaseUser?.uid, reloadCounter, ensureLeaderboardPeriodLoaded]);

  // Resolve exact personal global rank via cached getCountFromServer for:
  // 1. Cold deep links / reloads on /student/rank (`student-previous-rank`) even while Global Top 10 is idle,
  //    without triggering any public leaderboard fetch.
  // 2. Authenticated users outside Global Top 10 on leaderboard-aware sections after Global Top 10 is ready.
  useEffect(() => {
    const uid = firebaseUser?.uid || null;
    if (
      shouldFetchPersonalGlobalRank({
        section: activeSection,
        authUid: uid,
        profileUid: studentProfile.uid || null,
        globalBoardStatus: leaderboardPeriodStatus.global,
        isInGlobalTop10: isCurrentUserInGlobalTop10
      }) !== 'fetch' ||
      !uid
    ) {
      return;
    }

    const hasVerifiedActivity = isLeaderboardEntryGlobalEligible({
      testsAttempted: studentProfile.totalTestsAttempted,
      lifetimePoints: studentProfile.lifetimePoints
    });
    if (!hasVerifiedActivity) {
      setPersonalGlobalRankStatus('ready');
      setStudentProfile(prev =>
        prev.uid === uid && prev.currentGlobalRank !== 0 ? { ...prev, currentGlobalRank: 0 } : prev
      );
      return;
    }

    const fetchKey = `${uid}|${reloadCounter}|${studentProfile.totalTestsAttempted}|${studentProfile.lifetimePoints}`;
    if (globalRankFetchKeyRef.current === fetchKey) return;

    let cancelled = false;
    const effectEpoch = authEpochRef.current;
    const rankEpoch = ++personalRankEpochRef.current;
    setPersonalGlobalRankStatus('loading');

    fetchPersonalGlobalRankForUser(uid)
      .then(exactRank => {
        if (cancelled || authEpochRef.current !== effectEpoch || personalRankEpochRef.current !== rankEpoch) {
          return;
        }
        globalRankFetchKeyRef.current = fetchKey;
        setStudentProfile(prev =>
          prev.uid === uid ? { ...prev, currentGlobalRank: exactRank ?? 0 } : prev
        );
        setPersonalGlobalRankStatus('ready');
      })
      .catch(() => {
        if (cancelled || authEpochRef.current !== effectEpoch || personalRankEpochRef.current !== rankEpoch) {
          return;
        }
        setPersonalGlobalRankStatus('error');
      });

    return () => {
      cancelled = true;
      if (personalRankEpochRef.current === rankEpoch) {
        personalRankEpochRef.current += 1;
      }
    };
  }, [
    activeSection,
    firebaseUser?.uid,
    isCurrentUserInGlobalTop10,
    leaderboardPeriodStatus.global,
    reloadCounter,
    studentProfile.lifetimePoints,
    studentProfile.totalTestsAttempted,
    studentProfile.uid
  ]);

  // Sync Firebase Auth state, subscribe to live user role/status changes, and fetch candidate data
  useEffect(() => {
    let unsubscribeUserDoc: (() => void) | null = null;
    let unsubscribeTeacherDoc: (() => void) | null = null;

    const cleanupDocListeners = () => {
      if (unsubscribeUserDoc) {
        unsubscribeUserDoc();
        unsubscribeUserDoc = null;
      }
      if (unsubscribeTeacherDoc) {
        unsubscribeTeacherDoc();
        unsubscribeTeacherDoc = null;
      }
    };

    const unsubscribeAuth = onAuthStateChanged(auth, async user => {
      cleanupDocListeners();
      authEpochRef.current += 1;
      const callEpoch = authEpochRef.current;
      setAuthLoading(true);
      const nextUid = user?.uid || null;
      const isCurrentSessionValid = () =>
        authEpochRef.current === callEpoch && lastAuthUidRef.current === nextUid;

      if (lastAuthUidRef.current !== nextUid) {
        lastAuthUidRef.current = nextUid;
        lastAuthTokenKeyRef.current = null;
        authSignInProviderRef.current = null;
        setAuthSignInProvider(null);
        verifiedRoleRef.current = null;
        accountStatusRef.current = null;
        latestLeaderboardDocsRef.current = [];
        latestRankMapRef.current = {};
        leaderboardLoadedKeyRef.current = null;
        globalRankFetchKeyRef.current = null;
        personalRankEpochRef.current += 1;
        setIsCurrentUserInGlobalTop10(false);
        setPersonalGlobalRankStatus('idle');
        setLeaderboardPeriodStatus({ daily: 'idle', weekly: 'idle', monthly: 'idle', global: 'idle' });
        setLeaderboardPeriodError({ daily: null, weekly: null, monthly: null, global: null });
        setLeaderboardPeriodComplete({ daily: true, weekly: true, monthly: true, global: true });
        examSessionEpochRef.current += 1;
        startAttemptIdRef.current += 1;
        isStartingExamRef.current = false;
        setIsStartingExam(false);
        setExamStartError(null);
        submissionAttemptIdRef.current += 1;
        isSubmittingRef.current = false;
        autoSubmitAttemptedRef.current = false;
        reconnectRetryAttemptedKeyRef.current = null;
        setIsSubmittingExam(false);
        setExamSubmitError(null);
        activeExamTestRef.current = null;
        setActiveExam(createIdleActiveExamState());
        setVerifiedRole(null);
        setAccountStatus(null);
        setTeacherStatus(null);
        setTeacherRejectionReason(null);
        setCurrentRoleState('student');
        setTests([]);
        setQuestions([]);
        setCompletedAttempts([]);
        setBookmarks([]);
        setNotifications([]);
        clearAdminDirectoryCache();
        setIsCatalogFromCache(false);
        setDataError(null);
        setDataErrorType(null);
        setStudentProfile(INITIAL_STUDENT_PROFILE);
        setProfileLoadError(null);
      } else {
        // Invalidate in-flight admin directory refreshes even for same-UID re-login sessions
        adminDirectoryRefreshEpochRef.current += 1;
      }
      setFirebaseUser(user);

      if (user) {
        try {
          const nowIso = new Date().toISOString();
          const snapshotState: LiveAccessSnapshotState = createAccessSnapshotState();
          // Reset token-change baseline for this auth epoch so initial listener convergence does not force an extra refresh.
          lastAuthTokenKeyRef.current = null;

          let hasAdminClaim = false;
          let signInProvider: string | null = null;
          try {
            const tokenResult = await user.getIdTokenResult();
            hasAdminClaim = tokenResult.claims?.admin === true || tokenResult.claims?.role === 'admin';
            signInProvider =
              typeof tokenResult.signInProvider === 'string' && tokenResult.signInProvider.trim()
                ? tokenResult.signInProvider.trim()
                : extractSignInProviderFromClaims(tokenResult.claims as Record<string, unknown>);
          } catch {
            hasAdminClaim = false;
            signInProvider = null;
          }
          if (!isCurrentSessionValid()) return;
          authSignInProviderRef.current = signInProvider;
          setAuthSignInProvider(signInProvider);
          const isOwnerEmail = isVerifiedRootOwner({
            email: user.email,
            emailVerified: user.emailVerified,
            signInProvider
          });

          const applyResolvedAccess = () => {
            if (!isCurrentSessionValid()) return;
            const resolution = resolveLiveAccountAccessState({
              isRootOwner: isOwnerEmail,
              hasAdminClaim,
              snapshotState
            });
            if (!resolution) return;

            verifiedRoleRef.current = resolution.verifiedRole;
            accountStatusRef.current = resolution.accountStatus;
            setVerifiedRole(resolution.verifiedRole);
            setAccountStatus(resolution.accountStatus);
            setTeacherStatus(resolution.teacherStatus);
            setTeacherRejectionReason(resolution.teacherRejectionReason);
            setIsRoleSelectionModalOpen(resolution.needsRoleSelection);
            setProfileLoadError(resolution.profileError);

            if (resolution.verifiedRole !== 'admin' || resolution.accountStatus === 'Suspended') {
              clearAdminDirectoryCache();
            }

            if (resolution.accountStatus === 'Suspended' || resolution.verifiedRole === null) {
              setCompletedAttempts([]);
              setBookmarks([]);
              setQuestions([]);
              setNotifications([]);
              setStudentProfile(INITIAL_STUDENT_PROFILE);
              if (resolution.accountStatus === 'Suspended') {
                activeExamTestRef.current = null;
                setActiveExam(createIdleActiveExamState());
              }
            }

            setCurrentRoleState(prev => {
              if (resolution.verifiedRole === 'admin') {
                return prev === 'student' || prev === 'teacher' ? prev : 'admin';
              }
              if (resolution.verifiedRole === 'teacher') {
                return prev === 'student' ? 'student' : 'teacher';
              }
              return resolution.preferredPanelRole;
            });

            // Only baseline or refresh ID tokens once the required snapshots for this role have settled.
            const isAccessSettled =
              isOwnerEmail ||
              snapshotState.userDocLoadFailed ||
              resolution.verifiedRole !== 'teacher' ||
              snapshotState.teacherProfileLoaded ||
              snapshotState.teacherProfileLoadFailed;

            if (isAccessSettled) {
              const nextTokenKey = buildAccessTokenRefreshKey(resolution);
              if (shouldForceTokenRefreshForAccessChange(lastAuthTokenKeyRef.current, nextTokenKey)) {
                user.getIdToken(true).catch(() => {});
              }
              lastAuthTokenKeyRef.current = nextTokenKey;
            }
          };

          if (isOwnerEmail) {
            try {
              const existingOwnerSnap = await getDoc(doc(db, 'users', user.uid));
              if (!isCurrentSessionValid()) return;
              const defaultOwnerName = isSparkBootstrapScope()
                ? 'Platform Owner'
                : 'Sandeep Garg (Owner)';
              await setDoc(
                doc(db, 'users', user.uid),
                stripUndefinedDeep({
                  uid: user.uid,
                  id: user.uid,
                  name: user.displayName || existingOwnerSnap.data()?.name || defaultOwnerName,
                  displayName: user.displayName || existingOwnerSnap.data()?.displayName || defaultOwnerName,
                  email: user.email || '',
                  photoURL: user.photoURL || existingOwnerSnap.data()?.photoURL || '',
                  role: 'admin',
                  accountStatus: 'Active',
                  teacherApprovalStatus: 'None',
                  lastLoginAt: nowIso,
                  createdAt: existingOwnerSnap.exists()
                    ? existingOwnerSnap.data()?.createdAt || nowIso
                    : nowIso,
                  updatedAt: nowIso
                }),
                { merge: true }
              );
            } catch (e) {
              console.warn('Owner profile sync notice:', e);
            }
          } else {
            try {
              const initialSnap = await getDoc(doc(db, 'users', user.uid));
              if (!isCurrentSessionValid()) return;
              snapshotState.userDocLoaded = true;
              snapshotState.userDocLoadFailed = false;
              if (initialSnap.exists()) {
                const initialData = initialSnap.data() as Record<string, unknown>;
                snapshotState.userDoc = initialData;
                applyResolvedAccess();
                // Record lastLoginAt safely ONLY when verified role already exists (never overwrite missing role with 'student')
                const existingRole = initialData?.role;
                if (existingRole === 'admin' || existingRole === 'teacher' || existingRole === 'student') {
                  setDoc(
                    doc(db, 'users', user.uid),
                    stripUndefinedDeep({
                      uid: user.uid,
                      id: user.uid,
                      email: (typeof initialData?.email === 'string' && initialData.email) || user.email || '',
                      role: existingRole,
                      lastLoginAt: nowIso
                    }),
                    { merge: true }
                  ).catch(() => {});
                }
              } else {
                snapshotState.userDoc = null;
                applyResolvedAccess();
              }
            } catch (e) {
              if (!isCurrentSessionValid()) return;
              console.warn('User role fetch error:', e);
              snapshotState.userDocLoaded = false;
              snapshotState.userDoc = null;
              snapshotState.userDocLoadFailed = true;
              applyResolvedAccess();
            }
          }
          if (!isCurrentSessionValid()) return;

          // Live onSnapshot listener on users/{uid} to enforce role/status revocations immediately
          unsubscribeUserDoc = onSnapshot(
            doc(db, 'users', user.uid),
            snapshot => {
              if (!isCurrentSessionValid()) return;
              snapshotState.userDocLoaded = true;
              snapshotState.userDocLoadFailed = false;
              snapshotState.userDoc = snapshot.exists()
                ? (snapshot.data() as Record<string, unknown>)
                : null;
              applyResolvedAccess();
            },
            err => {
              if (!isCurrentSessionValid()) return;
              console.warn('User role listener warning:', err);
              snapshotState.userDocLoadFailed = true;
              applyResolvedAccess();
            }
          );

          // Live listener on teacherProfiles/{uid} reconciled with users/{uid} (never elevates on its own)
          unsubscribeTeacherDoc = onSnapshot(
            doc(db, 'teacherProfiles', user.uid),
            snapshot => {
              if (!isCurrentSessionValid()) return;
              snapshotState.teacherProfileLoaded = true;
              snapshotState.teacherProfileLoadFailed = false;
              snapshotState.teacherProfileExists = snapshot.exists();
              snapshotState.teacherProfileDoc = snapshot.exists()
                ? (snapshot.data() as Record<string, unknown>)
                : null;
              applyResolvedAccess();
            },
            err => {
              if (!isCurrentSessionValid()) return;
              console.warn('Teacher profile listener warning:', err);
              snapshotState.teacherProfileLoaded = true;
              snapshotState.teacherProfileExists = false;
              snapshotState.teacherProfileDoc = null;
              snapshotState.teacherProfileLoadFailed = true;
              applyResolvedAccess();
            }
          );

          if (isOwnerEmail) {
            applyResolvedAccess();
            if (!isCurrentSessionValid()) return;
          }

          // Fetch candidate real submissions, profile doc, and bookmarks from Firestore
          let userAttempts: TestAttempt[] = [];
          try {
            userAttempts = await fetchCandidateSubmissions(user.uid);
            if (!isCurrentSessionValid()) return;
            setCompletedAttempts(
              (userAttempts || []).filter(a => a && a.studentId === user.uid)
            );
          } catch (e) {
            if (!isCurrentSessionValid()) return;
            console.warn('Submissions fetch error:', e);
            setCompletedAttempts([]);
          }

          const [userBookmarks, profileDoc] = await Promise.all([
            fetchRealBookmarks(user.uid).catch(e => {
              console.warn('Bookmarks fetch error:', e);
              return [] as BookmarkedQuestion[];
            }),
            fetchStudentProfileDoc(user.uid).catch(e => {
              console.warn('Student profile fetch notice:', e);
              return null;
            })
          ]);
          if (!isCurrentSessionValid()) return;

          setBookmarks(
            (userBookmarks || []).filter(b => !b.userId || b.userId === user.uid)
          );

          const standing = latestRankMapRef.current[user.uid] || null;
          setStudentProfile(
            hydrateStudentProfileFromSources({
              user,
              profileDoc,
              userAttempts: (userAttempts || []).filter(a => a && a.studentId === user.uid),
              standing
            })
          );
        } finally {
          if (authEpochRef.current === callEpoch) {
            setAuthLoading(false);
          }
        }
      } else {
        lastAuthUidRef.current = null;
        lastAuthTokenKeyRef.current = null;
        authSignInProviderRef.current = null;
        setAuthSignInProvider(null);
        verifiedRoleRef.current = null;
        accountStatusRef.current = null;
        latestLeaderboardDocsRef.current = [];
        latestRankMapRef.current = {};
        leaderboardLoadedKeyRef.current = null;
        globalRankFetchKeyRef.current = null;
        personalRankEpochRef.current += 1;
        setIsCurrentUserInGlobalTop10(false);
        setPersonalGlobalRankStatus('idle');
        setLeaderboardPeriodStatus({ daily: 'idle', weekly: 'idle', monthly: 'idle', global: 'idle' });
        setLeaderboardPeriodError({ daily: null, weekly: null, monthly: null, global: null });
        setLeaderboardPeriodComplete({ daily: true, weekly: true, monthly: true, global: true });
        examSessionEpochRef.current += 1;
        startAttemptIdRef.current += 1;
        isStartingExamRef.current = false;
        setIsStartingExam(false);
        setExamStartError(null);
        submissionAttemptIdRef.current += 1;
        isSubmittingRef.current = false;
        autoSubmitAttemptedRef.current = false;
        reconnectRetryAttemptedKeyRef.current = null;
        setIsSubmittingExam(false);
        setExamSubmitError(null);
        activeExamTestRef.current = null;
        setActiveExam(createIdleActiveExamState());
        setVerifiedRole(null);
        setAccountStatus(null);
        setTeacherStatus(null);
        setTeacherRejectionReason(null);
        setProfileLoadError(null);
        setCurrentRoleState('student');
        setTests([]);
        setQuestions([]);
        setIsCatalogFromCache(false);
        setDataError(null);
        setDataErrorType(null);
        setCompletedAttempts([]);
        setBookmarks([]);
        setNotifications([]);
        clearAdminDirectoryCache();
        setStudentProfile(INITIAL_STUDENT_PROFILE);
        setIsRoleSelectionModalOpen(false);
        setAuthLoading(false);
      }
    });
    return () => {
      cleanupDocListeners();
      unsubscribeAuth();
    };
  }, []);

  const retryProfileSync = useCallback(async () => {
    const user = auth.currentUser;
    if (!user) {
      setProfileLoadError(null);
      return;
    }
    const targetUid = user.uid;
    const startEpoch = authEpochRef.current;
    const isStillCurrent = () =>
      authEpochRef.current === startEpoch && lastAuthUidRef.current === targetUid;

    setProfileLoadError(null);
    setAuthLoading(true);
    try {
      let hasAdminClaim = false;
      let signInProvider: string | null = null;
      try {
        const tokenResult = await user.getIdTokenResult(true);
        hasAdminClaim = tokenResult.claims?.admin === true || tokenResult.claims?.role === 'admin';
        signInProvider =
          typeof tokenResult.signInProvider === 'string' && tokenResult.signInProvider.trim()
            ? tokenResult.signInProvider.trim()
            : extractSignInProviderFromClaims(tokenResult.claims as Record<string, unknown>);
      } catch {
        hasAdminClaim = false;
        signInProvider = null;
      }
      if (!isStillCurrent()) return;
      authSignInProviderRef.current = signInProvider;
      setAuthSignInProvider(signInProvider);
      const isOwnerEmail = isVerifiedRootOwner({
        email: user.email,
        emailVerified: user.emailVerified,
        signInProvider
      });

      const userSnap = await getDocFromServer(doc(db, 'users', user.uid)).catch(() =>
        getDoc(doc(db, 'users', user.uid))
      );
      if (!isStillCurrent()) return;
      const uData = userSnap.exists() ? (userSnap.data() as Record<string, unknown>) : null;
      const snapshotState: LiveAccessSnapshotState = {
        userDocLoaded: true,
        userDoc: uData,
        userDocLoadFailed: false,
        teacherProfileLoaded: false,
        teacherProfileExists: false,
        teacherProfileDoc: null,
        teacherProfileLoadFailed: false
      };
      if (!isOwnerEmail && uData?.role === 'teacher') {
        try {
          const tSnap = await getDoc(doc(db, 'teacherProfiles', user.uid));
          snapshotState.teacherProfileLoaded = true;
          snapshotState.teacherProfileExists = tSnap.exists();
          snapshotState.teacherProfileDoc = tSnap.exists()
            ? (tSnap.data() as Record<string, unknown>)
            : null;
          snapshotState.teacherProfileLoadFailed = false;
        } catch {
          snapshotState.teacherProfileLoaded = true;
          snapshotState.teacherProfileExists = false;
          snapshotState.teacherProfileDoc = null;
          snapshotState.teacherProfileLoadFailed = true;
        }
      }
      if (!isStillCurrent()) return;

      const resolution = resolveLiveAccountAccessState({
        isRootOwner: isOwnerEmail,
        hasAdminClaim,
        snapshotState
      });
      if (!resolution) return;

      verifiedRoleRef.current = resolution.verifiedRole;
      accountStatusRef.current = resolution.accountStatus;
      setVerifiedRole(resolution.verifiedRole);
      setAccountStatus(resolution.accountStatus);
      setTeacherStatus(resolution.teacherStatus);
      setTeacherRejectionReason(resolution.teacherRejectionReason);
      setIsRoleSelectionModalOpen(resolution.needsRoleSelection);
      setProfileLoadError(resolution.profileError);
      lastAuthTokenKeyRef.current = buildAccessTokenRefreshKey(resolution);

      if (resolution.verifiedRole !== 'admin' || resolution.accountStatus === 'Suspended') {
        clearAdminDirectoryCache();
      }

      if (resolution.accountStatus === 'Suspended' || resolution.verifiedRole === null) {
        setCompletedAttempts([]);
        setBookmarks([]);
        setQuestions([]);
        setNotifications([]);
        setStudentProfile(INITIAL_STUDENT_PROFILE);
        if (resolution.accountStatus === 'Suspended') {
          activeExamTestRef.current = null;
          setActiveExam(createIdleActiveExamState());
        }
      }

      setCurrentRoleState(prev => {
        if (resolution.verifiedRole === 'admin') {
          return prev === 'student' || prev === 'teacher' ? prev : 'admin';
        }
        if (resolution.verifiedRole === 'teacher') {
          return prev === 'student' ? 'student' : 'teacher';
        }
        return resolution.preferredPanelRole;
      });
    } catch {
      if (isStillCurrent()) {
        setProfileLoadError(PROFILE_SYNC_RETRY_MESSAGE);
      }
    } finally {
      if (authEpochRef.current === startEpoch) {
        setAuthLoading(false);
      }
    }
  }, []);

  const loginWithGoogle = async () => {
    const user = await signInWithGoogle();
    const tokenResult = await user.getIdTokenResult().catch(() => null);
    const signInProvider = tokenResult
      ? typeof tokenResult.signInProvider === 'string' && tokenResult.signInProvider.trim()
        ? tokenResult.signInProvider.trim()
        : extractSignInProviderFromClaims(tokenResult.claims as Record<string, unknown>)
      : null;
    if (
      isVerifiedRootOwner({
        email: user.email,
        emailVerified: user.emailVerified,
        signInProvider
      })
    ) {
      authSignInProviderRef.current = signInProvider;
      setAuthSignInProvider(signInProvider);
      setVerifiedRole('admin');
      setCurrentRoleState('admin');
      setActiveSection('admin-dashboard');
    }
  };

  const logout = async () => {
    try {
      authEpochRef.current += 1;
      examSessionEpochRef.current += 1;
      submissionAttemptIdRef.current += 1;
      isSubmittingRef.current = false;
      autoSubmitAttemptedRef.current = false;
      setIsSubmittingExam(false);
      setExamSubmitError(null);
      await logOutUser();
      lastAuthUidRef.current = null;
      lastAuthTokenKeyRef.current = null;
      authSignInProviderRef.current = null;
      setAuthSignInProvider(null);
      verifiedRoleRef.current = null;
      accountStatusRef.current = null;
      latestLeaderboardDocsRef.current = [];
      latestRankMapRef.current = {};
      leaderboardLoadedKeyRef.current = null;
      globalRankFetchKeyRef.current = null;
      personalRankEpochRef.current += 1;
      invalidatePublicLeaderboardCache();
      setIsCurrentUserInGlobalTop10(false);
      setPersonalGlobalRankStatus('idle');
      setLeaderboardPeriodStatus({ daily: 'idle', weekly: 'idle', monthly: 'idle', global: 'idle' });
      setLeaderboardPeriodError({ daily: null, weekly: null, monthly: null, global: null });
      setLeaderboardPeriodComplete({ daily: true, weekly: true, monthly: true, global: true });
      setDailyLeaderboardState([]);
      setWeeklyLeaderboardState([]);
      setMonthlyLeaderboardState([]);
      setGlobalLeaderboardState([]);
      activeExamTestRef.current = null;
      setActiveExam(createIdleActiveExamState());
      setFirebaseUser(null);
      setVerifiedRole(null);
      setAccountStatus(null);
      setTeacherStatus(null);
      setTeacherRejectionReason(null);
      setProfileLoadError(null);
      setCurrentRoleState('student');
      setTests([]);
      setQuestions([]);
      setIsCatalogFromCache(false);
      setDataError(null);
      setDataErrorType(null);
      setCompletedAttempts([]);
      setBookmarks([]);
      setNotifications([]);
      clearAdminDirectoryCache();
      setStudentProfile(INITIAL_STUDENT_PROFILE);
      setIsRoleSelectionModalOpen(false);
      setActiveSection('home');
    } catch (error) {
      console.error('Logout error:', error);
    }
  };

  // Authoritative Server-Deadline Timer tick during exam (+ immediate resync on tab/focus/online resume)
  useEffect(() => {
    if (activeExam.status !== 'in_progress' || activeExam.serverDeadlineMs <= 0) {
      return;
    }

    const syncRemaining = () => {
      const remaining = Math.max(0, Math.floor((activeExam.serverDeadlineMs - Date.now()) / 1000));
      setActiveExam(prev => (prev.remainingSeconds === remaining ? prev : { ...prev, remainingSeconds: remaining }));
    };

    const handleVisibilityOrFocus = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        syncRemaining();
      }
    };

    const handleOnlineReconnect = () => {
      syncRemaining();
      const current = activeExamRef.current;
      const activeTest = activeExamTestRef.current ?? current.test;
      if (!activeTest) return;
      const currentUid = auth.currentUser?.uid || '';
      const decision = shouldAutoRetryOfficialSubmitOnReconnect({
        status: current.status,
        isDemo: isDemoTestRecord(activeTest),
        uid: lastAuthUidRef.current || currentUid,
        currentAuthUid: currentUid,
        testId: activeTest.id,
        startedAt: current.startedAt,
        serverDeadlineMs: current.serverDeadlineMs,
        isSubmitting: isSubmittingRef.current,
        examSubmitError: examSubmitErrorRef.current,
        attemptedReconnectKey: reconnectRetryAttemptedKeyRef.current
      });
      if (decision.shouldRetry && decision.attemptKey) {
        reconnectRetryAttemptedKeyRef.current = decision.attemptKey;
        void submitTest();
      }
    };

    syncRemaining();
    const timer = setInterval(syncRemaining, 1000);
    window.addEventListener('focus', handleVisibilityOrFocus);
    window.addEventListener('online', handleOnlineReconnect);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      window.removeEventListener('online', handleOnlineReconnect);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [activeExam.status, activeExam.serverDeadlineMs]);

  // Automatic Submission when countdown reaches zero
  useEffect(() => {
    if (
      activeExam.status === 'in_progress' &&
      activeExam.remainingSeconds === 0 &&
      activeExam.test &&
      !isSubmittingRef.current &&
      !autoSubmitAttemptedRef.current
    ) {
      autoSubmitAttemptedRef.current = true;
      void submitTest();
    }
  }, [activeExam.status, activeExam.remainingSeconds, activeExam.test]);

  // One Attempt Policy Check (scoped strictly to authenticated candidate UID)
  const hasAttempted = (testId: string) => {
    const uid = auth.currentUser?.uid;
    if (!uid) return false;
    return completedAttempts.some(a => a.testId === testId && a.studentId === uid);
  };

  const getAttemptForTest = (testId: string) => {
    const uid = auth.currentUser?.uid;
    if (!uid) return undefined;
    return completedAttempts.find(a => a.testId === testId && a.studentId === uid);
  };

  const getExamSessionUid = (examTest?: { id?: string; isDemo?: boolean } | null) => {
    if (isDemoTestRecord(examTest)) return 'demo-preview-guest';
    return auth.currentUser?.uid || '';
  };

  const handleOfficialExamStartFailure = (
    testId: string,
    uid: string,
    requestAuthEpoch: number,
    error: unknown,
    surface: 'banner' | 'instructions'
  ) => {
    if (
      !isExamMutationStillValid({
        requestAuthEpoch,
        currentAuthEpoch: authEpochRef.current,
        requestUid: uid,
        currentAuthUid: auth.currentUser?.uid
      })
    ) {
      return;
    }

    // Preserve local draft answers on disconnects, timeouts, 401 expired auth, and 503/5xx!
    // Clear ONLY when server confirms permanent finality (already_submitted, deadline_expired, not_found).
    if (shouldClearLocalSessionOnExamError(error)) {
      clearExamSession(testId, uid);
    }

    if (error instanceof ExamApiError && error.code === 'server_unavailable') {
      lastReadyCheckRef.current = null;
      setOfficialExamServerStatus('unavailable');
      setAdminSdkConfigured(false);
    }

    if (error instanceof ExamApiError && error.code === 'already_submitted') {
      checkStudentAttempted(testId, uid)
        .then(foundAttempt => {
          if (
            foundAttempt &&
            foundAttempt.studentId === uid &&
            isExamMutationStillValid({
              requestAuthEpoch,
              currentAuthEpoch: authEpochRef.current,
              requestUid: uid,
              currentAuthUid: auth.currentUser?.uid
            })
          ) {
            setCompletedAttempts(prev => [
              foundAttempt,
              ...prev.filter(a => a.testId !== foundAttempt.testId && a.id !== foundAttempt.id)
            ]);
          }
        })
        .catch(() => {});
    }

    const rawMsg = error instanceof Error ? error.message : '';
    const msg = sanitizeStudentFacingError(
      rawMsg,
      OFFICIAL_EXAM_SERVICE_UNAVAILABLE_MESSAGE
    );
    if (surface === 'instructions') {
      setExamStartError(msg);
    }
    showActionBanner('error', msg);
  };

  const startTestInstructions = async (test: Test) => {
    const isDemo = isDemoTestRecord(test);
    if (isDemo && (!demoModeAvailable || !isDemoMode)) {
      showActionBanner(
        'warning',
        'Demo Mode is only available in local development when explicitly enabled.'
      );
      return;
    }

    const eligibility = evaluateCandidateTestEligibility(test, {
      allowDemo: isDemo && isDemoMode
    });
    if (!eligibility.eligible) {
      showActionBanner(
        'warning',
        getCandidateBlockReasonMessage(test, { allowDemo: isDemo && isDemoMode })
      );
      return;
    }

    if (isStartingExamRef.current) return;

    const requestAuthEpoch = authEpochRef.current;
    const myStartId = ++startAttemptIdRef.current;
    isStartingExamRef.current = true;
    setExamStartError(null);

    try {
      if (!isDemo) {
        const serverReadiness = await retryExamServerCheck({ reuseFreshReady: true });
        if (authEpochRef.current !== requestAuthEpoch) {
          return;
        }
        if (serverReadiness !== 'ready') {
          showActionBanner('warning', OFFICIAL_EXAM_SERVICE_UNAVAILABLE_MESSAGE);
          return;
        }
      }

      if (!isDemo && !auth.currentUser) {
        showActionBanner(
          'info',
          'आधिकारिक परीक्षा शुरू करने के लिए कृपया साइन इन करें। (Please sign in before starting an official test.)'
        );
        openAuthModal('login');
        return;
      }

      const uid = getExamSessionUid(test);

      if (isDemo) {
        clearExamSession(test.id, uid);
        examSessionEpochRef.current += 1;
        const normalizedTest = normalizeTestRecord(test);
        activeExamTestRef.current = normalizedTest;
        const sanitizedTest = sanitizeTestForCandidate(normalizedTest);

        const initialStates: Record<string, QuestionState> = {};
        sanitizedTest.questions.forEach((q, idx) => {
          initialStates[q.id] = idx === 0 ? 'not_answered' : 'not_visited';
        });

        autoSubmitAttemptedRef.current = false;
        reconnectRetryAttemptedKeyRef.current = null;
        setExamSubmitError(null);
        setActiveExam({
          test: sanitizedTest,
          status: 'instructions',
          currentQuestionIndex: 0,
          answers: {},
          questionStates: initialStates,
          remainingSeconds: normalizedTest.durationMinutes * 60,
          lastAttemptResult: null,
          serverDeadlineMs: 0,
          startedAt: ''
        });
        setActiveSection('exam');
        return;
      }

      // Official assessments: check local attempt cache quickly (One Student = One Attempt Policy)
      if (hasAttempted(test.id)) {
        showActionBanner(
          'warning',
          `One Student = One Attempt Policy: आपने '${test.title}' पहले ही सबमिट कर दिया है। दोबारा परीक्षा देने की अनुमति नहीं है।`
        );
        return;
      }

      const storedSession = readStoredActiveExamSession(test.id, uid);
      const hasStoredResumableSession = isStoredSessionResumable(storedSession);

      // Fresh attempt: open briefing BEFORE creating a server session so the timer never ticks while reading instructions.
      if (!shouldCreateServerSessionInInstructions({ isDemo: false, hasStoredResumableSession })) {
        examSessionEpochRef.current += 1;
        const normalizedTest = normalizeTestRecord(test);
        const sanitizedTest = sanitizeTestForCandidate(normalizedTest);
        activeExamTestRef.current = sanitizedTest;

        const initialStates: Record<string, QuestionState> = {};
        sanitizedTest.questions.forEach((q, idx) => {
          initialStates[q.id] = idx === 0 ? 'not_answered' : 'not_visited';
        });

        autoSubmitAttemptedRef.current = false;
        reconnectRetryAttemptedKeyRef.current = null;
        setExamSubmitError(null);
        setActiveExam({
          test: sanitizedTest,
          status: 'instructions',
          currentQuestionIndex: 0,
          answers: {},
          questionStates: initialStates,
          remainingSeconds: normalizedTest.durationMinutes * 60,
          lastAttemptResult: null,
          serverDeadlineMs: 0,
          startedAt: ''
        });
        setActiveSection('exam');
        return;
      }

      // Existing resumable session: recover authoritative server session & deadline without resetting the timer.
      try {
        const { test: serverSanitizedTest, session: serverSession } = await startOfficialExamViaApi(test.id, {
          expectedUid: uid
        });
        if (
          !isExamMutationStillValid({
            requestAuthEpoch,
            currentAuthEpoch: authEpochRef.current,
            requestUid: uid,
            currentAuthUid: auth.currentUser?.uid
          })
        ) {
          return;
        }

        examSessionEpochRef.current += 1;
        activeExamTestRef.current = serverSanitizedTest;
        const syncedSession = syncSessionWithServerMetadata(serverSanitizedTest, uid, serverSession);
        const remainingSecs = Math.max(0, Math.floor((serverSession.serverDeadlineMs - Date.now()) / 1000));

        autoSubmitAttemptedRef.current = false;
        reconnectRetryAttemptedKeyRef.current = null;
        setExamSubmitError(null);
        setActiveExam({
          test: serverSanitizedTest,
          status: 'instructions',
          currentQuestionIndex: syncedSession.currentQuestionIndex,
          answers: syncedSession.answers,
          questionStates: syncedSession.questionStates,
          remainingSeconds: remainingSecs,
          lastAttemptResult: null,
          serverDeadlineMs: serverSession.serverDeadlineMs,
          startedAt: serverSession.startedAt
        });
        setActiveSection('exam');
      } catch (error: unknown) {
        handleOfficialExamStartFailure(test.id, uid, requestAuthEpoch, error, 'banner');
      }
    } finally {
      if (startAttemptIdRef.current === myStartId) {
        isStartingExamRef.current = false;
      }
    }
  };

  const beginExamination = async (): Promise<void> => {
    const currentExam = activeExamRef.current;
    if (!currentExam.test) return;
    if (isStartingExamRef.current) return;
    const uid = getExamSessionUid(currentExam.test);

    if (isDemoTestRecord(currentExam.test)) {
      const session = initializeExamSession(currentExam.test, uid);
      const remainingSecs = Math.max(0, Math.floor((session.serverDeadlineMs - Date.now()) / 1000));
      autoSubmitAttemptedRef.current = false;
      reconnectRetryAttemptedKeyRef.current = null;
      setExamStartError(null);
      setExamSubmitError(null);

      setActiveExam(prev => ({
        ...prev,
        status: 'in_progress',
        answers: session.answers,
        questionStates: session.questionStates,
        currentQuestionIndex: session.currentQuestionIndex,
        serverDeadlineMs: session.serverDeadlineMs,
        startedAt: session.startedAt,
        remainingSeconds: remainingSecs
      }));
      return;
    }

    if (!uid || (lastAuthUidRef.current && uid !== lastAuthUidRef.current)) {
      const msg =
        'आधिकारिक परीक्षा शुरू करने के लिए कृपया साइन इन करें। (Please sign in before starting an official test.)';
      setExamStartError(msg);
      showActionBanner('info', msg);
      return;
    }

    if (officialExamServerStatus !== 'ready') {
      setExamStartError(OFFICIAL_EXAM_SERVICE_UNAVAILABLE_MESSAGE);
      showActionBanner('warning', OFFICIAL_EXAM_SERVICE_UNAVAILABLE_MESSAGE);
      return;
    }

    // Resumed session already holds an acknowledged server deadline — enter exam without duplicate /start or timer reset.
    if (
      !shouldCallStartApiOnBeginExam({
        isDemo: false,
        startedAt: currentExam.startedAt,
        serverDeadlineMs: currentExam.serverDeadlineMs
      })
    ) {
      const syncedSession = syncSessionWithServerMetadata(currentExam.test, uid, {
        sessionId: '',
        testId: currentExam.test.id,
        studentId: uid,
        startedAt: currentExam.startedAt,
        serverDeadlineMs: currentExam.serverDeadlineMs
      });
      const remainingSecs = Math.max(0, Math.floor((currentExam.serverDeadlineMs - Date.now()) / 1000));
      autoSubmitAttemptedRef.current = false;
      reconnectRetryAttemptedKeyRef.current = null;
      setExamStartError(null);
      setExamSubmitError(null);

      setActiveExam(prev => ({
        ...prev,
        status: 'in_progress',
        answers: syncedSession.answers,
        questionStates: syncedSession.questionStates,
        currentQuestionIndex: syncedSession.currentQuestionIndex,
        serverDeadlineMs: syncedSession.serverDeadlineMs,
        startedAt: syncedSession.startedAt,
        remainingSeconds: remainingSecs
      }));
      return;
    }

    // Fresh official attempt: create the authoritative server session ONLY upon acknowledged Start Examination click.
    const testId = currentExam.test.id;
    const requestAuthEpoch = authEpochRef.current;
    const requestExamSessionEpoch = examSessionEpochRef.current;
    const myStartId = ++startAttemptIdRef.current;
    isStartingExamRef.current = true;
    setIsStartingExam(true);
    setExamStartError(null);

    try {
      const { test: serverSanitizedTest, session: serverSession } = await startOfficialExamViaApi(
        testId,
        { expectedUid: uid }
      );
      if (
        !isExamMutationStillValid({
          requestAuthEpoch,
          currentAuthEpoch: authEpochRef.current,
          requestUid: uid,
          currentAuthUid: auth.currentUser?.uid,
          requestExamSessionEpoch,
          currentExamSessionEpoch: examSessionEpochRef.current
        })
      ) {
        return;
      }

      examSessionEpochRef.current += 1;
      activeExamTestRef.current = serverSanitizedTest;
      const syncedSession = syncSessionWithServerMetadata(serverSanitizedTest, uid, serverSession);
      const remainingSecs = Math.max(0, Math.floor((serverSession.serverDeadlineMs - Date.now()) / 1000));

      autoSubmitAttemptedRef.current = false;
      reconnectRetryAttemptedKeyRef.current = null;
      setExamStartError(null);
      setExamSubmitError(null);
      setActiveExam({
        test: serverSanitizedTest,
        status: 'in_progress',
        currentQuestionIndex: syncedSession.currentQuestionIndex,
        answers: syncedSession.answers,
        questionStates: syncedSession.questionStates,
        remainingSeconds: remainingSecs,
        lastAttemptResult: null,
        serverDeadlineMs: serverSession.serverDeadlineMs,
        startedAt: serverSession.startedAt
      });
    } catch (error: unknown) {
      handleOfficialExamStartFailure(testId, uid, requestAuthEpoch, error, 'instructions');
    } finally {
      if (startAttemptIdRef.current === myStartId) {
        isStartingExamRef.current = false;
        setIsStartingExam(false);
      }
    }
  };

  const selectAnswer = (questionId: string, option: StudentResponseKey) => {
    setActiveExam(prev => {
      if (
        prev.test &&
        shouldFreezeExamAnswers({
          status: prev.status,
          isDemo: isDemoTestRecord(prev.test),
          isSubmitting: isSubmittingRef.current,
          serverDeadlineMs: prev.serverDeadlineMs
        })
      ) {
        return prev;
      }
      const newAnswers = { ...prev.answers, [questionId]: option };
      const currentQState = prev.questionStates[questionId];
      const newQuestionStates = {
        ...prev.questionStates,
        [questionId]:
          currentQState === 'marked_for_review' || currentQState === 'answered_and_marked'
            ? ('answered_and_marked' as QuestionState)
            : ('answered' as QuestionState)
      };

      if (prev.test) {
        const uid = getExamSessionUid(prev.test);
        if (uid) {
          persistExamSession(prev.test.id, uid, {
            testId: prev.test.id,
            studentId: uid,
            startedAt: prev.startedAt,
            serverDeadlineMs: prev.serverDeadlineMs,
            currentQuestionIndex: prev.currentQuestionIndex,
            answers: newAnswers,
            questionStates: newQuestionStates,
            lastSavedAt: new Date().toISOString()
          });
        }
      }

      return {
        ...prev,
        answers: newAnswers,
        questionStates: newQuestionStates
      };
    });
  };

  const clearResponse = (questionId: string) => {
    setActiveExam(prev => {
      if (
        prev.test &&
        shouldFreezeExamAnswers({
          status: prev.status,
          isDemo: isDemoTestRecord(prev.test),
          isSubmitting: isSubmittingRef.current,
          serverDeadlineMs: prev.serverDeadlineMs
        })
      ) {
        return prev;
      }
      const newAnswers = { ...prev.answers };
      delete newAnswers[questionId];

      const currentQState = prev.questionStates[questionId];
      const newQuestionStates = {
        ...prev.questionStates,
        [questionId]:
          currentQState === 'answered_and_marked'
            ? ('marked_for_review' as QuestionState)
            : ('not_answered' as QuestionState)
      };

      if (prev.test) {
        const uid = getExamSessionUid(prev.test);
        if (uid) {
          persistExamSession(prev.test.id, uid, {
            testId: prev.test.id,
            studentId: uid,
            startedAt: prev.startedAt,
            serverDeadlineMs: prev.serverDeadlineMs,
            currentQuestionIndex: prev.currentQuestionIndex,
            answers: newAnswers,
            questionStates: newQuestionStates,
            lastSavedAt: new Date().toISOString()
          });
        }
      }

      return {
        ...prev,
        answers: newAnswers,
        questionStates: newQuestionStates
      };
    });
  };

  const markForReview = (questionId: string) => {
    setActiveExam(prev => {
      if (
        prev.test &&
        shouldFreezeExamAnswers({
          status: prev.status,
          isDemo: isDemoTestRecord(prev.test),
          isSubmitting: isSubmittingRef.current,
          serverDeadlineMs: prev.serverDeadlineMs
        })
      ) {
        return prev;
      }
      const hasAnswer = !!prev.answers[questionId];
      const newQuestionStates = {
        ...prev.questionStates,
        [questionId]: (hasAnswer ? 'answered_and_marked' : 'marked_for_review') as QuestionState
      };

      if (prev.test) {
        const uid = getExamSessionUid(prev.test);
        if (uid) {
          persistExamSession(prev.test.id, uid, {
            testId: prev.test.id,
            studentId: uid,
            startedAt: prev.startedAt,
            serverDeadlineMs: prev.serverDeadlineMs,
            currentQuestionIndex: prev.currentQuestionIndex,
            answers: prev.answers,
            questionStates: newQuestionStates,
            lastSavedAt: new Date().toISOString()
          });
        }
      }

      return {
        ...prev,
        questionStates: newQuestionStates
      };
    });
  };

  const jumpToQuestion = (index: number) => {
    if (!activeExam.test || index < 0 || index >= activeExam.test.questions.length) return;
    const targetQ = activeExam.test.questions[index];
    setActiveExam(prev => {
      const updatedStates = { ...prev.questionStates };
      if (updatedStates[targetQ.id] === 'not_visited') {
        updatedStates[targetQ.id] = 'not_answered';
      }

      if (prev.test) {
        const uid = getExamSessionUid(prev.test);
        if (uid) {
          persistExamSession(prev.test.id, uid, {
            testId: prev.test.id,
            studentId: uid,
            startedAt: prev.startedAt,
            serverDeadlineMs: prev.serverDeadlineMs,
            currentQuestionIndex: index,
            answers: prev.answers,
            questionStates: updatedStates,
            lastSavedAt: new Date().toISOString()
          });
        }
      }

      return {
        ...prev,
        currentQuestionIndex: index,
        questionStates: updatedStates
      };
    });
  };

  const saveAndNext = () => {
    if (!activeExam.test) return;
    const nextIdx = activeExam.currentQuestionIndex + 1;
    if (nextIdx < activeExam.test.questions.length) {
      jumpToQuestion(nextIdx);
    }
  };

  const previousQuestion = () => {
    if (!activeExam.test) return;
    const prevIdx = activeExam.currentQuestionIndex - 1;
    if (prevIdx >= 0) {
      jumpToQuestion(prevIdx);
    }
  };

  const submitTest = async (): Promise<boolean> => {
    if (isSubmittingRef.current) return false;
    const currentExam = activeExamRef.current;
    const activeTestRef = activeExamTestRef.current;
    if (!activeTestRef || !currentExam.test || currentExam.status !== 'in_progress') {
      return false;
    }

    const answersSnapshot = { ...currentExam.answers };
    const statesSnapshot = { ...currentExam.questionStates };
    const startedAtSnapshot = currentExam.startedAt;

    if (isDemoTestRecord(activeTestRef)) {
      const demoUid = getExamSessionUid(activeTestRef);
      const mySubmitId = ++submissionAttemptIdRef.current;
      isSubmittingRef.current = true;
      setIsSubmittingExam(true);
      setExamSubmitError(null);
      try {
        const fullDemoTest = activeTestRef as Test;
        const demoAttempt: TestAttempt = {
          ...evaluateTestAttempt({
            test: fullDemoTest,
            studentId: demoUid,
            studentName: 'Demo Preview Candidate',
            answers: answersSnapshot,
            questionStates: statesSnapshot,
            startedAt: startedAtSnapshot
          }),
          isDemo: true
        };
        clearExamSession(fullDemoTest.id, demoUid);
        setActiveExam(prev => ({
          ...prev,
          test: fullDemoTest,
          status: 'submitted',
          lastAttemptResult: demoAttempt,
          serverDeadlineMs: 0
        }));
        return true;
      } finally {
        if (submissionAttemptIdRef.current === mySubmitId) {
          isSubmittingRef.current = false;
          setIsSubmittingExam(false);
        }
      }
    }

    const uid = auth.currentUser?.uid || '';
    if (!uid || (lastAuthUidRef.current && uid !== lastAuthUidRef.current)) {
      const authErr: ExamSubmitErrorState = {
        message:
          'आपका लॉगिन सत्र समाप्त हो गया है। कृपया पुनः साइन इन करें — आपके सभी उत्तर स्थानीय रूप से सुरक्षित हैं। (Your sign-in session is missing or expired. Please sign in again; your local answers are preserved.)',
        code: 'auth_required',
        retryable: true,
        requiresReAuth: true
      };
      setExamSubmitError(authErr);
      showActionBanner('error', authErr.message);
      return false;
    }

    const requestAuthEpoch = authEpochRef.current;
    const requestExamEpoch = examSessionEpochRef.current;
    const mySubmitId = ++submissionAttemptIdRef.current;
    const isStillValidCommit = () =>
      isExamMutationStillValid({
        requestAuthEpoch,
        currentAuthEpoch: authEpochRef.current,
        requestUid: uid,
        currentAuthUid: auth.currentUser?.uid,
        requestExamSessionEpoch: requestExamEpoch,
        currentExamSessionEpoch: examSessionEpochRef.current
      });

    const applySubmittedOfficialResult = (params: {
      attemptResult: TestAttempt;
      reviewTest: Test;
      profileSummary?: {
        totalTestsAttempted: number;
        totalQuestionsSolved: number;
        averageAccuracy: number;
        lifetimePoints: number;
        currentDailyPoints: number;
        currentWeeklyPoints: number;
        currentMonthlyPoints?: number;
      };
    }) => {
      const { attemptResult, reviewTest, profileSummary } = params;
      clearExamSession(activeTestRef.id, uid);
      let resolvedMeanAccuracy = profileSummary?.averageAccuracy ?? 0;
      setCompletedAttempts(prev => {
        const nextAttempts = [
          attemptResult,
          ...prev.filter(a => a.testId !== attemptResult.testId && a.id !== attemptResult.id)
        ];
        if (nextAttempts.length > 0) {
          resolvedMeanAccuracy =
            Math.round(
              (nextAttempts.reduce((acc, a) => acc + (Number(a.accuracy) || 0), 0) /
                nextAttempts.length) *
                10
            ) / 10;
        }
        return nextAttempts;
      });

      invalidatePublicLeaderboardCache();
      globalRankFetchKeyRef.current = null;
      setIsCurrentUserInGlobalTop10(false);
      setPersonalGlobalRankStatus('loading');
      fetchLeaderboardPeriodEntries('global', {
        settings: platformSettingsRef.current,
        forceRefresh: true
      })
        .then(res => {
          if (!isStillValidCommit()) return;
          leaderboardLoadedKeyRef.current = `${uid}|${reloadCounter}`;
          latestLeaderboardDocsRef.current = res.rawDocs;
          const cutoffs = computeLeaderboardPeriodCutoffs(platformSettingsRef.current);
          const nextRankMap: Record<
            string,
            { globalRank: number; dailyPoints: number; weeklyPoints: number; monthlyPoints: number }
          > = {};
          for (const raw of res.rawDocs) {
            const norm = normalizeLeaderboardDocForPeriod(raw, cutoffs);
            const gRank = res.rankByStudentId[norm.studentId];
            if (gRank) {
              nextRankMap[norm.studentId] = {
                globalRank: gRank,
                dailyPoints: norm.dailyPoints,
                weeklyPoints: norm.weeklyPoints,
                monthlyPoints: norm.monthlyPoints
              };
            }
          }
          latestRankMapRef.current = nextRankMap;
          setGlobalLeaderboardState(res.entries);
          setLeaderboardPeriodComplete(prev => ({ ...prev, global: res.complete }));
          setLeaderboardPeriodStatus(prev => ({ ...prev, global: 'ready' }));
          setLeaderboardPeriodError(prev => ({ ...prev, global: null }));

          const standing = nextRankMap[uid];
          if (standing) {
            globalRankFetchKeyRef.current = `${uid}|${reloadCounter}|top10`;
            setIsCurrentUserInGlobalTop10(true);
            setPersonalGlobalRankStatus('ready');
            setStudentProfile(prev =>
              prev.uid === uid
                ? {
                    ...prev,
                    currentGlobalRank: standing.globalRank,
                    currentDailyPoints: standing.dailyPoints,
                    currentWeeklyPoints: standing.weeklyPoints,
                    currentMonthlyPoints: standing.monthlyPoints
                  }
                : prev
            );
          } else {
            const rankEpoch = ++personalRankEpochRef.current;
            setIsCurrentUserInGlobalTop10(false);
            fetchPersonalGlobalRankForUser(uid, { forceRefresh: true })
              .then(exactRank => {
                if (!isStillValidCommit() || personalRankEpochRef.current !== rankEpoch) return;
                setStudentProfile(prev =>
                  prev.uid === uid ? { ...prev, currentGlobalRank: exactRank ?? 0 } : prev
                );
                setPersonalGlobalRankStatus('ready');
              })
              .catch(() => {
                if (!isStillValidCommit() || personalRankEpochRef.current !== rankEpoch) return;
                setPersonalGlobalRankStatus('error');
              });
          }
        })
        .catch(() => {
          if (!isStillValidCommit()) return;
          setPersonalGlobalRankStatus('error');
        });
      (['daily', 'weekly', 'monthly'] as const).forEach(period => {
        if (leaderboardPeriodStatusRef.current[period] === 'ready' || leaderboardPeriodStatusRef.current[period] === 'loading') {
          void ensureLeaderboardPeriodLoaded(period, { forceRefresh: true });
        } else {
          setLeaderboardPeriodStatus(prev => ({ ...prev, [period]: 'idle' }));
        }
      });

      const pointsEarned = Math.round(attemptResult.obtainedMarks * 10);
      setStudentProfile(prev => {
        const newTotal = profileSummary?.totalTestsAttempted ?? prev.totalTestsAttempted + 1;
        const newPoints = profileSummary?.lifetimePoints ?? prev.lifetimePoints + pointsEarned;
        const newSolved =
          profileSummary?.totalQuestionsSolved ??
          prev.totalQuestionsSolved + (attemptResult.correctCount + attemptResult.wrongCount);
        const newDailyPoints =
          profileSummary?.currentDailyPoints ?? prev.currentDailyPoints + pointsEarned;
        const newWeeklyPoints =
          profileSummary?.currentWeeklyPoints ?? prev.currentWeeklyPoints + pointsEarned;
        const newMonthlyPoints =
          profileSummary?.currentMonthlyPoints ?? (prev.currentMonthlyPoints ?? 0) + pointsEarned;
        return {
          ...prev,
          totalTestsAttempted: newTotal,
          totalQuestionsSolved: newSolved,
          averageAccuracy: resolvedMeanAccuracy,
          lifetimePoints: newPoints,
          currentDailyPoints: newDailyPoints,
          currentWeeklyPoints: newWeeklyPoints,
          currentMonthlyPoints: newMonthlyPoints,
          recentTestActivity: [
            {
              testName: reviewTest.title,
              date: 'Just now',
              score: attemptResult.obtainedMarks,
              maxScore: attemptResult.maxMarks,
              accuracy: attemptResult.accuracy
            },
            ...prev.recentTestActivity.slice(0, 4)
          ]
        };
      });

      const rankNav = resolvePostSubmissionNavigation({
        isDemo: false,
        submitted: true,
        testId: attemptResult.testId,
        attemptId: attemptResult.id
      });
      examFullscreenController.exitIfEntered();
      setExamSubmitError(null);
      if (rankNav) {
        examSessionEpochRef.current += 1;
        activeExamTestRef.current = null;
        setActiveExam(createIdleActiveExamState());
        openTestRank(rankNav.target.testId, rankNav.target.attemptId);
        showActionBanner(
          'success',
          'आपकी परीक्षा सफलतापूर्वक सबमिट हो गई है! इस टेस्ट की लाइव रैंक दिखाई जा रही है — नीचे Scorecard बटन भी उपलब्ध है। (Assessment submitted! Showing your live standing for this test; Scorecard remains available below.)'
        );
      } else {
        activeExamTestRef.current = reviewTest;
        setActiveExam(prev => ({
          ...prev,
          test: reviewTest,
          status: 'submitted',
          lastAttemptResult: attemptResult,
          serverDeadlineMs: 0
        }));
      }
    };

    isSubmittingRef.current = true;
    setIsSubmittingExam(true);
    setExamSubmitError(null);
    try {
      const {
        attempt: attemptResult,
        reviewTest,
        profileSummary
      } = await submitOfficialExamViaApi(
        activeTestRef.id,
        {
          answers: answersSnapshot,
          questionStates: statesSnapshot
        },
        { expectedUid: uid }
      );

      if (!isStillValidCommit()) {
        return false;
      }

      applySubmittedOfficialResult({ attemptResult, reviewTest, profileSummary });
      return true;
    } catch (error: unknown) {
      if (!isStillValidCommit()) {
        return false;
      }

      const fallbackMessage =
        'परीक्षा सबमिट करने में अस्थायी समस्या हुई। आपके उत्तर सुरक्षित सहेजे गए हैं, कृपया पुनः प्रयास करें। (Unable to submit official assessment right now. Your answers remain saved locally; please retry.)';
      const recovery = resolveSubmitFailureRecovery(error, fallbackMessage);

      if (recovery.shouldMarkServerUnavailable) {
        lastReadyCheckRef.current = null;
        setOfficialExamServerStatus('unavailable');
        setAdminSdkConfigured(false);
      }

      // If server confirms submission was ALREADY recorded (e.g. response lost on disconnect or submitted in another tab),
      // reconcile authoritative result rather than trapping the student in the exam screen.
      if (recovery.shouldAttemptSubmittedReconciliation) {
        try {
          const recovered = await fetchOfficialExamReviewViaApi(activeTestRef.id, { expectedUid: uid });
          if (!isStillValidCommit()) return false;
          applySubmittedOfficialResult({
            attemptResult: recovered.attempt,
            reviewTest: recovered.test
          });
          showActionBanner(
            'info',
            'आपकी परीक्षा पहले ही सर्वर पर सफलतापूर्वक सबमिट हो चुकी है — आपका आधिकारिक परिणाम दिखाया जा रहा है। (Your attempt was already recorded on the server — displaying your official result.)'
          );
          return true;
        } catch {
          if (!isStillValidCommit()) return false;
          const recordedAttempt = await checkStudentAttempted(activeTestRef.id, uid).catch(() => null);
          if (!isStillValidCommit()) return false;
          if (recordedAttempt && recordedAttempt.studentId === uid) {
            clearExamSession(activeTestRef.id, uid);
            setCompletedAttempts(prev => [
              recordedAttempt,
              ...prev.filter(a => a.testId !== recordedAttempt.testId && a.id !== recordedAttempt.id)
            ]);
            examSessionEpochRef.current += 1;
            activeExamTestRef.current = null;
            examFullscreenController.exitIfEntered();
            setExamSubmitError(null);
            setActiveExam(createIdleActiveExamState());
            openTestRank(recordedAttempt.testId, recordedAttempt.id);
            showActionBanner(
              'info',
              'आपकी परीक्षा पहले ही सर्वर पर सबमिट हो चुकी है — आपकी लाइव रैंक और स्कोरकार्ड यहाँ उपलब्ध हैं। (Your attempt was already submitted; showing your live standing and scorecard.)'
            );
            return true;
          }
        }
      }

      // Preserve local draft answers on all retryable failures (disconnect, timeout, 401, 503, 5xx)
      setExamSubmitError({
        message: recovery.message,
        code: recovery.code,
        retryable: recovery.retryable,
        requiresReAuth: recovery.requiresReAuth
      });
      showActionBanner('error', recovery.message);
      return false;
    } finally {
      if (submissionAttemptIdRef.current === mySubmitId) {
        isSubmittingRef.current = false;
        setIsSubmittingExam(false);
      }
    }
  };

  const cancelExam = () => {
    const currentExam = activeExamRef.current;
    if (currentExam.test) {
      const uid = getExamSessionUid(currentExam.test);
      const isSubmittedOrDemo =
        isDemoTestRecord(currentExam.test) ||
        currentExam.status === 'submitted' ||
        currentExam.status === 'review';
      const hasExpiredDeadSession = examSubmitError?.code === 'deadline_expired';
      const hasNoDraftAnswers = Object.keys(currentExam.answers).length === 0;
      if (uid && (isSubmittedOrDemo || hasExpiredDeadSession || hasNoDraftAnswers)) {
        clearExamSession(currentExam.test.id, uid);
      }
    }
    examSessionEpochRef.current += 1;
    startAttemptIdRef.current += 1;
    isStartingExamRef.current = false;
    setIsStartingExam(false);
    setExamStartError(null);
    submissionAttemptIdRef.current += 1;
    isSubmittingRef.current = false;
    autoSubmitAttemptedRef.current = false;
    reconnectRetryAttemptedKeyRef.current = null;
    setIsSubmittingExam(false);
    setExamSubmitError(null);
    activeExamTestRef.current = null;
    examFullscreenController.exitIfEntered();
    setActiveExam(createIdleActiveExamState());
    setActiveSection('home');
  };

  // Track Esc/browser fullscreen exits and automatically exit exam-owned fullscreen
  // whenever the candidate leaves the active exam screen (route exit, submit, demo finish, logout, suspension).
  useEffect(() => {
    return examFullscreenController.attachListener();
  }, []);

  useEffect(() => {
    const keepFullscreen =
      activeSection === 'exam' &&
      (activeExam.status === 'in_progress' ||
        (activeExam.status === 'instructions' && isStartingExam));
    if (!keepFullscreen) {
      examFullscreenController.exitIfEntered();
    }
  }, [activeSection, activeExam.status, isStartingExam]);

  const startReview = () => {
    setActiveExam(prev => ({ ...prev, status: 'review' }));
  };

  const toggleBookmark = (question: Question | SanitizedExamQuestion) => {
    if (activeExam.test && isDemoTestRecord(activeExam.test)) {
      showActionBanner('info', `${DEMO_SCORE_NOTICE} (Bookmarks are disabled during Demo tests.)`);
      return;
    }
    const uid = auth.currentUser?.uid;
    if (!uid) {
      showActionBanner(
        'info',
        'बुकमार्क सहेजने के लिए कृपया साइन इन करें। (Please sign in to save bookmarks.)'
      );
      openAuthModal('login');
      return;
    }
    if (accountStatus === 'Suspended') {
      showActionBanner(
        'error',
        'निलंबित खाते में बुकमार्क उपलब्ध नहीं हैं। (Bookmarks are disabled while your account is suspended.)'
      );
      return;
    }
    if (verifiedRole === null) {
      showActionBanner(
        'info',
        'बुकमार्क उपयोग करने के लिए कृपया अपनी प्रोफ़ाइल पूर्ण करें। (Please complete your account profile setup before saving bookmarks.)'
      );
      return;
    }
    const isDuringActiveOfficialExam =
      Boolean(activeExam.test && !isDemoTestRecord(activeExam.test)) &&
      (activeExam.status === 'in_progress' || activeExam.status === 'instructions');

    let resolvedFullQuestion: Question;
    if (isDuringActiveOfficialExam) {
      // Never leak or persist answer keys/explanations while an official exam is active
      const { correctAnswer: _c, explanation: _e, ...sanitizedFields } = question as Question;
      resolvedFullQuestion = sanitizedFields as Question;
    } else {
      resolvedFullQuestion =
        (activeExamTestRef.current?.questions.find(q => q.id === question.id) as Question | undefined) ||
        questions.find(q => q.id === question.id) ||
        (question as Question);
    }

    const existingEntry = bookmarks.find(
      b => b.questionId === question.id && (!b.userId || b.userId === uid)
    );
    const savedDate = new Date().toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });

    if (existingEntry) {
      setBookmarks(prev => prev.filter(b => b.questionId !== question.id));
      const bookmarkDocId = `${uid}_${question.id}`;
      deleteDoc(doc(db, 'bookmarks', bookmarkDocId)).catch(err => {
        console.error('Bookmark delete error:', err);
        if (lastAuthUidRef.current !== uid) return;
        setBookmarks(prev =>
          prev.some(b => b.questionId === existingEntry.questionId) ? prev : [existingEntry, ...prev]
        );
        showActionBanner(
          'error',
          'बुकमार्क हटाने में त्रुटि हुई। (Failed to remove bookmark in Firestore.)'
        );
      });
    } else {
      const newEntry: BookmarkedQuestion = {
        userId: uid,
        questionId: resolvedFullQuestion.id,
        question: resolvedFullQuestion,
        savedDate
      };
      setBookmarks(prev => [newEntry, ...prev]);
      const bookmarkDocId = `${uid}_${resolvedFullQuestion.id}`;
      setDoc(
        doc(db, 'bookmarks', bookmarkDocId),
        stripUndefinedDeep({
          id: bookmarkDocId,
          userId: uid,
          questionId: resolvedFullQuestion.id,
          question: resolvedFullQuestion,
          savedDate
        })
      ).catch(err => {
        console.error('Bookmark save error:', err);
        if (lastAuthUidRef.current !== uid) return;
        setBookmarks(prev => prev.filter(b => b.questionId !== resolvedFullQuestion.id));
        showActionBanner(
          'error',
          'बुकमार्क सहेजने में त्रुटि हुई। (Failed to persist bookmark in Firestore.)'
        );
      });
    }
  };

  const isBookmarked = (questionId: string) => {
    const uid = firebaseUser?.uid;
    if (!uid || verifiedRole === null || accountStatus === 'Suspended') return false;
    return bookmarks.some(b => b.questionId === questionId && (!b.userId || b.userId === uid));
  };

  // Helper for dynamic actor identification
  const getActorName = (roleOverride?: 'Admin' | 'Teacher' | 'Student') => {
    const role =
      roleOverride ||
      (currentRole === 'admin' ? 'Admin' : currentRole === 'teacher' ? 'Teacher' : 'Student');
    if (firebaseUser?.displayName) {
      return `${firebaseUser.displayName} (${role})`;
    }
    if (firebaseUser?.email) {
      return `${firebaseUser.email} (${role})`;
    }
    return role === 'Admin'
      ? 'System Administrator'
      : role === 'Teacher'
      ? 'Faculty Educator'
      : 'Candidate Aspirant';
  };

  // Teacher / Admin Actions
  const hasApprovedEducatorAccess = () => {
    if (accountStatus === 'Suspended') return false;
    if (verifiedRole === 'admin' || isCurrentUserVerifiedRootOwner()) return true;
    return verifiedRole === 'teacher' && teacherStatus === 'Approved';
  };

  const addQuestion = async (q: Omit<Question, 'id'>): Promise<Question> => {
    const authorUid = auth.currentUser?.uid;
    if (!authorUid || !hasApprovedEducatorAccess()) {
      const msg = 'केवल सक्रिय और स्वीकृत शिक्षक या एडमिन ही प्रश्न जोड़ सकते हैं। (Approved Teacher or Admin authentication required.)';
      showActionBanner('error', msg);
      throw new Error(msg);
    }
    const { isValidMcqForPersistence, sanitizeQuestionForFirestore } = await import(
      '../lib/questionPersistence'
    );
    if (!isValidMcqForPersistence(q)) {
      const msg = 'कृपया प्रश्न, 4 वैध विकल्प (A–D, बिना Option E के) और सही उत्तर कुंजी (A–D) दर्ज करें। (Invalid MCQ options or missing answer key.)';
      showActionBanner('error', msg);
      throw new Error(msg);
    }
    if (q.marks !== undefined) {
      const marksCheck = validatePositiveMarks(q.marks);
      if (!marksCheck.valid) {
        showActionBanner('error', marksCheck.error!);
        throw new Error(marksCheck.error!);
      }
    }

    const authorName =
      firebaseUser?.displayName ||
      firebaseUser?.email ||
      (currentRole === 'admin' ? 'Administrator' : 'Faculty Educator');

    const newQ = sanitizeQuestionForFirestore(q, authorUid, authorName, {
      id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdBy: q.createdBy || authorUid,
      createdByName: q.createdByName || authorName
    });

    await setDoc(doc(db, 'questions', newQ.id), stripUndefinedDeep(newQ)).catch(err => {
      console.error('Add question error:', err);
      const errMsg = err instanceof Error ? err.message : 'Firestore write rejected';
      showActionBanner('error', `प्रश्न सहेजने में त्रुटि हुई: ${errMsg}`);
      throw new Error(`प्रश्न Firestore में सहेजा नहीं जा सका: ${errMsg}`);
    });

    setQuestions(prev => [newQ, ...prev]);
    addAuditLog({
      actor: getActorName(),
      actorRole: currentRole === 'admin' ? 'Admin' : 'Teacher',
      action: 'Added New Question',
      target: `${newQ.subject} - ${newQ.topic}`,
      status: 'Success'
    });
    return newQ;
  };

  const addBulkQuestions = async (newQuestions: Omit<Question, 'id'>[]) => {
    const authorUid = auth.currentUser?.uid;
    if (!authorUid || !hasApprovedEducatorAccess()) {
      const msg = 'केवल सक्रिय और स्वीकृत शिक्षक या एडमिन ही Question Bank में प्रश्न सहेज सकते हैं। (Please sign in with an approved Teacher or Admin account.)';
      showActionBanner('error', msg);
      throw new Error(msg);
    }

    const authorName =
      firebaseUser?.displayName ||
      firebaseUser?.email ||
      (currentRole === 'admin' ? 'Administrator' : 'Faculty Educator');

    const { prepareBulkQuestionsBatch } = await import('../lib/questionPersistence');
    const prepared = prepareBulkQuestionsBatch(
      newQuestions,
      questions,
      authorUid,
      authorName,
      Date.now()
    );

    const duplicates = prepared.duplicateIndexes.length;
    let failed = prepared.invalidIndexes.length;
    const errorMessages: string[] = [];

    if (prepared.invalidIndexes.length > 0) {
      errorMessages.push(`${prepared.invalidIndexes.length} प्रश्न 4-विकल्प (A–D) या उत्तर कुंजी मानक पर पूरे नहीं थे।`);
    }

    if (prepared.toPersist.length === 0) {
      return {
        added: 0,
        duplicates,
        failed,
        committedIndexes: [] as number[],
        errorMessages
      };
    }

    const results = await Promise.allSettled(
      prepared.toPersist.map(entry =>
        setDoc(doc(db, 'questions', entry.question.id), stripUndefinedDeep(entry.question))
      )
    );

    const committedQuestions: Question[] = [];
    const committedIndexes: number[] = [];

    results.forEach((res, idx) => {
      const entry = prepared.toPersist[idx];
      if (res.status === 'fulfilled') {
        committedQuestions.push(entry.question);
        committedIndexes.push(entry.originalIndex);
      } else {
        failed++;
        const reason = res.reason instanceof Error ? res.reason.message : String(res.reason || 'Firestore write failed');
        if (!errorMessages.includes(reason)) {
          errorMessages.push(reason);
        }
        console.error(`Bulk question write failed (${entry.question.id}):`, res.reason);
      }
    });

    if (committedQuestions.length > 0) {
      setQuestions(prev => [...committedQuestions, ...prev]);
      addAuditLog({
        actor: getActorName(),
        actorRole: currentRole === 'admin' ? 'Admin' : 'Teacher',
        action: `Bulk Imported ${committedQuestions.length} Questions`,
        target: `${committedQuestions.length} questions into Question Bank`,
        status: failed > 0 ? 'Warning' : 'Success'
      });
    }

    if (failed > 0 && committedQuestions.length === 0) {
      showActionBanner(
        'error',
        `प्रश्न Firestore में सहेजे नहीं जा सके (${errorMessages[0] || 'Permission or validation error'})।`
      );
    } else if (failed > 0) {
      showActionBanner(
        'warning',
        `${committedQuestions.length} प्रश्न सहेजे गए, लेकिन ${failed} प्रश्न विफल रहे (${errorMessages[0] || 'Error'})।`
      );
    }

    return {
      added: committedQuestions.length,
      duplicates,
      failed,
      committedIndexes,
      errorMessages
    };
  };

  const addQuestionsToTest = async (testId: string, newQs: Question[]) => {
    const callerUid = auth.currentUser?.uid;
    if (!callerUid) {
      const msg = 'टेस्ट में प्रश्न जोड़ने के लिए लॉगिन आवश्यक है। (Authentication required.)';
      showActionBanner('error', msg);
      throw new Error(msg);
    }

    const targetTest = tests.find(t => t.id === testId);
    const callerIsAdmin =
      verifiedRole === 'admin' || isCurrentUserVerifiedRootOwner();
    const authorName =
      firebaseUser?.displayName ||
      firebaseUser?.email ||
      (callerIsAdmin ? 'Administrator' : 'Faculty Educator');

    const { prepareAppendQuestionsToTest } = await import('../lib/questionPersistence');
    const prepared = prepareAppendQuestionsToTest({
      targetTest,
      incomingQuestions: newQs,
      callerUid,
      callerIsAdmin,
      authorName,
      nowMs: Date.now()
    });

    if (prepared.addedCount === 0) {
      return {
        added: 0,
        duplicates: prepared.duplicatesCount,
        skippedInvalid: prepared.skippedInvalidCount,
        totalQuestions: targetTest!.totalQuestions,
        maxMarks: targetTest!.maxMarks,
        newStatus: targetTest!.status,
        movedFromPublishedToPending: false,
        testTitle: targetTest!.title
      };
    }

    const updatedFullTest: Test = {
      ...targetTest!,
      ...prepared.statePatch
    } as Test;
    const { sanitizedTest, answerKeyDoc, candidateChunks, staleChunkIds } = splitTestForPrivateAnswerKeys(
      updatedFullTest,
      String(prepared.statePatch.submittedAt || new Date().toISOString())
    );

    const batch = writeBatch(db);
    batch.update(
      doc(db, 'tests', testId),
      stripUndefinedDeep({
        ...prepared.firestoreUpdatePayload,
        questions: sanitizedTest.questions,
        questionStorage: sanitizedTest.questionStorage,
        chunkCount: sanitizedTest.chunkCount,
        hasPrivateAnswerKeys: true
      }) as UpdateData<DocumentData>
    );
    batch.set(doc(db, 'testAnswerKeys', testId), stripUndefinedDeep(answerKeyDoc));
    for (const chunk of candidateChunks) {
      batch.set(
        doc(db, 'tests', testId, 'candidateChunks', chunk.chunkId),
        stripUndefinedDeep(chunk.doc)
      );
    }
    if (targetTest?.questionStorage === 'chunks' || (Number(targetTest?.chunkCount) || 0) > 0) {
      for (const staleId of staleChunkIds) {
        batch.delete(doc(db, 'tests', testId, 'candidateChunks', staleId));
      }
    }

    await batch.commit().catch(err => {
      console.error('Append questions to test error:', err);
      const errMsg = err instanceof Error ? err.message : 'Firestore update failed';
      showActionBanner('error', `टेस्ट में प्रश्न जोड़ने में त्रुटि हुई: ${errMsg}`);
      throw new Error(`टेस्ट Firestore में अपडेट नहीं हो सका: ${errMsg}`);
    });

    setTests(prev =>
      prev.map(t =>
        t.id === testId
          ? {
              ...t,
              ...prepared.statePatch,
              questionStorage: sanitizedTest.questionStorage,
              chunkCount: sanitizedTest.chunkCount,
              hasPrivateAnswerKeys: true
            }
          : t
      )
    );

    addAuditLog({
      actor: getActorName(),
      actorRole: callerIsAdmin ? 'Admin' : 'Teacher',
      action: prepared.movedFromPublishedToPending
        ? `Appended ${prepared.addedCount} Questions (Moved Published -> Pending Approval)`
        : `Appended ${prepared.addedCount} Questions to Test`,
      target: targetTest?.title || `Test ID: ${testId}`,
      status: 'Success'
    });

    return {
      added: prepared.addedCount,
      duplicates: prepared.duplicatesCount,
      skippedInvalid: prepared.skippedInvalidCount,
      totalQuestions: prepared.totalQuestions,
      maxMarks: prepared.maxMarks,
      newStatus: prepared.nextStatus,
      movedFromPublishedToPending: prepared.movedFromPublishedToPending,
      testTitle: targetTest?.title || testId
    };
  };

  const updateQuestion = async (id: string, updated: Partial<Question>): Promise<void> => {
    const isSysAdmin = verifiedRole === 'admin' || isCurrentUserVerifiedRootOwner();
    const actorRoleLabel = isSysAdmin ? 'Admin' : 'Teacher';
    const previousQuestion = questions.find(q => q.id === id);
    const currentUid = auth.currentUser?.uid;
    if (!hasApprovedEducatorAccess() || (previousQuestion && !isSysAdmin && previousQuestion.createdBy !== currentUid)) {
      const msg = 'Unauthorized: You can only modify questions you own as an approved Educator.';
      showActionBanner('error', msg);
      throw new Error(msg);
    }

    const mergedCandidate: Partial<Question> = {
      ...(previousQuestion || {}),
      ...updated,
      options: updated.options
        ? {
            ...(previousQuestion?.options || { A: '', B: '', C: '', D: '' }),
            ...updated.options
          }
        : previousQuestion?.options
    };
    const { isValidMcqForPersistence } = await import('../lib/questionPersistence');
    if (!isValidMcqForPersistence(mergedCandidate)) {
      const msg =
        'कृपया मान्य प्रश्न, 4 रिक्त-रहित विकल्प (A–D, बिना Option E के) और सही उत्तर (A–D) दर्ज करें। (Question requires valid statement, options A–D, and answer key.)';
      showActionBanner('error', msg);
      throw new Error(msg);
    }

    const cleanedPatch = stripUndefinedDeep({
      ...updated,
      ...(typeof updated.statement === 'string' ? { statement: updated.statement.trim() } : {}),
      ...(typeof updated.statementHindi === 'string' && updated.statementHindi.trim()
        ? { statementHindi: updated.statementHindi.trim() }
        : {}),
      ...(updated.options
        ? {
            options: {
              A: String(updated.options.A || '').trim(),
              B: String(updated.options.B || '').trim(),
              C: String(updated.options.C || '').trim(),
              D: String(updated.options.D || '').trim()
            }
          }
        : {})
    });
    if (updated.marks !== undefined) {
      const marksCheck = validatePositiveMarks(updated.marks);
      if (!marksCheck.valid || marksCheck.value === undefined) {
        showActionBanner('error', marksCheck.error || 'Marks must be a positive number.');
        throw new Error(marksCheck.error || 'Marks must be a positive number.');
      }
      cleanedPatch.marks = marksCheck.value;
    }

    if (auth.currentUser) {
      await updateDoc(doc(db, 'questions', id), cleanedPatch).catch(err => {
        console.error('Update question error:', err);
        const detail = err instanceof Error ? err.message : 'Firestore write rejected';
        const msg = `प्रश्न अपडेट करने में त्रुटि हुई: ${detail}`;
        showActionBanner('error', msg);
        throw new Error(msg);
      });
    }

    setQuestions(prev => prev.map(q => (q.id === id ? { ...q, ...cleanedPatch } : q)));
    addAuditLog({
      actor: getActorName(),
      actorRole: actorRoleLabel,
      action: 'Updated Question Content',
      target: `Question ID: ${id}`,
      status: 'Success'
    });
  };

  const deleteQuestion = async (id: string): Promise<void> => {
    const isSysAdmin = verifiedRole === 'admin' || isCurrentUserVerifiedRootOwner();
    const actorRoleLabel = isSysAdmin ? 'Admin' : 'Teacher';
    const previousQuestion = questions.find(q => q.id === id) || null;
    const currentUid = auth.currentUser?.uid;
    if (!hasApprovedEducatorAccess() || (previousQuestion && !isSysAdmin && previousQuestion.createdBy !== currentUid)) {
      const msg = 'Unauthorized: You can only delete questions you own as an approved Educator.';
      showActionBanner('error', msg);
      throw new Error(msg);
    }

    if (auth.currentUser) {
      await deleteDoc(doc(db, 'questions', id)).catch(err => {
        console.error('Delete question error:', err);
        const msg = 'प्रश्न हटाने में त्रुटि हुई। (Failed to delete question from Firestore.)';
        showActionBanner('error', msg);
        throw new Error(msg);
      });
    }

    setQuestions(prev => prev.filter(q => q.id !== id));
    addAuditLog({
      actor: getActorName(),
      actorRole: actorRoleLabel,
      action: 'Deleted Question from Bank',
      target: `Question ID: ${id}`,
      status: 'Warning'
    });
  };

  const createTest = async (
    testData: Omit<Test, 'id' | 'createdAt' | 'status'> & { status?: TestStatus }
  ): Promise<Test> => {
    if (!hasApprovedEducatorAccess()) {
      const msg = 'केवल सक्रिय और स्वीकृत शिक्षक या एडमिन ही टेस्ट बना सकते हैं। (Approved Teacher or Admin role required.)';
      showActionBanner('error', msg);
      throw new Error(msg);
    }

    const trimmedTitle = String(testData.title || '').trim();
    if (!trimmedTitle) {
      const msg = 'कृपया टेस्ट का शीर्षक दर्ज करें। (Test title is required.)';
      showActionBanner('error', msg);
      throw new Error(msg);
    }

    const durationMinutes = Number(testData.durationMinutes);
    if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
      const msg = 'कृपया टेस्ट की अवधि (duration) 0 मिनट से अधिक रखें। (Duration must be greater than 0 minutes.)';
      showActionBanner('error', msg);
      throw new Error(msg);
    }

    if (testData.negativeMarkingEnabled && (!Number.isFinite(Number(testData.negativeMarks)) || Number(testData.negativeMarks) < 0)) {
      const msg = 'ऋणात्मक अंकन (negative marks) शून्य या सकारात्मक होना चाहिए।';
      showActionBanner('error', msg);
      throw new Error(msg);
    }

    const rawQuestions = Array.isArray(testData.questions) ? testData.questions : [];
    if (rawQuestions.length === 0) {
      const msg = 'खाली प्रश्न-पत्र सहेजा नहीं जा सकता। कृपया कम से कम 1 वैध प्रश्न जोड़ें। (At least 1 valid MCQ is required; empty papers cannot be saved.)';
      showActionBanner('error', msg);
      throw new Error(msg);
    }
    if (rawQuestions.length > MAX_TOTAL_TEST_QUESTIONS) {
      const msg = `एक टेस्ट में अधिकतम ${MAX_TOTAL_TEST_QUESTIONS} प्रश्न ही जोड़े जा सकते हैं। (Maximum ${MAX_TOTAL_TEST_QUESTIONS} questions per assessment.)`;
      showActionBanner('error', msg);
      throw new Error(msg);
    }

    const { isValidMcqForPersistence, sanitizeQuestionForFirestore } = await import(
      '../lib/questionPersistence'
    );
    const seenQIds = new Set<string>();
    for (const q of rawQuestions) {
      if (!isValidMcqForPersistence(q)) {
        const msg = 'टेस्ट के सभी प्रश्नों में 4 वैध विकल्प (A–D, बिना Option E के) और उत्तर कुंजी होनी आवश्यक है।';
        showActionBanner('error', msg);
        throw new Error(msg);
      }
      if (q.marks !== undefined) {
        const mCheck = validatePositiveMarks(q.marks);
        if (!mCheck.valid) {
          showActionBanner('error', mCheck.error!);
          throw new Error(mCheck.error!);
        }
      }
      if (q.id && seenQIds.has(q.id)) {
        const msg = 'टेस्ट में डुप्लिकेट प्रश्न आईडी मौजूद हैं। (Duplicate questions are not allowed.)';
        showActionBanner('error', msg);
        throw new Error(msg);
      }
      if (q.id) seenQIds.add(q.id);
    }

    const creatorName = firebaseUser?.displayName || (verifiedRole === 'admin' ? 'Administrator' : 'Educator');
    const creatorUid = auth.currentUser?.uid || 'Faculty Educator';
    const isSysAdmin = verifiedRole === 'admin' || isCurrentUserVerifiedRootOwner();

    // Mandatory Rule: Teacher submissions MUST start in 'Pending Approval' (or preserved as 'Draft' if drafted).
    // Only an Admin creating a test directly in the Admin Panel can publish directly when requested.
    const requestedDraft = testData.status === 'Draft';
    const willPublishDirectly = isSysAdmin && testData.status === 'Published';
    const initialStatus: TestStatus = willPublishDirectly
      ? 'Published'
      : requestedDraft
      ? 'Draft'
      : 'Pending Approval';
    const initialApprovalStatus: 'Pending' | 'Approved' = willPublishDirectly ? 'Approved' : 'Pending';
    const nowIso = new Date().toISOString();

    const sanitizedQuestions = rawQuestions.map((q, idx) =>
      sanitizeQuestionForFirestore(q, creatorUid, creatorName, {
        id: q.id || `q-test-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        createdBy: q.createdBy || creatorUid,
        createdByName: q.createdByName || creatorName
      })
    );

    // Enforce fixed official marking scheme (+1 per correct, -0.33 per wrong, Option E/blank = 0)
    // on all NEW official assessments (inline, chunked, and private answer keys).
    // Existing published papers, sessions, old draft edits, and grade history remain untouched.
    const fixedScheme = applyOfficialFixedMarkingScheme(sanitizedQuestions);

    const newTest: Test = stripUndefinedDeep({
      ...testData,
      title: trimmedTitle,
      durationMinutes,
      questions: fixedScheme.questions,
      totalQuestions: fixedScheme.totalQuestions,
      maxMarks: fixedScheme.maxMarks,
      marksPerCorrect: fixedScheme.marksPerCorrect,
      negativeMarkingEnabled: fixedScheme.negativeMarkingEnabled,
      negativeMarks: fixedScheme.negativeMarks,
      id: `test-${Date.now()}`,
      createdAt: nowIso,
      submittedAt: nowIso,
      status: initialStatus,
      approvalStatus: initialApprovalStatus,
      createdBy: creatorUid,
      teacherName: creatorName,
      hasPrivateAnswerKeys: true,
      ...(willPublishDirectly
        ? {
            approvedBy: creatorUid,
            approvedByName: creatorName,
            approvedAt: nowIso
          }
        : {})
    });

    const { sanitizedTest, answerKeyDoc, candidateChunks } = splitTestForPrivateAnswerKeys(newTest, nowIso);
    const createdLocalTest: Test = {
      ...newTest,
      questionStorage: sanitizedTest.questionStorage,
      chunkCount: sanitizedTest.chunkCount
    };

    if (auth.currentUser) {
      try {
        const batch = writeBatch(db);
        batch.set(doc(db, 'tests', newTest.id), stripUndefinedDeep(sanitizedTest));
        batch.set(doc(db, 'testAnswerKeys', newTest.id), stripUndefinedDeep(answerKeyDoc));
        for (const chunk of candidateChunks) {
          batch.set(
            doc(db, 'tests', newTest.id, 'candidateChunks', chunk.chunkId),
            stripUndefinedDeep(chunk.doc)
          );
        }
        await batch.commit();
      } catch (err) {
        console.error('Create test error:', err);
        const detail = err instanceof Error ? err.message : 'Firestore write rejected';
        const errMsg = `टेस्ट Firestore में सहेजा नहीं जा सका (${detail})।`;
        showActionBanner('error', errMsg);
        throw new Error(errMsg);
      }
    }

    setTests(prev => [createdLocalTest, ...prev]);
    addAuditLog({
      actor: getActorName(),
      actorRole: isSysAdmin ? 'Admin' : 'Teacher',
      action: willPublishDirectly
        ? 'Created & Published Test'
        : requestedDraft
        ? 'Saved Assessment Draft'
        : 'Submitted Assessment for Admin Approval',
      target: trimmedTitle,
      status: 'Success'
    });
    return createdLocalTest;
  };

  const approveTest = async (testId: string): Promise<void> => {
    const isSysAdmin = verifiedRole === 'admin' || isCurrentUserVerifiedRootOwner();
    if (!isSysAdmin) {
      const msg = 'Access Denied: Only authenticated administrators can approve and publish assessments.';
      showActionBanner('error', msg);
      throw new Error(msg);
    }
    const adminUid = auth.currentUser?.uid || 'admin-root';
    const adminName = firebaseUser?.displayName || 'Institutional Administrator';
    const approvedTimestamp = new Date().toISOString();
    const previousTest = tests.find(t => t.id === testId);
    const testTitle = previousTest?.title || testId;

    if (!auth.currentUser) {
      if (!previousTest) throw new Error('Assessment not found.');
      const plan = prepareTestForApprovalAndPublish({
        rawTest: previousTest,
        effectiveQuestions: previousTest.questions || [],
        rawKeyDoc: undefined,
        adminUid,
        adminName,
        approvedTimestamp
      });
      setTests(prev => prev.map(t => (t.id === testId ? { ...t, ...plan.statePatch } : t)));
      addAuditLog({
        actor: adminName,
        actorRole: 'Admin',
        action: 'Approved & Published Assessment',
        target: testTitle,
        status: 'Success'
      });
      return;
    }

    try {
      const [freshTestSnap, freshKeysSnap] = await Promise.all([
        getDocFromServer(doc(db, 'tests', testId)),
        getDocFromServer(doc(db, 'testAnswerKeys', testId))
      ]);
      const rawTest: Test | undefined = freshTestSnap.exists()
        ? ({ id: freshTestSnap.id, ...freshTestSnap.data() } as Test)
        : undefined;
      if (!rawTest) {
        throw new Error('Assessment document not found.');
      }

      const rawInlineQuestions = Array.isArray(rawTest.questions) ? rawTest.questions : [];
      const needsChunkLoad =
        rawTest.questionStorage === 'chunks' ||
        (rawInlineQuestions.length === 0 && Number(rawTest.totalQuestions) > 0);
      const chunkQuestions = needsChunkLoad
        ? await fetchTestCandidateChunks(testId, { allowCacheFallback: false })
        : [];
      const effectiveQuestions = rawInlineQuestions.length > 0 ? rawInlineQuestions : chunkQuestions;

      const rawKeyDoc: TestAnswerKeyDoc | null = freshKeysSnap.exists()
        ? (freshKeysSnap.data() as TestAnswerKeyDoc)
        : null;

      const plan = prepareTestForApprovalAndPublish({
        rawTest,
        effectiveQuestions,
        rawKeyDoc,
        adminUid,
        adminName,
        approvedTimestamp
      });

      const batch = writeBatch(db);
      if (plan.answerKeyWrite) {
        batch.set(doc(db, 'testAnswerKeys', testId), stripUndefinedDeep(plan.answerKeyWrite));
      }
      for (const chunk of plan.chunkWrites) {
        batch.set(
          doc(db, 'tests', testId, 'candidateChunks', chunk.chunkId),
          stripUndefinedDeep(chunk.doc)
        );
      }
      for (const staleId of plan.staleChunkIds) {
        batch.delete(doc(db, 'tests', testId, 'candidateChunks', staleId));
      }
      batch.update(
        doc(db, 'tests', testId),
        stripUndefinedDeep(plan.firestoreTestUpdate) as UpdateData<DocumentData>
      );

      await batch.commit();

      setTests(prev =>
        prev.map(t => (t.id === testId ? { ...t, ...plan.statePatch } : t))
      );
      addAuditLog({
        actor: adminName,
        actorRole: 'Admin',
        action: plan.migratedLegacyKeys
          ? 'Approved, Migrated Answer Keys & Published Assessment'
          : 'Approved & Published Assessment',
        target: rawTest.title || testTitle,
        status: 'Success'
      });
    } catch (err) {
      console.error('Approve test error:', err);
      const msg =
        err instanceof Error && err.message.trim()
          ? err.message
          : 'टेस्ट स्वीकृत (Approve) करने में त्रुटि हुई।';
      showActionBanner('error', msg);
      throw err instanceof Error ? err : new Error(msg);
    }
  };

  const rejectTest = async (testId: string, reason?: string): Promise<void> => {
    const isSysAdmin = verifiedRole === 'admin' || isCurrentUserVerifiedRootOwner();
    if (!isSysAdmin) {
      const msg = 'Access Denied: Only authenticated administrators can moderate assessments.';
      showActionBanner('error', msg);
      throw new Error(msg);
    }
    const adminUid = auth.currentUser?.uid || 'admin-root';
    const adminName = firebaseUser?.displayName || 'Institutional Administrator';
    const rejectedTimestamp = new Date().toISOString();
    const finalReason = reason?.trim() || 'Did not meet institutional quality standards.';
    const previousTest = tests.find(t => t.id === testId);
    const testTitle = previousTest?.title || testId;

    if (auth.currentUser) {
      await updateDoc(doc(db, 'tests', testId), {
        status: 'Rejected',
        approvalStatus: 'Rejected',
        rejectedBy: adminUid,
        rejectedByName: adminName,
        rejectedAt: rejectedTimestamp,
        rejectionReason: finalReason
      }).catch(err => {
        console.error('Reject test error:', err);
        const detail = err instanceof Error ? err.message : 'Firestore error';
        const msg = `टेस्ट अस्वीकार करने में त्रुटि हुई: ${detail}`;
        showActionBanner('error', msg);
        throw new Error(msg);
      });
    }

    setTests(prev =>
      prev.map(t =>
        t.id === testId
          ? {
              ...t,
              status: 'Rejected' as const,
              approvalStatus: 'Rejected' as const,
              rejectedBy: adminUid,
              rejectedByName: adminName,
              rejectedAt: rejectedTimestamp,
              rejectionReason: finalReason
            }
          : t
      )
    );
    addAuditLog({
      actor: adminName,
      actorRole: 'Admin',
      action: `Rejected Assessment: ${finalReason}`,
      target: testTitle,
      status: 'Warning'
    });
  };

  const publishTest = async (testId: string): Promise<void> => {
    await approveTest(testId);
  };

  const unpublishTest = async (testId: string): Promise<void> => {
    const isSysAdmin = verifiedRole === 'admin' || isCurrentUserVerifiedRootOwner();
    if (!isSysAdmin) {
      const msg = 'Access Denied: Only authenticated administrators can unpublish assessments.';
      showActionBanner('error', msg);
      throw new Error(msg);
    }
    const previousTest = tests.find(t => t.id === testId);
    const testTitle = previousTest?.title || testId;

    if (auth.currentUser) {
      await updateDoc(doc(db, 'tests', testId), { status: 'Draft' }).catch(err => {
        console.error('Unpublish test error:', err);
        const detail = err instanceof Error ? err.message : 'Firestore error';
        const msg = `टेस्ट अनपब्लिश करने में त्रुटि हुई: ${detail}`;
        showActionBanner('error', msg);
        throw new Error(msg);
      });
    }

    setTests(prev => prev.map(t => (t.id === testId ? { ...t, status: 'Draft' as const } : t)));
    addAuditLog({
      actor: getActorName('Admin'),
      actorRole: 'Admin',
      action: 'Unpublished Assessment to Draft',
      target: testTitle,
      status: 'Notice'
    });
  };

  const scheduleTest = async (testId: string, startDate: string, endDate: string): Promise<void> => {
    const isSysAdmin = verifiedRole === 'admin' || isCurrentUserVerifiedRootOwner();
    if (!isSysAdmin) {
      const msg = 'Access Denied: Only authenticated administrators can schedule assessments.';
      showActionBanner('error', msg);
      throw new Error(msg);
    }
    const previousTest = tests.find(t => t.id === testId);
    const testTitle = previousTest?.title || testId;
    const schedulePlan = prepareScheduleTestUpdate({
      test: previousTest,
      startDate,
      endDate
    });

    if (auth.currentUser) {
      await updateDoc(doc(db, 'tests', testId), {
        status: schedulePlan.nextStatus,
        approvalStatus: 'Approved',
        startDate: schedulePlan.startDate,
        endDate: schedulePlan.endDate
      }).catch(err => {
        console.error('Schedule test error:', err);
        const detail = err instanceof Error ? err.message : 'Firestore error';
        const msg = `टेस्ट शेड्यूल करने में त्रुटि हुई: ${detail}`;
        showActionBanner('error', msg);
        throw new Error(msg);
      });
    }

    setTests(prev =>
      prev.map(t =>
        t.id === testId
          ? {
              ...t,
              status: schedulePlan.nextStatus,
              approvalStatus: 'Approved',
              startDate: schedulePlan.startDate,
              endDate: schedulePlan.endDate
            }
          : t
      )
    );
    addAuditLog({
      actor: getActorName('Admin'),
      actorRole: 'Admin',
      action: `Scheduled Live Window (${schedulePlan.startDate} to ${schedulePlan.endDate})`,
      target: testTitle,
      status: 'Success'
    });
  };

  const archiveTest = async (testId: string): Promise<void> => {
    const isSysAdmin = verifiedRole === 'admin' || isCurrentUserVerifiedRootOwner();
    if (!isSysAdmin) {
      const msg = 'Access Denied: Only authenticated administrators can archive assessments.';
      showActionBanner('error', msg);
      throw new Error(msg);
    }
    const previousTest = tests.find(t => t.id === testId);
    const testTitle = previousTest?.title || testId;

    if (auth.currentUser) {
      await updateDoc(doc(db, 'tests', testId), { status: 'Archived' }).catch(err => {
        console.error('Archive test error:', err);
        const detail = err instanceof Error ? err.message : 'Firestore error';
        const msg = `टेस्ट आर्काइव करने में त्रुटि हुई: ${detail}`;
        showActionBanner('error', msg);
        throw new Error(msg);
      });
    }

    setTests(prev => prev.map(t => (t.id === testId ? { ...t, status: 'Archived' as const } : t)));
    addAuditLog({
      actor: getActorName('Admin'),
      actorRole: 'Admin',
      action: 'Archived Assessment from Catalog',
      target: testTitle,
      status: 'Warning'
    });
  };

  const updateTest = async (testId: string, updatedData: Partial<Test>) => {
    const existingTest = tests.find(t => t.id === testId);
    if (!existingTest) throw new Error('Test not found');

    const currentUserUid = auth.currentUser?.uid;
    const isOwner = currentUserUid && existingTest.createdBy === currentUserUid;
    const isSysAdmin = verifiedRole === 'admin' || isCurrentUserVerifiedRootOwner();

    if (!isOwner && !isSysAdmin) {
      throw new Error('Unauthorized: You can only edit tests you created.');
    }

    if (updatedData.durationMinutes !== undefined) {
      const dur = Number(updatedData.durationMinutes);
      if (!Number.isFinite(dur) || dur <= 0) {
        throw new Error('Duration must be greater than 0 minutes.');
      }
    }

    const baseQuestionsForSplit = Array.isArray(updatedData.questions)
      ? updatedData.questions
      : existingTest.questions || [];

    if (
      updatedData.questions !== undefined &&
      updatedData.questions.length === 0
    ) {
      throw new Error('Cannot save an empty paper with 0 questions.');
    }

    if (
      updatedData.questions === undefined &&
      (!existingTest.hasPrivateAnswerKeys || baseQuestionsForSplit.length === 0) &&
      (Number(existingTest.totalQuestions) > 0 || existingTest.questionStorage === 'chunks') &&
      baseQuestionsForSplit.length === 0
    ) {
      throw new Error('Test questions are not hydrated yet; reload before saving updates.');
    }

    let normalizedQuestionsUpdate: Question[] | undefined;
    if (Array.isArray(updatedData.questions)) {
      if (updatedData.questions.length > MAX_TOTAL_TEST_QUESTIONS) {
        throw new Error(`Maximum ${MAX_TOTAL_TEST_QUESTIONS} questions allowed per assessment.`);
      }
      const { isValidMcqForPersistence, sanitizeQuestionForFirestore } = await import(
        '../lib/questionPersistence'
      );
      for (const q of updatedData.questions) {
        if (!isValidMcqForPersistence(q)) {
          throw new Error('All questions require valid statement, options A–D (no Option E), and answer key A–D.');
        }
      }
      normalizedQuestionsUpdate = updatedData.questions.map(q =>
        sanitizeQuestionForFirestore(
          q,
          q.createdBy || existingTest.createdBy,
          q.createdByName || existingTest.teacherName || 'Educator',
          {
            testId: existingTest.id
          }
        )
      );
    }

    // Preserve 'Draft' when teacher updates an unsubmitted Draft; otherwise reset to Pending Approval.
    let newStatus: TestStatus = isSysAdmin
      ? updatedData.status || existingTest.status
      : existingTest.status === 'Draft' && updatedData.status !== 'Pending Approval'
      ? 'Draft'
      : 'Pending Approval';
    let newApprovalStatus: 'Pending' | 'Approved' | 'Rejected' = isSysAdmin
      ? updatedData.approvalStatus || existingTest.approvalStatus || 'Approved'
      : 'Pending';

    const sanitized: Partial<Test> = stripUndefinedDeep({
      ...updatedData,
      ...(normalizedQuestionsUpdate
        ? {
            questions: normalizedQuestionsUpdate,
            totalQuestions: normalizedQuestionsUpdate.length,
            maxMarks: calculateTestTotalMarks(normalizedQuestionsUpdate),
            marksPerCorrect: summarizeTestMarkingScheme(
              normalizedQuestionsUpdate,
              existingTest.marksPerCorrect || DEFAULT_QUESTION_MARKS
            ).minMark
          }
        : {}),
      status: newStatus,
      approvalStatus: newApprovalStatus,
      createdBy: existingTest.createdBy // Protected: ownership cannot be transferred!
    });

    const firestorePayload: Record<string, unknown> = {
      ...sanitized,
      ...(!isSysAdmin ? { approvedBy: null, approvedByName: null, approvedAt: null } : {})
    };

    let nextStorageMeta: { questionStorage?: 'inline' | 'chunks'; chunkCount?: number } = {};
    if (auth.currentUser) {
      const existingHasInline = (existingTest.questions || []).some(q => {
        const rec = q as unknown as Record<string, unknown>;
        return 'correctAnswer' in rec || 'explanation' in rec;
      });
      if (normalizedQuestionsUpdate || !existingTest.hasPrivateAnswerKeys || existingHasInline) {
        const mergedFullTest: Test = {
          ...existingTest,
          ...sanitized,
          questions: normalizedQuestionsUpdate || existingTest.questions || []
        } as Test;
        const missingExistingKey = (mergedFullTest.questions || []).find(q => {
          const k = typeof q?.correctAnswer === 'string' ? q.correctAnswer.trim().toUpperCase() : '';
          return k !== 'A' && k !== 'B' && k !== 'C' && k !== 'D';
        });
        if (missingExistingKey) {
          throw new Error(
            'Cannot update test: private answer keys for existing questions are not loaded. Reload before saving.'
          );
        }
        const { sanitizedTest, answerKeyDoc, candidateChunks, staleChunkIds } =
          splitTestForPrivateAnswerKeys(mergedFullTest);
        nextStorageMeta = {
          questionStorage: sanitizedTest.questionStorage,
          chunkCount: sanitizedTest.chunkCount
        };
        const batch = writeBatch(db);
        batch.update(
          doc(db, 'tests', testId),
          stripUndefinedDeep({
            ...firestorePayload,
            questions: sanitizedTest.questions,
            questionStorage: sanitizedTest.questionStorage,
            chunkCount: sanitizedTest.chunkCount,
            totalQuestions: sanitizedTest.totalQuestions,
            maxMarks: sanitizedTest.maxMarks,
            marksPerCorrect: sanitizedTest.marksPerCorrect,
            hasPrivateAnswerKeys: true
          }) as UpdateData<DocumentData>
        );
        batch.set(doc(db, 'testAnswerKeys', testId), stripUndefinedDeep(answerKeyDoc));
        for (const chunk of candidateChunks) {
          batch.set(
            doc(db, 'tests', testId, 'candidateChunks', chunk.chunkId),
            stripUndefinedDeep(chunk.doc)
          );
        }
        if (existingTest.questionStorage === 'chunks' || (Number(existingTest.chunkCount) || 0) > 0) {
          for (const staleId of staleChunkIds) {
            batch.delete(doc(db, 'tests', testId, 'candidateChunks', staleId));
          }
        }
        await batch.commit().catch(err => {
          showActionBanner('error', 'टेस्ट अपडेट करने में त्रुटि हुई।');
          handleFirestoreError(err, OperationType.UPDATE, 'tests');
        });
      } else {
        await updateDoc(doc(db, 'tests', testId), firestorePayload as UpdateData<DocumentData>).catch(err => {
          showActionBanner('error', 'टेस्ट अपडेट करने में त्रुटि हुई।');
          handleFirestoreError(err, OperationType.UPDATE, 'tests');
        });
      }
    }

    setTests(prev =>
      prev.map(t =>
        t.id === testId
          ? {
              ...t,
              ...sanitized,
              ...nextStorageMeta,
              ...(normalizedQuestionsUpdate ? { hasPrivateAnswerKeys: true } : {}),
              ...(!isSysAdmin ? { approvedBy: undefined, approvedByName: undefined, approvedAt: undefined } : {})
            }
          : t
      )
    );

    addAuditLog({
      actor: getActorName(),
      actorRole: isSysAdmin ? 'Admin' : 'Teacher',
      action: `Updated Test: ${existingTest.title} (Status: ${newStatus})`,
      target: existingTest.title,
      status: 'Success'
    });
  };

  const updateDraftTest = async (params: {
    testId: string;
    targetStatus: DraftEditTargetStatus;
    draftPayload: DraftUpdatePayload;
    expectedConcurrency?: DraftConcurrencyToken | null;
  }): Promise<Test> => {
    if (!hasApprovedEducatorAccess()) {
      const msg = 'केवल सक्रिय और स्वीकृत शिक्षक या एडमिन ही ड्राफ्ट अपडेट या जमा कर सकते हैं। (Approved Teacher or Admin role required.)';
      showActionBanner('error', msg);
      throw new DraftEditError('UNAUTHORIZED', msg);
    }

    const currentUser = auth.currentUser;
    if (!currentUser?.uid) {
      const msg = 'Authentication required: कृपया ड्राफ्ट सहेजने या भेजने के लिए साइन इन करें।';
      showActionBanner('error', msg);
      throw new DraftEditError('UNAUTHENTICATED', msg);
    }

    const actorName = firebaseUser?.displayName || (verifiedRole === 'admin' ? 'Administrator' : 'Faculty Educator');

    try {
      const txResult = await executeTransactionalDraftUpdate({
        testId: params.testId,
        callerUid: currentUser.uid,
        callerName: actorName,
        targetStatus: params.targetStatus,
        draftPayload: params.draftPayload,
        expectedConcurrency: params.expectedConcurrency ?? null,
        store: {
          runTransaction: fn =>
            runTransaction(db, async firestoreTx => {
              return fn({
                getTest: async id => {
                  const snap = await firestoreTx.get(doc(db, 'tests', id));
                  if (!snap.exists()) return null;
                  const raw = { ...(snap.data() as Test), id: snap.id };
                  return normalizeTestRecord(raw, { preserveStoredTotals: true });
                },
                getAnswerKey: async id => {
                  const snap = await firestoreTx.get(doc(db, 'testAnswerKeys', id));
                  if (!snap.exists()) return null;
                  return snap.data() as TestAnswerKeyDoc;
                },
                getChunk: async (id, chunkId) => {
                  const snap = await firestoreTx.get(doc(db, 'tests', id, 'candidateChunks', chunkId));
                  if (!snap.exists()) return null;
                  return snap.data() as import('../types/quiz').CandidateQuestionChunkDoc;
                },
                updateTest: (id, data) => {
                  firestoreTx.update(
                    doc(db, 'tests', id),
                    stripUndefinedDeep(data) as UpdateData<DocumentData>
                  );
                },
                setAnswerKey: (id, data) => {
                  firestoreTx.set(doc(db, 'testAnswerKeys', id), stripUndefinedDeep(data));
                },
                setChunk: (id, chunkId, data) => {
                  firestoreTx.set(
                    doc(db, 'tests', id, 'candidateChunks', chunkId),
                    stripUndefinedDeep(data)
                  );
                },
                deleteChunk: (id, chunkId) => {
                  firestoreTx.delete(doc(db, 'tests', id, 'candidateChunks', chunkId));
                }
              });
            })
        }
      });

      // Replace matching test record strictly in place (never append a duplicate)
      setTests(prev => prev.map(t => (t.id === params.testId ? txResult.updatedTest : t)));

      addAuditLog({
        actor: getActorName(),
        actorRole: verifiedRole === 'admin' || isCurrentUserVerifiedRootOwner() ? 'Admin' : 'Teacher',
        action:
          params.targetStatus === 'Pending Approval'
            ? `Submitted Draft for Admin Approval: ${txResult.updatedTest.title}`
            : `Updated Assessment Draft: ${txResult.updatedTest.title}`,
        target: txResult.updatedTest.title,
        status: 'Success'
      });

      return txResult.updatedTest;
    } catch (err) {
      if (err instanceof DraftEditError) {
        showActionBanner('error', err.message);
        throw err;
      }
      const detail = err instanceof Error ? err.message : 'Firestore transaction failed';
      const friendly = `ड्राफ्ट अपडेट नहीं हो सका (${detail})। आपके बदलाव सुरक्षित हैं — कृपया पुनः प्रयास करें।`;
      showActionBanner('error', friendly);
      throw new Error(friendly);
    }
  };

  const deleteTest = async (testId: string) => {
    const existingTest = tests.find(t => t.id === testId);
    if (!existingTest) throw new Error('Test not found');

    const currentUserUid = auth.currentUser?.uid;
    const isOwner = currentUserUid && existingTest.createdBy === currentUserUid;
    const isSysAdmin = verifiedRole === 'admin' || isCurrentUserVerifiedRootOwner();

    if (!isOwner && !isSysAdmin) {
      throw new Error('Unauthorized: You can only delete tests you created.');
    }

    if (!isSysAdmin && existingTest.status === 'Published') {
      throw new Error('Cannot delete a published test. Request an administrator to unpublish or archive.');
    }

    if (auth.currentUser) {
      const batch = writeBatch(db);
      const chunkCount = Number(existingTest.chunkCount) || 0;
      if (existingTest.questionStorage === 'chunks' || chunkCount > 0) {
        const idsToDelete =
          chunkCount > 0 ? ALL_CANDIDATE_CHUNK_IDS.slice(0, chunkCount) : ALL_CANDIDATE_CHUNK_IDS;
        for (const chunkId of idsToDelete) {
          batch.delete(doc(db, 'tests', testId, 'candidateChunks', chunkId));
        }
      }
      batch.delete(doc(db, 'testAnswerKeys', testId));
      batch.delete(doc(db, 'tests', testId));
      await batch.commit().catch(err => {
        showActionBanner('error', 'टेस्ट हटाने में त्रुटि हुई।');
        handleFirestoreError(err, OperationType.DELETE, 'tests');
      });
    }

    setTests(prev => prev.filter(t => t.id !== testId));

    addAuditLog({
      actor: getActorName(),
      actorRole: isSysAdmin ? 'Admin' : 'Teacher',
      action: `Deleted Test Document: ${existingTest.title}`,
      target: existingTest.title,
      status: 'Warning'
    });
  };

  const refreshAdminDirectoryData = useCallback(async () => {
    invalidatePublicLeaderboardCache();
    await runGuardedAdminDirectoryRefresh<AdminStudentItem>({
      getRuntimeState: getAdminDirectoryRuntimeState,
      beginRefresh: () => ++adminDirectoryRefreshEpochRef.current,
      getFallbackAttempts: () => adminAllAttemptsRef.current,
      getFallbackLeaderboardDocs: () => latestLeaderboardDocsRef.current,
      getPlatformSettings: () => platformSettingsRef.current,
      loadAuthMetadata: async () => {
        const { apiFetchAuthMetadata } = await import('../lib/adminRoleApi');
        return apiFetchAuthMetadata();
      },
      fetchUsers: fetchRealUsers,
      fetchTeachers: fetchRealTeachers,
      fetchAuditLogs: fetchRealAuditLogs,
      fetchNotifications: fetchRealNotifications,
      fetchAttempts: fetchAllTestAttempts,
      fetchLeaderboardDocs: () => fetchLeaderboardEntries({ forceRefresh: true }),
      computeLeaderboards: computeLeaderboardsFromDocs,
      fetchStudents: fetchRealStudents,
      publish: staged => {
        latestLeaderboardDocsRef.current = staged.leaderboardDocs;
        latestRankMapRef.current = staged.rankByStudentId;
        setAllUsers(staged.users);
        setTeachers(staged.teachers);
        setAllStudents(staged.students);
        setAdminAllAttempts(staged.attempts);
        setAuditLogs(staged.auditLogs);
        if (staged.notifications) setNotifications(staged.notifications);
        setAdminSdkConfigured(staged.adminSdkConfigured);
        setAuthMetadataMap(staged.authMetadata);
      }
    });
    (['daily', 'weekly', 'monthly', 'global'] as const).forEach(period => {
      if (leaderboardPeriodStatusRef.current[period] === 'ready') {
        void ensureLeaderboardPeriodLoaded(period, { forceRefresh: true });
      }
    });
  }, [getAdminDirectoryRuntimeState, ensureLeaderboardPeriodLoaded]);

  const shouldRefreshAfterAdminMutation = (startAuthEpoch: number, startUid: string | null) =>
    shouldRunPostMutationAdminRefresh({
      startAuthEpoch,
      startUid,
      current: getAdminDirectoryRuntimeState()
    });

  const changeUserRoleViaBackend = async (params: {
    targetUid: string;
    newRole: UserRole;
    actionId?: RoleActionId;
    reason?: string;
    confirmAdminPrivilegeChange?: boolean;
  }) => {
    const startAuthEpoch = authEpochRef.current;
    const startUid = auth.currentUser?.uid || lastAuthUidRef.current;
    const { apiChangeUserRole } = await import('../lib/adminRoleApi');
    const res = await apiChangeUserRole(params);
    if (shouldRefreshAfterAdminMutation(startAuthEpoch, startUid)) {
      await refreshAdminDirectoryData();
    }
    if (
      startUid &&
      authEpochRef.current === startAuthEpoch &&
      auth.currentUser?.uid === startUid &&
      auth.currentUser.uid === params.targetUid
    ) {
      await auth.currentUser.getIdToken(true);
    }
    return { customClaimsSynced: res.customClaimsSynced, auditLog: res.auditLog };
  };

  const changeUserStatusViaBackend = async (params: {
    targetUid: string;
    newStatus: 'Active' | 'Suspended';
    reason?: string;
  }) => {
    const startAuthEpoch = authEpochRef.current;
    const startUid = auth.currentUser?.uid || lastAuthUidRef.current;
    const { apiChangeUserStatus } = await import('../lib/adminRoleApi');
    const res = await apiChangeUserStatus(params);
    if (shouldRefreshAfterAdminMutation(startAuthEpoch, startUid)) {
      await refreshAdminDirectoryData();
    }
    return { customClaimsSynced: res.customClaimsSynced, auditLog: res.auditLog };
  };

  const reviewTeacherRequestViaBackend = async (params: {
    targetUid: string;
    decision: 'approve_teacher' | 'reject' | 'assign_student' | 'assign_admin';
    reason?: string;
    confirmAdminPrivilegeChange?: boolean;
  }) => {
    const startAuthEpoch = authEpochRef.current;
    const startUid = auth.currentUser?.uid || lastAuthUidRef.current;
    const { apiReviewTeacherRequest } = await import('../lib/adminRoleApi');
    const res = await apiReviewTeacherRequest(params);
    if (shouldRefreshAfterAdminMutation(startAuthEpoch, startUid)) {
      await refreshAdminDirectoryData();
    }
    return { customClaimsSynced: res.customClaimsSynced, auditLog: res.auditLog };
  };

  const deleteUserAccountViaBackend = async (params: {
    targetUid: string;
    confirmDelete: boolean;
    reason?: string;
  }) => {
    const startAuthEpoch = authEpochRef.current;
    const startUid = auth.currentUser?.uid || lastAuthUidRef.current;
    const { apiDeleteUserAccount } = await import('../lib/adminRoleApi');
    const res = await apiDeleteUserAccount(params);
    if (shouldRefreshAfterAdminMutation(startAuthEpoch, startUid)) {
      await refreshAdminDirectoryData();
    }
    return { auditLog: res.auditLog };
  };

  const promoteUserToAdmin = async (targetUid: string) => {
    await changeUserRoleViaBackend({
      targetUid,
      newRole: 'admin',
      actionId: 'make_admin',
      confirmAdminPrivilegeChange: true
    });
  };

  const revokeAdminRole = async (targetUid: string, fallbackRole: 'student' | 'teacher' = 'student') => {
    await changeUserRoleViaBackend({
      targetUid,
      newRole: fallbackRole,
      actionId: fallbackRole === 'teacher' ? 'admin_to_teacher' : 'remove_admin',
      confirmAdminPrivilegeChange: true
    });
  };

  const assignRoleToCurrentUser = async (
    role: 'student' | 'teacher',
    details?: { qualification?: string; specialization?: string }
  ) => {
    const user = auth.currentUser;
    if (!user) throw new Error('No authenticated user session found.');
    if (role !== 'student' && role !== 'teacher') {
      throw new Error('Only Student or Request Teacher Access may be selected during onboarding.');
    }

    const tokenResult = await user.getIdTokenResult().catch(() => null);
    const signInProvider = tokenResult
      ? typeof tokenResult.signInProvider === 'string' && tokenResult.signInProvider.trim()
        ? tokenResult.signInProvider.trim()
        : extractSignInProviderFromClaims(tokenResult.claims as Record<string, unknown>)
      : null;
    const isOwner = isVerifiedRootOwner({
      email: user.email,
      emailVerified: user.emailVerified,
      signInProvider
    });

    // Preserve any existing verified role & createdAt
    const existingSnap = await getDoc(doc(db, 'users', user.uid));
    const existingData = existingSnap.exists() ? existingSnap.data() : null;
    if (existingData?.role === 'admin' || existingData?.role === 'teacher' || existingData?.role === 'student') {
      const preservedRole = existingData.role as UserRole;
      setVerifiedRole(preservedRole);
      setCurrentRoleState(preservedRole);
      setProfileLoadError(null);
      setIsRoleSelectionModalOpen(false);
      setActiveSection(preservedRole === 'admin' ? 'admin-dashboard' : 'student-dashboard');
      return;
    }

    const { finalRole, isTeacherRequest, userDoc, studentProfileDoc, teacherProfileDoc } =
      buildOnboardingPayloads({
        uid: user.uid,
        name: user.displayName || existingData?.name || null,
        email: user.email || '',
        photoURL: user.photoURL || existingData?.photoURL || '',
        requestedTrack: role,
        isRootOwner: isOwner,
        qualification: details?.qualification,
        specialization: details?.specialization,
        existingCreatedAt: typeof existingData?.createdAt === 'string' ? existingData.createdAt : null
      });

    // 1. Save to users/{uid} safely merging any pre-existing metadata (zero undefined keys)
    await setDoc(doc(db, 'users', user.uid), userDoc, { merge: true });

    // 2. Initialize studentProfiles/{uid} ONLY if absent (never overwrite existing server scores!)
    const existingStudentProfileSnap = await getDoc(doc(db, 'studentProfiles', user.uid));
    if (!existingStudentProfileSnap.exists()) {
      await setDoc(doc(db, 'studentProfiles', user.uid), studentProfileDoc);
    }

    // 3. If requesting Teacher access, create teacherProfiles/{uid} with Pending status
    if (isTeacherRequest && teacherProfileDoc) {
      await setDoc(doc(db, 'teacherProfiles', user.uid), teacherProfileDoc, { merge: true });
      setTeacherStatus('Pending');
    } else {
      setTeacherStatus(null);
    }

    setVerifiedRole(finalRole);
    setCurrentRoleState(finalRole);
    setAccountStatus('Active');
    setProfileLoadError(null);
    setIsRoleSelectionModalOpen(false);

    if (finalRole === 'admin') {
      setActiveSection('admin-dashboard');
    } else {
      setActiveSection('student-dashboard');
    }
  };

  // Admin Specific Controls (all backed by secure server endpoints)
  const updateStudentStatus = async (studentId: string, status: 'Active' | 'Suspended') => {
    if (verifiedRole !== 'admin') return;
    await changeUserStatusViaBackend({ targetUid: studentId, newStatus: status });
  };

  const approveTeacher = async (teacherId: string) => {
    if (verifiedRole !== 'admin') return;
    await reviewTeacherRequestViaBackend({ targetUid: teacherId, decision: 'approve_teacher' });
  };

  const rejectTeacher = async (teacherId: string, reason = 'Application declined by Admin review.') => {
    if (verifiedRole !== 'admin') return;
    await reviewTeacherRequestViaBackend({ targetUid: teacherId, decision: 'reject', reason });
  };

  const suspendTeacher = async (teacherId: string) => {
    if (verifiedRole !== 'admin') return;
    await changeUserStatusViaBackend({
      targetUid: teacherId,
      newStatus: 'Suspended',
      reason: 'Suspended by Admin'
    });
  };

  const addNotification = (notif: Omit<NotificationAnnouncement, 'id' | 'createdAt'>) => {
    if (
      !auth.currentUser ||
      verifiedRoleRef.current !== 'admin' ||
      accountStatusRef.current === 'Suspended'
    ) {
      return;
    }
    const startAuthEpoch = authEpochRef.current;
    const newNotif: NotificationAnnouncement = {
      ...notif,
      id: `notif-${Date.now()}`,
      createdAt: new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
    };
    setNotifications(prev => [newNotif, ...prev]);
    const isAdminOpStillValid = () =>
      authEpochRef.current === startAuthEpoch &&
      verifiedRoleRef.current === 'admin' &&
      accountStatusRef.current !== 'Suspended';
    const logSuccess = () => {
      if (!isAdminOpStillValid()) return;
      addAuditLog({
        actor: getActorName('Admin'),
        actorRole: 'Admin',
        action: `Broadcasted Announcement (${notif.targetAudience})`,
        target: notif.title,
        status: 'Success'
      });
    };

    setDoc(doc(db, 'notifications', newNotif.id), newNotif)
      .then(logSuccess)
      .catch(err => {
        console.error('Add notification error:', err);
        if (!isAdminOpStillValid()) return;
        setNotifications(prev => prev.filter(n => n.id !== newNotif.id));
        showActionBanner('error', 'सूचना सहेजने में त्रुटि हुई। (Failed to persist notification.)');
      });
  };

  const toggleNotificationStatus = (id: string) => {
    if (
      !auth.currentUser ||
      verifiedRoleRef.current !== 'admin' ||
      accountStatusRef.current === 'Suspended'
    ) {
      return;
    }
    const target = notifications.find(n => n.id === id);
    if (!target) return;
    const startAuthEpoch = authEpochRef.current;
    const prevActive = target.isActive;
    const nextActive = !target.isActive;
    const isAdminOpStillValid = () =>
      authEpochRef.current === startAuthEpoch &&
      verifiedRoleRef.current === 'admin' &&
      accountStatusRef.current !== 'Suspended';
    setNotifications(prev =>
      prev.map(n => (n.id === id ? { ...n, isActive: nextActive } : n))
    );
    updateDoc(doc(db, 'notifications', id), { isActive: nextActive }).catch(err => {
      console.error('Toggle notification error:', err);
      if (!isAdminOpStillValid()) return;
      setNotifications(prev =>
        prev.map(n => (n.id === id ? { ...n, isActive: prevActive } : n))
      );
      showActionBanner('error', 'सूचना स्थिति अपडेट करने में त्रुटि हुई।');
    });
  };

  const deleteNotification = (id: string) => {
    if (
      !auth.currentUser ||
      verifiedRoleRef.current !== 'admin' ||
      accountStatusRef.current === 'Suspended'
    ) {
      return;
    }
    const startAuthEpoch = authEpochRef.current;
    const previousIndex = notifications.findIndex(n => n.id === id);
    const previousNotif = previousIndex >= 0 ? notifications[previousIndex] : null;
    const isAdminOpStillValid = () =>
      authEpochRef.current === startAuthEpoch &&
      verifiedRoleRef.current === 'admin' &&
      accountStatusRef.current !== 'Suspended';
    setNotifications(prev => prev.filter(n => n.id !== id));
    deleteDoc(doc(db, 'notifications', id)).catch(err => {
      console.error('Delete notification error:', err);
      if (!isAdminOpStillValid()) return;
      if (previousNotif) {
        setNotifications(prev => {
          if (prev.some(n => n.id === previousNotif.id)) return prev;
          const copy = [...prev];
          copy.splice(Math.min(previousIndex, copy.length), 0, previousNotif);
          return copy;
        });
      }
      showActionBanner('error', 'सूचना हटाने में त्रुटि हुई।');
    });
  };

  const addPYQ = (pyq: Omit<PYQSet, 'id'>) => {
    const newPyq: PYQSet = stripUndefinedDeep({
      ...pyq,
      id: `pyq-${Date.now()}`
    });
    setPYQs(prev => [newPyq, ...prev]);
    const logSuccess = () =>
      addAuditLog({
        actor: getActorName('Admin'),
        actorRole: 'Admin',
        action: 'Published Past Year Question Set',
        target: `${pyq.examName} (${pyq.year})`,
        status: 'Success'
      });

    if (auth.currentUser) {
      setDoc(doc(db, 'pyqs', newPyq.id), newPyq)
        .then(logSuccess)
        .catch(err => {
          console.error('Add PYQ error:', err);
          setPYQs(prev => prev.filter(p => p.id !== newPyq.id));
          showActionBanner('error', 'PYQ सेट सहेजने में त्रुटि हुई।');
        });
    } else {
      logSuccess();
    }
  };

  const updatePlatformSettings = (settings: Partial<PlatformSettings>) => {
    const previousSettings = platformSettings;
    const nextSettings: PlatformSettings = stripUndefinedDeep({ ...platformSettings, ...settings });
    setPlatformSettings(nextSettings);
    const logSuccess = () =>
      addAuditLog({
        actor: getActorName('Admin'),
        actorRole: 'Admin',
        action: 'Updated Global Examination Policies',
        target: 'Platform Settings System Configuration',
        status: 'Success'
      });

    if (auth.currentUser) {
      setDoc(doc(db, 'platformSettings', 'global'), nextSettings, { merge: true })
        .then(logSuccess)
        .catch(err => {
          console.error('Update platform settings error:', err);
          setPlatformSettings(previousSettings);
          showActionBanner('error', 'प्लेटफ़ॉर्म सेटिंग्स सहेजने में त्रुटि हुई।');
        });
    } else {
      logSuccess();
    }
  };

  const addAuditLog = (log: Omit<AdminAuditLog, 'id' | 'timestamp'>) => {
    const newLog: AdminAuditLog = {
      ...log,
      id: `log-${Date.now()}`,
      timestamp: new Date().toISOString()
    };
    setAuditLogs(prev => [newLog, ...prev.slice(0, 49)]);
    if (auth.currentUser) {
      setDoc(doc(db, 'auditLogs', newLog.id), newLog).catch(err => {
        console.warn('Audit log write notice:', err);
      });
    }
  };

  const addSubject = (subject: SubjectItem) => {
    setSubjects(prev => [...prev, subject]);
    const logSuccess = () =>
      addAuditLog({
        actor: getActorName('Admin'),
        actorRole: 'Admin',
        action: 'Created New Academic Subject',
        target: subject.name,
        status: 'Success'
      });

    if (auth.currentUser) {
      setDoc(doc(db, 'subjects', subject.id), subject)
        .then(logSuccess)
        .catch(err => {
          console.error('Add subject error:', err);
          setSubjects(prev => prev.filter(s => s.id !== subject.id));
          showActionBanner('error', 'विषय सहेजने में त्रुटि हुई।');
        });
    } else {
      logSuccess();
    }
  };

  const updateSubject = (id: string, updated: Partial<SubjectItem>) => {
    const previousSubject = subjects.find(s => s.id === id);
    const cleanedPatch = stripUndefinedDeep({ ...updated });
    setSubjects(prev => prev.map(s => (s.id === id ? { ...s, ...cleanedPatch } : s)));
    if (auth.currentUser) {
      updateDoc(doc(db, 'subjects', id), cleanedPatch).catch(err => {
        console.error('Update subject error:', err);
        if (previousSubject) {
          setSubjects(prev => prev.map(s => (s.id === id ? previousSubject : s)));
        }
        showActionBanner('error', 'विषय अपडेट करने में त्रुटि हुई।');
      });
    }
  };

  const resetLeaderboard = (type: 'daily' | 'weekly') => {
    const previousSettings = platformSettings;
    const nowIso = new Date().toISOString();
    const nextSettings: PlatformSettings =
      type === 'daily'
        ? { ...platformSettings, dailyResetAt: nowIso }
        : { ...platformSettings, weeklyResetAt: nowIso };
    setPlatformSettings(nextSettings);
    platformSettingsRef.current = nextSettings;
    invalidatePublicLeaderboardCache(type);

    if (type === 'daily') {
      setDailyLeaderboardState([]);
    } else {
      setWeeklyLeaderboardState([]);
    }
    void ensureLeaderboardPeriodLoaded(type, { forceRefresh: true, settingsOverride: nextSettings });

    const logSuccess = () => {
      if (type === 'daily') {
        addAuditLog({
          actor: getActorName('Admin'),
          actorRole: 'Admin',
          action: 'Reset Daily Leaderboard Cycle',
          target: 'Daily Points Reset to Zero',
          status: 'Warning'
        });
      } else {
        addAuditLog({
          actor: getActorName('Admin'),
          actorRole: 'Admin',
          action: 'Reset Weekly Leaderboard Cycle',
          target: 'Weekly Points Reset to Zero',
          status: 'Warning'
        });
      }
    };

    if (auth.currentUser) {
      setDoc(doc(db, 'platformSettings', 'global'), nextSettings, { merge: true })
        .then(logSuccess)
        .catch(err => {
          console.error('Leaderboard reset persist error:', err);
          setPlatformSettings(previousSettings);
          platformSettingsRef.current = previousSettings;
          invalidatePublicLeaderboardCache(type);
          void ensureLeaderboardPeriodLoaded(type, {
            forceRefresh: true,
            settingsOverride: previousSettings
          });
          showActionBanner('error', 'लीडरबोर्ड रीसेट सहेजने में त्रुटि हुई।');
        });
    } else {
      logSuccess();
    }
  };

  return (
    <QuizContext.Provider
      value={{
        currentRole,
        verifiedRole,
        isVerifiedPlatformOwner,
        authLoading,
        dataLoading,
        dataError,
        dataErrorType,
        isCatalogFromCache,
        officialExamServerStatus,
        retryExamServerCheck,
        retryLoadData,
        actionBanner,
        showActionBanner,
        dismissActionBanner,
        setCurrentRole,
        activeSection,
        setActiveSection,
        selectedRankTarget,
        openTestRank,
        clearSelectedRankTarget,
        searchQuery,
        setSearchQuery,
        isSearchOpen,
        setIsSearchOpen,
        selectedTestCategory,
        setSelectedTestCategory,
        tests,
        demoModeAvailable,
        isDemoMode,
        setIsDemoMode,
        demoTests,
        questions,
        studentProfile,
        setStudentProfile,
        completedAttempts,
        adminAllAttempts,
        bookmarks,
        dailyLeaderboard: dailyLeaderboardState,
        weeklyLeaderboard: weeklyLeaderboardState,
        monthlyLeaderboard: monthlyLeaderboardState,
        globalLeaderboard: globalLeaderboardState,
        leaderboardPeriodStatus,
        leaderboardPeriodError,
        leaderboardPeriodComplete,
        personalGlobalRankStatus,
        isCurrentUserInGlobalTop10,
        ensureLeaderboardPeriodLoaded,
        teachers,
        auditLogs,
        notifications,
        pyqs,
        platformSettings,
        subjects,
        allStudents,
        activeExam,
        isStartingExam,
        examStartError,
        clearExamStartError,
        isSubmittingExam,
        examSubmitError,
        clearExamSubmitError,
        startTestInstructions,
        beginExamination,
        selectAnswer,
        clearResponse,
        markForReview,
        saveAndNext,
        previousQuestion,
        jumpToQuestion,
        submitTest,
        cancelExam,
        startReview,
        hasAttempted,
        getAttemptForTest,
        toggleBookmark,
        isBookmarked,
        addQuestion,
        addBulkQuestions,
        addQuestionsToTest,
        updateQuestion,
        deleteQuestion,
        createTest,
        approveTest,
        rejectTest,
        publishTest,
        unpublishTest,
        scheduleTest,
        archiveTest,
        deleteTest,
        updateTest,
        updateDraftTest,
        allUsers,
        adminSdkConfigured,
        authMetadataMap,
        refreshAdminDirectoryData,
        changeUserRoleViaBackend,
        changeUserStatusViaBackend,
        reviewTeacherRequestViaBackend,
        deleteUserAccountViaBackend,
        promoteUserToAdmin,
        revokeAdminRole,
        isRoleSelectionModalOpen,
        setIsRoleSelectionModalOpen,
        assignRoleToCurrentUser,
        updateStudentStatus,
        approveTeacher,
        rejectTeacher,
        suspendTeacher,
        addNotification,
        toggleNotificationStatus,
        deleteNotification,
        addPYQ,
        updatePlatformSettings,
        addAuditLog,
        addSubject,
        updateSubject,
        resetLeaderboard,
        firebaseUser,
        accountStatus,
        teacherStatus,
        teacherRejectionReason,
        profileLoadError,
        retryProfileSync,
        isAuthModalOpen,
        setIsAuthModalOpen,
        authModalMode,
        openAuthModal,
        closeAuthModal,
        loginWithGoogle,
        logout
      }}
    >
      {children}
    </QuizContext.Provider>
  );
};

export const useQuiz = () => {
  const context = useContext(QuizContext);
  if (!context) {
    throw new Error('useQuiz must be used within a QuizProvider');
  }
  return context;
};

