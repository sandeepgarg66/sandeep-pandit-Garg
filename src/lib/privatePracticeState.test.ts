import test from 'node:test';
import assert from 'node:assert/strict';
import type { BookmarkedQuestion, Question, Test, TestAttempt } from '../types/quiz';
import {
  buildImmutableAttemptScorecard,
  commitReviewCacheUpdates,
  computePrivatePracticeScope,
  createEmptyReviewCache,
  pruneReviewCacheForOwner,
  reconcileActivePracticeSelection,
  resolveOwnerCompletedAttempts,
  resolveSafeExplanationDisplay,
  resolveVisibleBookmarks,
  resolveVisibleReviewedTests,
  shouldCommitAsyncReviewResult
} from './privatePracticeState';

function makeQuestion(id: string, overrides?: Partial<Question>): Question {
  return {
    id,
    testId: 'shared-exam-1',
    statement: `Question statement for ${id}`,
    options: { A: 'Opt A', B: 'Opt B', C: 'Opt C', D: 'Opt D' },
    correctAnswer: 'B',
    explanation: `Official explanation for ${id}`,
    subject: 'Polity',
    topic: 'Constitution',
    difficulty: 'Medium',
    marks: 2,
    ...overrides
  };
}

function makeTest(id: string, qId: string): Test {
  return {
    id,
    title: `Official Exam ${id}`,
    description: 'Test description',
    category: 'PYQ Test',
    subject: 'Polity',
    topic: 'Constitution',
    durationMinutes: 30,
    maxMarks: 2,
    marksPerCorrect: 2,
    negativeMarkingEnabled: false,
    negativeMarks: 0,
    status: 'Published',
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    totalQuestions: 1,
    hasPrivateAnswerKeys: true,
    questions: [makeQuestion(qId, { testId: id })]
  };
}

function makeAttempt(studentId: string, testId = 'shared-exam-1', overrides?: Partial<TestAttempt>): TestAttempt {
  return {
    id: `${testId}__${studentId}`,
    testId,
    testTitle: `Official Exam ${testId}`,
    category: 'PYQ Test',
    subject: 'Polity',
    studentId,
    studentName: `Student ${studentId}`,
    answers: { 'q-1': 'A' },
    questionStates: { 'q-1': 'answered' },
    correctCount: 1,
    wrongCount: 0,
    unansweredCount: 0,
    obtainedMarks: 2,
    maxMarks: 2,
    accuracy: 100,
    timeTakenSeconds: 120,
    startedAt: '2026-01-01T10:00:00.000Z',
    submittedAt: '2026-01-01T10:02:00.000Z',
    ...overrides
  };
}

test('computePrivatePracticeScope enforces sign-in, verified role, and non-suspended status', () => {
  assert.deepEqual(
    computePrivatePracticeScope({
      isAuthenticated: false,
      uid: 'user-a',
      verifiedRole: 'student',
      accountStatus: 'Active'
    }),
    { ownerKey: null, canAccessPrivateRecords: false, canAccessEducatorBank: false }
  );

  assert.deepEqual(
    computePrivatePracticeScope({
      isAuthenticated: true,
      uid: 'user-a',
      verifiedRole: null,
      accountStatus: 'Active'
    }),
    { ownerKey: null, canAccessPrivateRecords: false, canAccessEducatorBank: false }
  );

  assert.deepEqual(
    computePrivatePracticeScope({
      isAuthenticated: true,
      uid: 'user-a',
      verifiedRole: 'student',
      accountStatus: 'Suspended'
    }),
    { ownerKey: null, canAccessPrivateRecords: false, canAccessEducatorBank: false }
  );

  assert.deepEqual(
    computePrivatePracticeScope({
      isAuthenticated: true,
      uid: 'teacher-1',
      verifiedRole: 'teacher',
      accountStatus: 'Active',
      teacherStatus: 'Pending'
    }),
    { ownerKey: 'teacher-1', canAccessPrivateRecords: true, canAccessEducatorBank: false }
  );

  assert.deepEqual(
    computePrivatePracticeScope({
      isAuthenticated: true,
      uid: 'teacher-1',
      verifiedRole: 'teacher',
      accountStatus: 'Active',
      teacherStatus: 'Approved'
    }),
    { ownerKey: 'teacher-1', canAccessPrivateRecords: true, canAccessEducatorBank: true }
  );
});

test('Owner-scoped reviewed exam cache synchronously hides prior user data across shared exam IDs, sign-out, attempts shrink, role loss, and suspension', () => {
  const sharedTestId = 'shared-exam-1';
  const userATest = makeTest(sharedTestId, 'q-user-a-secret');
  const userBTest = makeTest(sharedTestId, 'q-user-b-secret');

  // 1. User A caches reviewed test for shared-exam-1
  let cache = createEmptyReviewCache('user-a');
  cache = commitReviewCacheUpdates({
    cache,
    expectedOwnerKey: 'user-a',
    allowedTestIds: new Set([sharedTestId]),
    updates: { [sharedTestId]: userATest }
  });
  assert.equal(
    resolveVisibleReviewedTests({
      cache,
      expectedOwnerKey: 'user-a',
      allowedTestIds: new Set([sharedTestId])
    })[sharedTestId]?.questions[0].id,
    'q-user-a-secret'
  );

  // 2. Immediate account switch to User B (BEFORE any effect prunes cache), with the EXACT same testId
  assert.deepEqual(
    resolveVisibleReviewedTests({
      cache,
      expectedOwnerKey: 'user-b',
      allowedTestIds: new Set([sharedTestId])
    }),
    {}
  );

  // 3. Sign-out -> synchronously hidden even though cache object still holds user-a entries
  assert.deepEqual(
    resolveVisibleReviewedTests({
      cache,
      expectedOwnerKey: null,
      allowedTestIds: new Set([sharedTestId])
    }),
    {}
  );

  // 4. Role loss or suspension -> scope ownerKey becomes null -> synchronously hidden
  const roleLostScope = computePrivatePracticeScope({
    isAuthenticated: true,
    uid: 'user-a',
    verifiedRole: null,
    accountStatus: 'Active'
  });
  assert.deepEqual(
    resolveVisibleReviewedTests({
      cache,
      expectedOwnerKey: roleLostScope.ownerKey,
      allowedTestIds: new Set([sharedTestId])
    }),
    {}
  );

  const suspendedScope = computePrivatePracticeScope({
    isAuthenticated: true,
    uid: 'user-a',
    verifiedRole: 'student',
    accountStatus: 'Suspended'
  });
  assert.deepEqual(
    resolveVisibleReviewedTests({
      cache,
      expectedOwnerKey: suspendedScope.ownerKey,
      allowedTestIds: new Set([sharedTestId])
    }),
    {}
  );

  // 5. Attempts shrink / revocation for same owner -> immediately hides revoked testId
  assert.deepEqual(
    resolveVisibleReviewedTests({
      cache,
      expectedOwnerKey: 'user-a',
      allowedTestIds: new Set()
    }),
    {}
  );
  cache = pruneReviewCacheForOwner(cache, 'user-a', new Set());
  assert.deepEqual(cache.testsById, {});

  // 6. User B writes their own test for the same shared ID without cross-contamination
  cache = commitReviewCacheUpdates({
    cache,
    expectedOwnerKey: 'user-b',
    allowedTestIds: new Set([sharedTestId]),
    updates: { [sharedTestId]: userBTest }
  });
  assert.equal(
    resolveVisibleReviewedTests({
      cache,
      expectedOwnerKey: 'user-b',
      allowedTestIds: new Set([sharedTestId])
    })[sharedTestId]?.questions[0].id,
    'q-user-b-secret'
  );
});

test('Delayed async review promises from prior user, epoch, or revoked attempt are discarded', async () => {
  const sharedTestId = 'shared-exam-1';
  let activeEpoch = 1;
  let activeOwnerKey: string | null = 'user-a';
  let allowedIds = new Set<string>([sharedTestId]);

  const delayedFetch = (delayMs: number, owner: string, epoch: number) =>
    new Promise<boolean>(resolve => {
      setTimeout(() => {
        const shouldCommit = shouldCommitAsyncReviewResult({
          requestEpoch: epoch,
          activeEpoch,
          requestOwnerKey: owner,
          activeOwnerKey,
          testId: sharedTestId,
          currentAllowedTestIds: allowedIds
        });
        resolve(shouldCommit);
      }, delayMs);
    });

  // Start User A slow fetch on epoch 1
  const userAPromise = delayedFetch(25, 'user-a', 1);

  // Switch to User B on epoch 2 BEFORE User A promise settles (even with shared testId!)
  activeEpoch = 2;
  activeOwnerKey = 'user-b';
  const userBPromise = delayedFetch(10, 'user-b', 2);

  assert.equal(await userBPromise, true);
  assert.equal(await userAPromise, false);

  // Revoke attempt while another fetch for User B is in-flight
  activeEpoch = 3;
  const userBRevokePromise = delayedFetch(15, 'user-b', 3);
  allowedIds = new Set<string>();
  assert.equal(await userBRevokePromise, false);

  // Suspend User B while fetch in-flight
  allowedIds = new Set<string>([sharedTestId]);
  activeEpoch = 4;
  const userBSuspendPromise = delayedFetch(15, 'user-b', 4);
  activeOwnerKey = null;
  assert.equal(await userBSuspendPromise, false);
});

test('resolveVisibleBookmarks syncs badge counts with practiceable questions and scopes strictly to active owner', () => {
  const qWithKey = makeQuestion('q-1', { correctAnswer: 'C' });
  const qWithoutKey = { ...makeQuestion('q-2'), correctAnswer: undefined } as unknown as Question;
  const qOtherUser = makeQuestion('q-3', { correctAnswer: 'A' });

  const mixedBookmarks: BookmarkedQuestion[] = [
    { userId: 'user-a', questionId: 'q-1', question: qWithKey, savedDate: 'Today' },
    { userId: 'user-a', questionId: 'q-2', question: qWithoutKey, savedDate: 'Today' },
    { userId: 'user-b', questionId: 'q-3', question: qOtherUser, savedDate: 'Today' }
  ];

  const userAResult = resolveVisibleBookmarks({
    canAccessPrivateRecords: true,
    ownerUid: 'user-a',
    bookmarks: mixedBookmarks
  });
  assert.equal(userAResult.ownedBookmarks.length, 2);
  assert.equal(userAResult.practiceableBookmarks.length, 1);
  assert.equal(userAResult.withheldKeyBookmarksCount, 1);
  assert.equal(userAResult.practiceableBookmarks[0].questionId, 'q-1');

  const signedOutResult = resolveVisibleBookmarks({
    canAccessPrivateRecords: false,
    ownerUid: null,
    bookmarks: mixedBookmarks
  });
  assert.equal(signedOutResult.ownedBookmarks.length, 0);
  assert.equal(signedOutResult.practiceableBookmarks.length, 0);
  assert.equal(signedOutResult.withheldKeyBookmarksCount, 0);
});

test('resolveSafeExplanationDisplay never returns blank text when explanation is missing or whitespace', () => {
  const blankQ = makeQuestion('q-blank', {
    correctAnswer: 'C',
    options: { A: 'Alpha', B: 'Beta', C: 'Gamma', D: 'Delta' },
    explanation: '   \n  '
  });
  const resolved = resolveSafeExplanationDisplay(blankQ);
  assert.equal(resolved.isFallback, true);
  assert.equal(resolved.correctOption, 'C');
  assert.match(resolved.explanationText, /Option C/);
  assert.match(resolved.explanationText, /Gamma/);

  const populatedQ = makeQuestion('q-real', { explanation: 'Article 14 ensures equality.' });
  const realResolved = resolveSafeExplanationDisplay(populatedQ);
  assert.equal(realResolved.isFallback, false);
  assert.equal(realResolved.explanationText, 'Article 14 ensures equality.');
});

test('reconcileActivePracticeSelection resets stale modal and invalid subject/topic filters synchronously', () => {
  const q1 = makeQuestion('q-1');
  const q2 = makeQuestion('q-2');

  const res = reconcileActivePracticeSelection({
    activeQuestion: q1,
    visibleQuestions: [q2],
    selectedSubject: 'DeletedSubject',
    availableSubjects: ['All', 'Polity'],
    selectedTopic: 'OldTopic',
    availableTopics: ['All', 'Constitution']
  });

  assert.equal(res.visibleActiveQuestion, null);
  assert.equal(res.activeSelectionInvalidated, true);
  assert.equal(res.safeSelectedSubject, 'All');
  assert.equal(res.safeSelectedTopic, 'All');
});

test('resolveOwnerCompletedAttempts and buildImmutableAttemptScorecard enforce owner isolation and score-only fields', () => {
  const userAAttempt = makeAttempt('user-a', 'exam-ended', { rank: 3, totalParticipants: 50 });
  const userBAttempt = makeAttempt('user-b', 'exam-ended');

  const filteredA = resolveOwnerCompletedAttempts({
    canAccessPrivateRecords: true,
    ownerUid: 'user-a',
    completedAttempts: [userAAttempt, userBAttempt]
  });
  assert.equal(filteredA.length, 1);
  assert.equal(filteredA[0].studentId, 'user-a');

  const card = buildImmutableAttemptScorecard(userAAttempt, 'user-a', false);
  assert.ok(card);
  assert.equal(card.scoreOnly, true);
  assert.equal(card.obtainedMarks, 2);
  assert.equal(card.rank, 3);
  assert.equal('answers' in card, false);
  assert.equal('questionStates' in card, false);

  assert.equal(buildImmutableAttemptScorecard(userAAttempt, 'user-b', false), null);
  assert.equal(buildImmutableAttemptScorecard(userAAttempt, 'user-a', true), null);
  assert.equal(buildImmutableAttemptScorecard(userAAttempt, null, false), null);
});
