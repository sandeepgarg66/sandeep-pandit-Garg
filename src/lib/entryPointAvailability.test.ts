import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveOfficialExamStartState,
  OfficialExamStartBlockReason
} from './studentMetrics';
import {
  resolveOfficialReviewFetchPlan,
  shouldCommitAsyncReviewResult,
  commitReviewCacheUpdates,
  createEmptyReviewCache,
  resolveVisibleBookmarks,
  hasPracticeAuthoritativeAnswerKey
} from './privatePracticeState';
import type { BookmarkedQuestion, Question, Test } from '../types/quiz';

function makeTestQuestion(id: string, overrides?: Partial<Question>): Question {
  return {
    id,
    testId: 'test-1',
    statement: `Question statement ${id}`,
    options: { A: 'A', B: 'B', C: 'C', D: 'D' },
    correctAnswer: 'A',
    explanation: `Explanation for ${id}`,
    subject: 'Polity',
    topic: 'Fundamental Rights',
    difficulty: 'Easy',
    marks: 2,
    ...overrides
  };
}

function makeFullTest(id: string, qId: string, hasKeys = true): Test {
  return {
    id,
    title: `Assessment ${id}`,
    description: 'Test description',
    category: 'Mock Test',
    subject: 'General Studies',
    topic: 'Polity',
    durationMinutes: 60,
    maxMarks: 2,
    marksPerCorrect: 2,
    negativeMarkingEnabled: false,
    negativeMarks: 0,
    status: 'Published',
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    totalQuestions: 1,
    hasPrivateAnswerKeys: hasKeys,
    questions: [makeTestQuestion(qId, { testId: id })]
  };
}

test('resolveOfficialExamStartState: correctly blocks 0-question, missing-key, checking, offline, and attempted exams', () => {
  // 1. 0-question assessment
  const zeroQResult = resolveOfficialExamStartState({
    isDemo: false,
    attempted: false,
    hasQuestions: false,
    serverStatus: 'ready',
    hasPrivateAnswerKeys: true
  });
  assert.deepEqual(zeroQResult, {
    canStart: false,
    reason: 'no_questions' as OfficialExamStartBlockReason,
    buttonLabel: 'Unavailable'
  });

  // 2. Missing-key assessment (unmigrated legacy keys)
  const missingKeyResult = resolveOfficialExamStartState({
    isDemo: false,
    attempted: false,
    hasQuestions: true,
    serverStatus: 'ready',
    hasPrivateAnswerKeys: false
  });
  assert.deepEqual(missingKeyResult, {
    canStart: false,
    reason: 'missing_keys' as OfficialExamStartBlockReason,
    buttonLabel: 'Awaiting Key Migration'
  });

  // 3. Server checking status
  const checkingResult = resolveOfficialExamStartState({
    isDemo: false,
    attempted: false,
    hasQuestions: true,
    serverStatus: 'checking',
    hasPrivateAnswerKeys: true
  });
  assert.deepEqual(checkingResult, {
    canStart: false,
    reason: 'server_checking' as OfficialExamStartBlockReason,
    buttonLabel: 'Checking Service…'
  });

  // 4. Server offline / unavailable status
  const offlineResult = resolveOfficialExamStartState({
    isDemo: false,
    attempted: false,
    hasQuestions: true,
    serverStatus: 'unavailable',
    hasPrivateAnswerKeys: true
  });
  assert.deepEqual(offlineResult, {
    canStart: false,
    reason: 'server_unavailable' as OfficialExamStartBlockReason,
    buttonLabel: 'Exam Service Offline'
  });

  // 5. Already attempted assessment
  const attemptedResult = resolveOfficialExamStartState({
    isDemo: false,
    attempted: true,
    hasQuestions: true,
    serverStatus: 'ready',
    hasPrivateAnswerKeys: true
  });
  assert.deepEqual(attemptedResult, {
    canStart: false,
    reason: 'attempted' as OfficialExamStartBlockReason,
    buttonLabel: 'Scorecard'
  });
});

test('resolveOfficialExamStartState: allows ready official and demo assessments', () => {
  // 1. Ready live assessment
  const readyResult = resolveOfficialExamStartState({
    isDemo: false,
    attempted: false,
    hasQuestions: true,
    serverStatus: 'ready',
    hasPrivateAnswerKeys: true
  });
  assert.deepEqual(readyResult, {
    canStart: true,
    reason: 'ready' as OfficialExamStartBlockReason,
    buttonLabel: 'Start Test'
  });

  // 2. Demo assessment is always startable even when server is offline
  const demoOfflineResult = resolveOfficialExamStartState({
    isDemo: true,
    attempted: false,
    hasQuestions: true,
    serverStatus: 'unavailable',
    hasPrivateAnswerKeys: false
  });
  assert.deepEqual(demoOfflineResult, {
    canStart: true,
    reason: 'ready' as OfficialExamStartBlockReason,
    buttonLabel: 'Start Demo'
  });

  // 3. Demo assessment when server is checking
  const demoCheckingResult = resolveOfficialExamStartState({
    isDemo: true,
    attempted: false,
    hasQuestions: true,
    serverStatus: 'checking'
  });
  assert.deepEqual(demoCheckingResult, {
    canStart: true,
    reason: 'ready' as OfficialExamStartBlockReason,
    buttonLabel: 'Start Demo'
  });
});

test('resolveOfficialReviewFetchPlan: avoids unnecessary review network calls when checking/offline, and recovers when ready', () => {
  const allowedTestIds = new Set(['test-1', 'test-2']);
  const emptyCached = new Set<string>();

  // 1. Offline server: NO review fetch dispatched
  const offlinePlan = resolveOfficialReviewFetchPlan({
    ownerKey: 'student-123',
    serverStatus: 'unavailable',
    allowedAttemptTestIds: allowedTestIds,
    cachedReviewedTestIds: emptyCached
  });
  assert.equal(offlinePlan.shouldFetch, false);
  assert.equal(offlinePlan.reason, 'server_offline');
  assert.deepEqual(offlinePlan.missingTestIds, []);

  // 2. Checking server: NO review fetch dispatched
  const checkingPlan = resolveOfficialReviewFetchPlan({
    ownerKey: 'student-123',
    serverStatus: 'checking',
    allowedAttemptTestIds: allowedTestIds,
    cachedReviewedTestIds: emptyCached
  });
  assert.equal(checkingPlan.shouldFetch, false);
  assert.equal(checkingPlan.reason, 'server_checking');
  assert.deepEqual(checkingPlan.missingTestIds, []);

  // 3. Server becomes ready: cleanly triggers recovery with missing IDs
  const readyPlan = resolveOfficialReviewFetchPlan({
    ownerKey: 'student-123',
    serverStatus: 'ready',
    allowedAttemptTestIds: allowedTestIds,
    cachedReviewedTestIds: emptyCached
  });
  assert.equal(readyPlan.shouldFetch, true);
  assert.equal(readyPlan.reason, 'ready');
  assert.deepEqual(readyPlan.missingTestIds.sort(), ['test-1', 'test-2']);

  // 4. Duplicate prevention: only missing tests are fetched
  const partialCachedPlan = resolveOfficialReviewFetchPlan({
    ownerKey: 'student-123',
    serverStatus: 'ready',
    allowedAttemptTestIds: allowedTestIds,
    cachedReviewedTestIds: new Set(['test-1'])
  });
  assert.equal(partialCachedPlan.shouldFetch, true);
  assert.deepEqual(partialCachedPlan.missingTestIds, ['test-2']);

  // 5. All cached: no calls dispatched
  const allCachedPlan = resolveOfficialReviewFetchPlan({
    ownerKey: 'student-123',
    serverStatus: 'ready',
    allowedAttemptTestIds: allowedTestIds,
    cachedReviewedTestIds: new Set(['test-1', 'test-2'])
  });
  assert.equal(allCachedPlan.shouldFetch, false);
  assert.equal(allCachedPlan.reason, 'all_cached');

  // 6. Signed out (no ownerKey) or no completed attempts: no calls dispatched
  assert.equal(
    resolveOfficialReviewFetchPlan({
      ownerKey: null,
      serverStatus: 'ready',
      allowedAttemptTestIds: allowedTestIds,
      cachedReviewedTestIds: emptyCached
    }).shouldFetch,
    false
  );
  assert.equal(
    resolveOfficialReviewFetchPlan({
      ownerKey: 'student-123',
      serverStatus: 'ready',
      allowedAttemptTestIds: new Set(),
      cachedReviewedTestIds: emptyCached
    }).shouldFetch,
    false
  );
});

test('StudentPractice async review protection: rejects stale cross-account callbacks during recovery', () => {
  const requestEpoch = 1;
  const activeEpoch = 2; // Epoch incremented due to user switch or logout

  const staleResult = shouldCommitAsyncReviewResult({
    requestEpoch,
    activeEpoch,
    requestOwnerKey: 'student-user-a',
    activeOwnerKey: 'student-user-b',
    testId: 'test-1',
    currentAllowedTestIds: new Set(['test-1'])
  });
  assert.equal(staleResult, false);

  const matchedResult = shouldCommitAsyncReviewResult({
    requestEpoch: 2,
    activeEpoch: 2,
    requestOwnerKey: 'student-user-a',
    activeOwnerKey: 'student-user-a',
    testId: 'test-1',
    currentAllowedTestIds: new Set(['test-1'])
  });
  assert.equal(matchedResult, true);

  // Committing update only stores data for the verified owner
  const cache = createEmptyReviewCache('student-user-a');
  const testDoc = makeFullTest('test-1', 'q-1');
  const updatedCache = commitReviewCacheUpdates({
    cache,
    expectedOwnerKey: 'student-user-a',
    allowedTestIds: new Set(['test-1']),
    updates: { 'test-1': testDoc }
  });
  assert.equal(updatedCache.ownerKey, 'student-user-a');
  assert.ok(updatedCache.testsById['test-1']);
});

test('Practice availability: bookmarks and practice questions remain independently usable even when exam server is offline', () => {
  const q1 = makeTestQuestion('q-bm-1', { correctAnswer: 'B' });
  const q2 = makeTestQuestion('q-bm-2', { correctAnswer: 'C' });

  const bookmarks: BookmarkedQuestion[] = [
    {
      userId: 'student-1',
      questionId: 'q-bm-1',
      savedDate: '2026-01-01T00:00:00.000Z',
      question: q1
    },
    {
      userId: 'student-1',
      questionId: 'q-bm-2',
      savedDate: '2026-01-02T00:00:00.000Z',
      question: q2
    }
  ];

  // Bookmarks resolve cleanly without any exam server dependency
  const { ownedBookmarks, practiceableBookmarks, withheldKeyBookmarksCount } = resolveVisibleBookmarks({
    canAccessPrivateRecords: true,
    ownerUid: 'student-1',
    bookmarks
  });

  assert.equal(ownedBookmarks.length, 2);
  assert.equal(practiceableBookmarks.length, 2);
  assert.equal(withheldKeyBookmarksCount, 0);
  assert.equal(hasPracticeAuthoritativeAnswerKey(q1), true);
  assert.equal(hasPracticeAuthoritativeAnswerKey(q2), true);
});
