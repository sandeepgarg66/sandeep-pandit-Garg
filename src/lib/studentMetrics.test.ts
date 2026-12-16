import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateStudentMetrics,
  computeOptionEAnalytics,
  hydrateStudentProfileFromSources,
  getSafeTestDisplayMeta,
  isStudentFacingQuestionTextUsable
} from './studentMetrics.ts';
import { isVerifiedRootOwner, ROOT_OWNER_EMAIL } from './roleManagementRules.ts';
import { stripUndefinedDeep } from './questionPersistence.ts';
import type { TestAttempt } from '../types/quiz.ts';

const sampleAttempts: TestAttempt[] = [
  {
    id: 'att-1',
    testId: 't-1',
    testTitle: 'Polity Sprint #1',
    category: 'Daily Test',
    subject: 'Indian Polity & Governance',
    studentId: 'stu-1',
    studentName: 'Naruto',
    answers: { q1: 'A', q2: 'E' },
    questionStates: { q1: 'answered', q2: 'not_answered' },
    correctCount: 8,
    wrongCount: 2,
    unansweredCount: 2,
    obtainedMarks: 15,
    maxMarks: 20,
    accuracy: 80,
    timeTakenSeconds: 420,
    startedAt: '2026-03-01T10:00:00.000Z',
    submittedAt: '2026-03-01T10:07:00.000Z'
  },
  {
    id: 'att-2',
    testId: 't-2',
    testTitle: 'Science Mock #1',
    category: 'Mock Test',
    subject: 'General Science & Tech',
    studentId: 'stu-1',
    studentName: 'Naruto',
    answers: { q3: 'B' },
    questionStates: { q3: 'answered' },
    correctCount: 5,
    wrongCount: 5,
    unansweredCount: 0,
    obtainedMarks: 2.5,
    maxMarks: 10,
    accuracy: 50,
    timeTakenSeconds: 180,
    startedAt: '2026-03-02T10:00:00.000Z',
    submittedAt: '2026-03-02T10:03:00.000Z'
  }
];

test('aggregateStudentMetrics derives real attempts, points, and rank without hardcoded zeros or fake ranks', () => {
  const roster = aggregateStudentMetrics({
    studentUsers: [
      {
        uid: 'stu-1',
        name: 'Naruto',
        email: 'naruto@example.com',
        accountStatus: 'Active'
      },
      {
        uid: 'stu-2',
        name: 'Sasuke',
        email: 'sasuke@example.com',
        accountStatus: 'Suspended'
      }
    ],
    studentProfiles: {
      'stu-1': { totalTestsAttempted: 2, lifetimePoints: 175 }
    },
    attempts: sampleAttempts,
    rankByStudentId: {
      'stu-1': { globalRank: 1, dailyPoints: 150, weeklyPoints: 175 }
    }
  });

  assert.equal(roster.length, 2);
  assert.deepEqual(roster[0], {
    id: 'stu-1',
    name: 'Naruto',
    email: 'naruto@example.com',
    attempts: 2,
    points: 175,
    rank: 1,
    status: 'Active'
  });
  // Unattempted student stays genuinely at 0 attempts, 0 points, 0 rank (unranked)
  assert.deepEqual(roster[1], {
    id: 'stu-2',
    name: 'Sasuke',
    email: 'sasuke@example.com',
    attempts: 0,
    points: 0,
    rank: 0,
    status: 'Suspended'
  });
});

test('hydrateStudentProfileFromSources merges studentProfiles doc, real attempts, and leaderboard standing', () => {
  const profile = hydrateStudentProfileFromSources({
    user: {
      uid: 'stu-1',
      displayName: 'Naruto Uzumaki',
      email: 'naruto@example.com',
      photoURL: ''
    },
    profileDoc: {
      rankTitle: 'Chunin Scholar',
      streakDays: 4,
      totalTestsAttempted: 2,
      lifetimePoints: 175
    },
    userAttempts: sampleAttempts,
    standing: { globalRank: 2, dailyPoints: 25, weeklyPoints: 175 }
  });

  assert.equal(profile.uid, 'stu-1');
  assert.equal(profile.rankTitle, 'Chunin Scholar');
  assert.equal(profile.streakDays, 4);
  assert.equal(profile.totalTestsAttempted, 2);
  assert.equal(profile.totalQuestionsSolved, 20);
  assert.equal(profile.averageAccuracy, 65);
  assert.equal(profile.lifetimePoints, 175);
  assert.equal(profile.currentGlobalRank, 2);
  assert.equal(profile.currentDailyPoints, 25);
  assert.equal(profile.currentWeeklyPoints, 175);
  assert.equal(profile.recentTestActivity.length, 2);

  // When unranked and 0 attempts, rank remains 0 (never fabricated #1)
  const emptyProfile = hydrateStudentProfileFromSources({
    user: { uid: 'stu-new', displayName: 'New User', email: 'new@example.com' },
    profileDoc: null,
    userAttempts: [],
    standing: null
  });
  assert.equal(emptyProfile.currentGlobalRank, 0);
  assert.equal(emptyProfile.streakDays, 0);
  assert.equal(emptyProfile.totalTestsAttempted, 0);
});

test('computeOptionEAnalytics calculates real stats and zero-data fallbacks cleanly', () => {
  const emptyStats = computeOptionEAnalytics([]);
  assert.equal(emptyStats.totalAttempts, 0);
  assert.equal(emptyStats.optionEAdoptionPercent, '0.0');
  assert.equal(emptyStats.avgAccuracyWithOptionE, null);

  const realStats = computeOptionEAnalytics(sampleAttempts);
  assert.equal(realStats.totalAttempts, 2);
  assert.equal(realStats.totalQuestionsEncountered, 22);
  assert.equal(realStats.totalOptionEUsed, 2);
  assert.equal(realStats.optionEAdoptionPercent, '9.1');
  assert.equal(realStats.meanAccuracy, '65.0');
  assert.equal(realStats.avgTimeTakenSeconds, 300);
  assert.equal(realStats.attemptsUsingOptionE, 1);
  assert.equal(realStats.avgAccuracyWithOptionE, 80);
  assert.equal(realStats.avgAccuracyWithoutOptionE, 50);
});

test('isVerifiedRootOwner requires exact owner email AND emailVerified === true', () => {
  assert.equal(isVerifiedRootOwner({ email: ROOT_OWNER_EMAIL, emailVerified: true }), true);
  assert.equal(isVerifiedRootOwner({ email: ROOT_OWNER_EMAIL, emailVerified: false }), false);
  assert.equal(isVerifiedRootOwner({ email: ROOT_OWNER_EMAIL, emailVerified: undefined }), false);
  assert.equal(isVerifiedRootOwner({ email: 'other@example.com', emailVerified: true }), false);
  assert.equal(isVerifiedRootOwner(null), false);
});

test('stripUndefinedDeep omits undefined fields in signup and Google onboarding payloads', () => {
  const signupPayload = stripUndefinedDeep({
    uid: 'u1',
    role: 'student',
    qualification: undefined,
    specialization: undefined,
    appliedAt: undefined
  });
  assert.equal('qualification' in signupPayload, false);
  assert.equal('specialization' in signupPayload, false);
  assert.equal('appliedAt' in signupPayload, false);
  assert.equal(signupPayload.uid, 'u1');
});

test('countReadyPublishedTests excludes 0-question pending and non-published tests', async () => {
  const { countReadyPublishedTests, countReadyPublishedTestsByCategory } = await import('./studentMetrics.ts');
  const mockCatalog = [
    { status: 'Published', category: 'Daily Test', questions: [{ id: 'q1' }] },
    { status: 'Published', category: 'Daily Test', questions: [] },
    { status: 'Published', category: 'Mock Test', questions: [{ id: 'q2' }, { id: 'q3' }] },
    { status: 'Pending Approval', category: 'Daily Test', questions: [{ id: 'q4' }] },
    { status: 'Draft', category: 'Mock Test', questions: [] }
  ];

  assert.equal(countReadyPublishedTests(mockCatalog), 2);
  assert.equal(countReadyPublishedTestsByCategory(mockCatalog, 'Daily Test'), 1);
  assert.equal(countReadyPublishedTestsByCategory(mockCatalog, 'Mock Test'), 1);
  assert.equal(countReadyPublishedTestsByCategory(mockCatalog, 'PYQ Test'), 0);
});

test('getSafeTestDisplayMeta handles empty/malformed test fields without crashing or inventing content', async () => {
  const { getSafeTestDisplayMeta, sortPublishedTestsReadyFirst } = await import('./studentMetrics.ts');
  const safe = getSafeTestDisplayMeta({
    title: '   ',
    description: undefined,
    subject: '',
    topic: null,
    category: undefined,
    teacherName: '',
    createdBy: '',
    durationMinutes: -5,
    negativeMarkingEnabled: true,
    negativeMarks: 0,
    questions: null
  });

  assert.equal(safe.title, 'Assessment details pending');
  assert.equal(safe.description, '');
  assert.equal(safe.subject, 'Unspecified');
  assert.equal(safe.topic, 'Unspecified');
  assert.equal(safe.category, 'Assessment');
  assert.equal(safe.faculty, 'Platform Faculty');
  assert.equal(safe.durationLabel, '—');
  assert.equal(safe.hasQuestions, false);
  assert.equal(safe.hasNegativePenalty, false);

  const sorted = sortPublishedTestsReadyFirst([
    { id: 'empty-1', questions: [] },
    { id: 'ready-1', questions: [{ id: 'q1' }] },
    { id: 'empty-2', questions: [] },
    { id: 'ready-2', questions: [{ id: 'q2' }] }
  ]);
  assert.deepEqual(
    sorted.map(t => t.id),
    ['ready-1', 'ready-2', 'empty-1', 'empty-2']
  );
});

test('getStudentFacingTestTitle treats blank, 1-2 char, and generic placeholders as missing with subject/topic fallback', async () => {
  const { getStudentFacingTestTitle, getSafeTestDisplayMeta } = await import('./studentMetrics.ts');

  const placeholders = [
    '',
    '   ',
    'x',
    'xx',
    ' kk ',
    'Untitled Assessment',
    'untitled test',
    'New Assessment',
    '  new   test ',
    'Test Title'
  ];

  for (const title of placeholders) {
    assert.equal(
      getStudentFacingTestTitle({
        title,
        subject: 'Indian Polity & Governance',
        topic: 'Constitutional Bodies'
      }),
      'Indian Polity & Governance — Constitutional Bodies'
    );
    assert.equal(
      getStudentFacingTestTitle({ title, subject: 'Science', topic: 'Unspecified' }),
      'Science'
    );
    assert.equal(
      getStudentFacingTestTitle({ title, subject: '', topic: 'Optics' }),
      'Optics'
    );
    assert.equal(
      getStudentFacingTestTitle({ title, subject: 'Polity', topic: 'polity' }),
      'Polity'
    );
    assert.equal(
      getStudentFacingTestTitle({ title, subject: '', topic: 'Unspecified' }),
      'Assessment details pending'
    );
  }

  assert.equal(
    getSafeTestDisplayMeta({
      title: 'x',
      subject: 'Indian Polity & Governance',
      topic: 'Constitutional Bodies'
    }).title,
    'Indian Polity & Governance — Constitutional Bodies'
  );
  assert.equal(getStudentFacingTestTitle({ title: 'GS1' }), 'GS1');
  assert.equal(
    getStudentFacingTestTitle({ title: '  Indian Polity Daily Drill  ' }),
    'Indian Polity Daily Drill'
  );
});



test('getSafeTestDisplayMeta hides short filler descriptions and preserves meaningful copy', () => {
  const assessment = {
    subject: 'Indian Polity & Governance',
    topic: 'Constitutional Bodies',
    questions: [{}]
  };

  for (const description of ['x', ' X ', 'mm', ' MM ']) {
    assert.equal(getSafeTestDisplayMeta({ ...assessment, description }).description, '');
  }

  assert.equal(
    getSafeTestDisplayMeta({
      ...assessment,
      description: 'Answer each question before submitting the assessment.'
    }).description,
    'Answer each question before submitting the assessment.'
  );
});


test('filters clearly malformed student-facing practice question text', () => {
  for (const value of [null, undefined, '', '   ', 'm', 'll', 'ddfcdd', ' DDFCDD ']) {
    assert.equal(isStudentFacingQuestionTextUsable(value), false, String(value));
  }

  for (const value of ['Who is Naruto?', 'H2O', 'प्रश्न']) {
    assert.equal(isStudentFacingQuestionTextUsable(value), true, value);
  }
});

test('sanitizeStudentFacingError strips Firebase Admin, credential, API, and server config strings', async () => {
  const {
    PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE,
    PUBLIC_LEADERBOARD_UNAVAILABLE_MESSAGE,
    sanitizeStudentFacingError
  } = await import('./studentMetrics.ts');

  const technicalErrors = [
    'Server-side Firebase Admin credentials are required.',
    'FIREBASE_SERVICE_ACCOUNT_JSON missing in environment',
    'Firestore permission-denied on tests collection',
    'API key not valid. Please pass a valid API key.',
    'Failed to load data from Firestore. Please retry.',
    '',
    null
  ];

  for (const raw of technicalErrors) {
    const out = sanitizeStudentFacingError(raw, PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE);
    assert.equal(out, PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE);
    assert.doesNotMatch(out, /firebase|firestore|admin|credential|api|server/i);
  }

  assert.equal(
    sanitizeStudentFacingError(
      'Server-side Firebase Admin credentials are required.',
      PUBLIC_LEADERBOARD_UNAVAILABLE_MESSAGE
    ),
    PUBLIC_LEADERBOARD_UNAVAILABLE_MESSAGE
  );
});

test('resolveAssessmentCatalogState cleanly distinguishes loading, error, empty, filtered_empty, and ready', async () => {
  const { PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE, resolveAssessmentCatalogState } = await import(
    './studentMetrics.ts'
  );

  const loadingState = resolveAssessmentCatalogState({
    dataLoading: true,
    dataError: null,
    rawLiveTestsCount: 0,
    readyLiveTestsCount: 0,
    displayedTestsCount: 0,
    hasActiveFilters: false
  });
  assert.equal(loadingState.status, 'loading');
  assert.equal(loadingState.liveStatus, 'loading');
  assert.equal(loadingState.summaryCountLabel, '…');

  const errorState = resolveAssessmentCatalogState({
    dataLoading: false,
    dataError: 'Server-side Firebase Admin credentials are required.',
    rawLiveTestsCount: 0,
    readyLiveTestsCount: 0,
    displayedTestsCount: 0,
    hasActiveFilters: false
  });
  assert.equal(errorState.status, 'error');
  assert.equal(errorState.liveStatus, 'error');
  assert.equal(errorState.liveErrorMessage, PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE);
  assert.equal(errorState.summaryCountLabel, 'Unavailable');

  const emptyState = resolveAssessmentCatalogState({
    dataLoading: false,
    dataError: null,
    rawLiveTestsCount: 0,
    readyLiveTestsCount: 0,
    displayedTestsCount: 0,
    hasActiveFilters: false
  });
  assert.equal(emptyState.status, 'empty');
  assert.equal(emptyState.liveStatus, 'empty');
  assert.equal(emptyState.summaryCountLabel, '0 Ready');

  const filteredEmpty = resolveAssessmentCatalogState({
    dataLoading: false,
    dataError: null,
    rawLiveTestsCount: 2,
    readyLiveTestsCount: 2,
    displayedTestsCount: 0,
    hasActiveFilters: true
  });
  assert.equal(filteredEmpty.status, 'filtered_empty');
  assert.equal(filteredEmpty.summaryCountLabel, '2 Ready');

  const demoWithLiveError = resolveAssessmentCatalogState({
    dataLoading: false,
    dataError: 'Server-side Firebase Admin credentials are required.',
    rawLiveTestsCount: 0,
    readyLiveTestsCount: 0,
    displayedTestsCount: 6,
    hasActiveFilters: false,
    isDemoMode: true,
    demoTestsCount: 6
  });
  assert.equal(demoWithLiveError.status, 'ready');
  assert.equal(demoWithLiveError.liveStatus, 'error');
  assert.equal(demoWithLiveError.liveErrorMessage, PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE);
  assert.equal(demoWithLiveError.summaryCountLabel, '6 Demo • Live Unavailable');

  const cachedState = resolveAssessmentCatalogState({
    dataLoading: false,
    dataError: null,
    rawLiveTestsCount: 2,
    readyLiveTestsCount: 2,
    displayedTestsCount: 2,
    hasActiveFilters: false,
    isFromCache: true
  });
  assert.equal(cachedState.summaryCountLabel, '2 Cached');

  const demoWithCachedState = resolveAssessmentCatalogState({
    dataLoading: false,
    dataError: null,
    rawLiveTestsCount: 2,
    readyLiveTestsCount: 2,
    displayedTestsCount: 8,
    hasActiveFilters: false,
    isDemoMode: true,
    demoTestsCount: 6,
    isFromCache: true
  });
  assert.equal(demoWithCachedState.summaryCountLabel, '6 Demo + 2 Cached');
});

test('formatFriendlyAuthError hides Firebase Console, domain config, and credential details and respects provider availability', async () => {
  const { formatFriendlyAuthError, PUBLIC_AUTH_UNAVAILABLE_MESSAGE } = await import(
    './studentMetrics.ts'
  );

  const unauthorizedDomainGoogleOnly = formatFriendlyAuthError(
    {
      code: 'auth/unauthorized-domain',
      message: 'Firebase: Error (auth/unauthorized-domain).'
    },
    { emailPasswordEnabled: false }
  );
  assert.doesNotMatch(unauthorizedDomainGoogleOnly, /firebase|auth\/|console|authorized domains/i);
  assert.doesNotMatch(unauthorizedDomainGoogleOnly, /email & password|email\/password|password login|forgot password/i);
  assert.match(unauthorizedDomainGoogleOnly, /Google/i);
  assert.match(unauthorizedDomainGoogleOnly, /साइन-इन|पुनः प्रयास/);

  const popupBlockedGoogleOnly = formatFriendlyAuthError(
    { code: 'auth/popup-blocked' },
    { emailPasswordEnabled: false }
  );
  assert.doesNotMatch(popupBlockedGoogleOnly, /email & password|email\/password|forgot password/i);
  assert.match(popupBlockedGoogleOnly, /पॉप-अप|Pop-up/);

  const popupBlockedWithEmail = formatFriendlyAuthError(
    { code: 'auth/popup-blocked' },
    { emailPasswordEnabled: true }
  );
  assert.match(popupBlockedWithEmail, /Email & Password/);

  const operationNotAllowedGoogleOnly = formatFriendlyAuthError(
    { code: 'auth/operation-not-allowed' },
    { emailPasswordEnabled: false }
  );
  assert.match(operationNotAllowedGoogleOnly, /continue with Google/i);
  assert.match(operationNotAllowedGoogleOnly, /Google साइन-इन/);

  const invalidCreds = formatFriendlyAuthError({ code: 'auth/invalid-credential' });
  assert.doesNotMatch(invalidCreds, /credential|firebase/i);

  const rawInternal = formatFriendlyAuthError({
    code: 'auth/internal-error',
    message: 'Firebase: Server-side Firebase Admin credentials are required (auth/internal-error).'
  });
  assert.equal(rawInternal, PUBLIC_AUTH_UNAVAILABLE_MESSAGE);
  assert.doesNotMatch(rawInternal, /firebase|admin|credential|server/i);
});

test('sanitizeStudentFacingError scrubs technical and credential details while preserving student exam policy messages', async () => {
  const { sanitizeStudentFacingError, PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE } = await import(
    './studentMetrics.ts'
  );

  const fallback = 'Official examination service is temporarily unavailable. Please try again later.';

  for (const raw of [
    'GOOGLE_APPLICATION_CREDENTIALS missing on runtime host',
    'applicationDefault() failed to acquire token',
    'Cloud Run metadata server unreachable',
    'Internal server error while starting exam',
    'Server-side Firebase Admin credentials are not configured (FIREBASE_SERVICE_ACCOUNT_JSON).'
  ]) {
    const sanitized = sanitizeStudentFacingError(raw, fallback);
    assert.equal(sanitized, fallback);
    assert.doesNotMatch(sanitized, /GOOGLE_APPLICATION|applicationDefault|Cloud Run|FIREBASE_SERVICE_ACCOUNT_JSON|Internal server error/i);
  }

  assert.equal(sanitizeStudentFacingError('', PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE), PUBLIC_ASSESSMENTS_UNAVAILABLE_MESSAGE);

  const policyOneAttempt = 'One Student = One Attempt Policy: Already submitted.';
  assert.equal(sanitizeStudentFacingError(policyOneAttempt, fallback), policyOneAttempt);

  const policySuspended = 'Your account is suspended and cannot enter an official examination.';
  assert.equal(sanitizeStudentFacingError(policySuspended, fallback), policySuspended);
});

test('resolveAssessmentCatalogState distinguishes permission_or_auth vs unavailable vs genuine empty with bilingual Hindi/English guidance', async () => {
  const { PUBLIC_ASSESSMENTS_PERMISSION_MESSAGE, resolveAssessmentCatalogState } = await import(
    './studentMetrics.ts'
  );

  const permState = resolveAssessmentCatalogState({
    dataLoading: false,
    dataError: 'Permission denied',
    dataErrorType: 'permission_or_auth',
    rawLiveTestsCount: 0,
    readyLiveTestsCount: 0,
    displayedTestsCount: 0,
    hasActiveFilters: false
  });
  assert.equal(permState.status, 'error');
  assert.equal(permState.errorKind, 'permission_or_auth');
  assert.equal(permState.liveErrorMessage, PUBLIC_ASSESSMENTS_PERMISSION_MESSAGE);
  assert.equal(permState.summaryCountLabel, 'Access Restricted');
  assert.ok(permState.bilingualGuidance);
  assert.match(permState.bilingualGuidance.titleHi, /साइन-इन|अनुमति/);
  assert.match(permState.bilingualGuidance.titleEn, /Permission|Sign-In/i);

  const unavailableState = resolveAssessmentCatalogState({
    dataLoading: false,
    dataError: 'Service unavailable',
    dataErrorType: 'unavailable',
    rawLiveTestsCount: 0,
    readyLiveTestsCount: 0,
    displayedTestsCount: 0,
    hasActiveFilters: false
  });
  assert.equal(unavailableState.status, 'error');
  assert.equal(unavailableState.errorKind, 'unavailable');
  assert.equal(unavailableState.summaryCountLabel, 'Unavailable');
  assert.ok(unavailableState.bilingualGuidance);
  assert.match(unavailableState.bilingualGuidance.titleHi, /अनुपलब्ध/);
  assert.match(unavailableState.bilingualGuidance.titleEn, /Unavailable/i);

  const emptyState = resolveAssessmentCatalogState({
    dataLoading: false,
    dataError: null,
    dataErrorType: null,
    rawLiveTestsCount: 0,
    readyLiveTestsCount: 0,
    displayedTestsCount: 0,
    hasActiveFilters: false
  });
  assert.equal(emptyState.status, 'empty');
  assert.equal(emptyState.errorKind, null);
  assert.ok(emptyState.bilingualGuidance);
  assert.match(emptyState.bilingualGuidance.titleHi, /कोई सक्रिय परीक्षा उपलब्ध नहीं/);
  assert.match(emptyState.bilingualGuidance.titleEn, /No Active Published Assessments/i);
});

test('resolveOfficialExamStartState blocks official exam start before entry when server is checking or unavailable while keeping Demo/Scorecard intact', async () => {
  const { resolveOfficialExamStartState, OFFICIAL_EXAM_SERVICE_UNAVAILABLE_MESSAGE, sanitizeStudentFacingError } =
    await import('./studentMetrics.ts');

  assert.deepEqual(
    resolveOfficialExamStartState({
      isDemo: false,
      attempted: false,
      hasQuestions: true,
      serverStatus: 'checking'
    }),
    { canStart: false, reason: 'server_checking', buttonLabel: 'Checking Service…' }
  );

  assert.deepEqual(
    resolveOfficialExamStartState({
      isDemo: false,
      attempted: false,
      hasQuestions: true,
      serverStatus: 'unavailable'
    }),
    { canStart: false, reason: 'server_unavailable', buttonLabel: 'Exam Service Offline' }
  );

  assert.deepEqual(
    resolveOfficialExamStartState({
      isDemo: false,
      attempted: false,
      hasQuestions: true,
      serverStatus: 'ready'
    }),
    { canStart: true, reason: 'ready', buttonLabel: 'Start Test' }
  );

  assert.deepEqual(
    resolveOfficialExamStartState({
      isDemo: false,
      attempted: true,
      hasQuestions: true,
      serverStatus: 'unavailable'
    }),
    { canStart: false, reason: 'attempted', buttonLabel: 'Scorecard' }
  );

  assert.deepEqual(
    resolveOfficialExamStartState({
      isDemo: true,
      attempted: false,
      hasQuestions: true,
      serverStatus: 'unavailable'
    }),
    { canStart: true, reason: 'ready', buttonLabel: 'Start Demo' }
  );

  const sanitized = sanitizeStudentFacingError(
    OFFICIAL_EXAM_SERVICE_UNAVAILABLE_MESSAGE,
    'fallback'
  );
  assert.equal(sanitized, OFFICIAL_EXAM_SERVICE_UNAVAILABLE_MESSAGE);
  assert.doesNotMatch(sanitized, /firebase|firestore|admin|credential|iam/i);
});

