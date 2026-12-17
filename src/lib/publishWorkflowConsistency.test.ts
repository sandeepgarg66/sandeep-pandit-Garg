import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Question, Test, TestAnswerKeyDoc } from '../types/quiz.ts';
import {
  evaluateCandidateTestEligibility,
  evaluateEducatorTestHealth,
  evaluateOfficialLaunchReadiness,
  prepareScheduleTestUpdate,
  prepareTestForApprovalAndPublish,
  summarizeLegacyMigrationWarnings
} from './testEligibility.ts';
import { checkPrivateAnswerKeyParity, splitTestForPrivateAnswerKeys } from './testAnswerKeys.ts';
import { prepareAppendQuestionsToTest } from './questionPersistence.ts';

function makeQuestion(idx: number, overrides: Partial<Question> = {}): Question {
  return {
    id: `q-${idx}`,
    statement: `Question statement ${idx}`,
    options: {
      A: `Option A ${idx}`,
      B: `Option B ${idx}`,
      C: `Option C ${idx}`,
      D: `Option D ${idx}`
    },
    correctAnswer: (['A', 'B', 'C', 'D'] as const)[(idx - 1) % 4],
    explanation: `Explanation ${idx}`,
    subject: 'Indian Polity & Governance',
    topic: 'Constitutional Framework',
    difficulty: 'Medium',
    marks: 1,
    ...overrides
  };
}

function makeTest(questions: Question[], overrides: Partial<Test> = {}): Test {
  const totalMarks = questions.reduce((sum, q) => sum + (q.marks ?? 1), 0);
  return {
    id: 'test-1',
    title: 'Polity Mock Assessment',
    description: 'Unit test assessment',
    category: 'Mock Test',
    subject: 'Indian Polity & Governance',
    topic: 'Constitutional Framework',
    durationMinutes: 30,
    totalQuestions: questions.length,
    maxMarks: totalMarks,
    marksPerCorrect: 1,
    negativeMarkingEnabled: true,
    negativeMarks: 0.25,
    createdBy: 'teacher-1',
    createdAt: '2026-06-01T00:00:00.000Z',
    teacherName: 'Kakashi',
    status: 'Pending Approval',
    approvalStatus: 'Pending',
    hasPrivateAnswerKeys: false,
    questions,
    ...overrides
  };
}

describe('publishWorkflowConsistency', () => {
  it('approves and migrates an inline (<=40 Qs) assessment cleanly while clearing stale rejection fields', () => {
    const q1 = makeQuestion(1, { marks: 1 });
    const q2 = makeQuestion(2, { marks: 2 });
    const rawTest = makeTest([q1, q2], {
      rejectedBy: 'old-admin',
      rejectedAt: '2026-01-01T00:00:00.000Z',
      rejectionReason: 'Old note',
      hasPrivateAnswerKeys: false
    });

    const plan = prepareTestForApprovalAndPublish({
      rawTest,
      effectiveQuestions: [q1, q2],
      rawKeyDoc: null,
      adminUid: 'admin-1',
      adminName: 'Hokage',
      approvedTimestamp: '2026-06-01T10:00:00.000Z'
    });

    assert.equal(plan.questionStorage, 'inline');
    assert.equal(plan.chunkCount, 0);
    assert.equal(plan.totalQuestions, 2);
    assert.equal(plan.maxMarks, 3);
    assert.equal(plan.marksPerCorrect, 1);
    assert.equal(plan.migratedLegacyKeys, true);
    assert.ok(plan.answerKeyWrite);
    assert.equal(plan.answerKeyWrite?.questionKeys['q-2'].marks, 2);

    assert.equal(plan.firestoreTestUpdate.status, 'Published');
    assert.equal(plan.firestoreTestUpdate.approvalStatus, 'Approved');
    assert.equal(plan.firestoreTestUpdate.hasPrivateAnswerKeys, true);
    assert.equal(plan.firestoreTestUpdate.rejectedBy, null);
    assert.equal(plan.firestoreTestUpdate.rejectionReason, null);

    const publicQuestions = plan.firestoreTestUpdate.questions as Array<Record<string, unknown>>;
    assert.equal(publicQuestions.length, 2);
    assert.equal('correctAnswer' in publicQuestions[0], false);
    assert.equal('explanation' in publicQuestions[0], false);

    // Local admin/educator React state keeps keys
    assert.equal(plan.statePatch.questions?.[0].correctAnswer, 'A');
    assert.equal(plan.statePatch.rejectedBy, undefined);
  });

  it('splits >40 questions into candidateChunks and empties inline public questions array', () => {
    const qs = Array.from({ length: 45 }, (_, idx) => makeQuestion(idx + 1));
    const rawTest = makeTest(qs, { totalQuestions: 10, maxMarks: 10 }); // stale metadata repaired on publish
    const split = splitTestForPrivateAnswerKeys(rawTest, '2026-06-01T00:00:00.000Z');

    const plan = prepareTestForApprovalAndPublish({
      rawTest: { ...rawTest, hasPrivateAnswerKeys: true, questionStorage: 'inline' },
      effectiveQuestions: qs,
      rawKeyDoc: split.answerKeyDoc,
      adminUid: 'admin-1',
      adminName: 'Hokage',
      approvedTimestamp: '2026-06-01T12:00:00.000Z'
    });

    assert.equal(plan.questionStorage, 'chunks');
    assert.equal(plan.chunkCount, 2);
    assert.equal(plan.totalQuestions, 45);
    assert.equal(plan.maxMarks, 45);
    assert.equal(plan.chunkWrites.length, 2);
    assert.equal(plan.chunkWrites[0].doc.questions.length, 40);
    assert.equal(plan.chunkWrites[1].doc.questions.length, 5);
    assert.equal((plan.firestoreTestUpdate.questions as unknown[]).length, 0);
    assert.equal('correctAnswer' in (plan.chunkWrites[0].doc.questions[0] as unknown as Record<string, unknown>), false);
    assert.equal(plan.statePatch.questions?.length, 45);
    assert.equal(plan.statePatch.questions?.[44].correctAnswer, 'A');
  });

  it('cleans up stale chunks when shrinking a previously chunked test back to <=40 questions', () => {
    const qs45 = Array.from({ length: 45 }, (_, idx) => makeQuestion(idx + 1));
    const split = splitTestForPrivateAnswerKeys(makeTest(qs45), '2026-06-01T00:00:00.000Z');
    const qs30 = qs45.slice(0, 30);

    const plan = prepareTestForApprovalAndPublish({
      rawTest: makeTest([], {
        hasPrivateAnswerKeys: true,
        questionStorage: 'chunks',
        chunkCount: 2,
        totalQuestions: 45,
        maxMarks: 45
      }),
      effectiveQuestions: qs30,
      rawKeyDoc: split.answerKeyDoc,
      adminUid: 'admin-1',
      adminName: 'Hokage',
      approvedTimestamp: '2026-06-01T12:00:00.000Z'
    });

    assert.equal(plan.questionStorage, 'inline');
    assert.equal(plan.chunkCount, 0);
    assert.equal(plan.totalQuestions, 30);
    assert.equal(plan.staleChunkIds.length, 5);
    assert.ok(plan.answerKeyWrite);
    assert.equal(plan.answerKeyWrite?.questionCount, 30);
  });

  it('rejects empty papers, Option E leaks inside A-D, invalid duration, and answer-key marks mismatches', () => {
    assert.throws(
      () =>
        prepareTestForApprovalAndPublish({
          rawTest: makeTest([]),
          effectiveQuestions: [],
          rawKeyDoc: null,
          adminUid: 'admin-1',
          adminName: 'Hokage',
          approvedTimestamp: '2026-06-01T00:00:00.000Z'
        }),
      /at least 1 valid MCQ/i
    );

    const leakQ = makeQuestion(1, {
      options: { A: 'One', B: 'Two', C: 'Three', D: 'Option E (Unattempted)' }
    });
    assert.throws(
      () =>
        prepareTestForApprovalAndPublish({
          rawTest: makeTest([leakQ]),
          effectiveQuestions: [leakQ],
          rawKeyDoc: null,
          adminUid: 'admin-1',
          adminName: 'Hokage',
          approvedTimestamp: '2026-06-01T00:00:00.000Z'
        }),
      /Option E/i
    );

    const q1 = makeQuestion(1, { marks: 2 });
    const mismatchedKeyDoc: TestAnswerKeyDoc = {
      testId: 'test-1',
      createdBy: 'teacher-1',
      updatedAt: '2026-06-01T00:00:00.000Z',
      questionCount: 1,
      questionKeys: {
        'q-1': { correctAnswer: 'A', explanation: 'Exp', marks: 1 }
      }
    };
    const parity = checkPrivateAnswerKeyParity({ id: 'test-1', questions: [q1] }, mismatchedKeyDoc);
    assert.equal(parity.valid, false);
    assert.equal(parity.mismatchType, 'marks_mismatch');

    assert.throws(
      () =>
        prepareTestForApprovalAndPublish({
          rawTest: makeTest([q1], { hasPrivateAnswerKeys: true }),
          effectiveQuestions: [q1],
          rawKeyDoc: mismatchedKeyDoc,
          adminUid: 'admin-1',
          adminName: 'Hokage',
          approvedTimestamp: '2026-06-01T00:00:00.000Z'
        }),
      /Marks mismatch on question/i
    );
  });

  it('prevents unhydrated chunk overwrite or silent Option A default and preserves Draft vs Pending Approval during append', () => {
    const incoming = [makeQuestion(41)];
    const nowMs = Date.parse('2026-06-01T00:00:00.000Z');

    // Empty questions array on a chunked/populated test must throw instead of truncating
    assert.throws(
      () =>
        prepareAppendQuestionsToTest({
          targetTest: makeTest([], {
            hasPrivateAnswerKeys: true,
            questionStorage: 'chunks',
            chunkCount: 1,
            totalQuestions: 40
          }),
          incomingQuestions: incoming,
          callerUid: 'teacher-1',
          callerIsAdmin: false,
          authorName: 'Kakashi',
          nowMs
        }),
      /not hydrated yet/i
    );

    // Stripped question missing correctAnswer must throw instead of silently defaulting to 'A'
    const strippedQ = makeQuestion(1);
    delete (strippedQ as unknown as Record<string, unknown>).correctAnswer;
    assert.throws(
      () =>
        prepareAppendQuestionsToTest({
          targetTest: makeTest([strippedQ], { hasPrivateAnswerKeys: true, totalQuestions: 1 }),
          incomingQuestions: [makeQuestion(2)],
          callerUid: 'teacher-1',
          callerIsAdmin: false,
          authorName: 'Kakashi',
          nowMs
        }),
      /Private answer keys for existing questions are missing/i
    );

    // Hydrated 40-question Published test appending 5 questions moves to Pending Approval for a non-admin teacher
    const qs40 = Array.from({ length: 40 }, (_, i) => makeQuestion(i + 1));
    const qs5 = Array.from({ length: 5 }, (_, i) => makeQuestion(41 + i));
    const appendedPublished = prepareAppendQuestionsToTest({
      targetTest: makeTest(qs40, {
        status: 'Published',
        approvalStatus: 'Approved',
        hasPrivateAnswerKeys: true,
        questionStorage: 'inline',
        totalQuestions: 40
      }),
      incomingQuestions: qs5,
      callerUid: 'teacher-1',
      callerIsAdmin: false,
      authorName: 'Kakashi',
      nowMs
    });
    assert.equal(appendedPublished.totalQuestions, 45);
    assert.equal(appendedPublished.maxMarks, 45);
    assert.equal(appendedPublished.marksPerCorrect, 1);
    assert.equal(appendedPublished.firestoreUpdatePayload.marksPerCorrect, 1);
    assert.equal(appendedPublished.nextStatus, 'Pending Approval');
    assert.equal(appendedPublished.movedFromPublishedToPending, true);

    const splitAppended = splitTestForPrivateAnswerKeys(
      { ...makeTest(appendedPublished.combinedQuestions), questions: appendedPublished.combinedQuestions },
      '2026-06-01T00:00:00.000Z'
    );
    assert.equal(splitAppended.sanitizedTest.questionStorage, 'chunks');
    assert.equal(splitAppended.sanitizedTest.chunkCount, 2);

    // Appending to a Draft preserves Draft status until educator explicitly submits for approval
    const appendedDraft = prepareAppendQuestionsToTest({
      targetTest: makeTest([makeQuestion(1)], { status: 'Draft', hasPrivateAnswerKeys: true }),
      incomingQuestions: [makeQuestion(2)],
      callerUid: 'teacher-1',
      callerIsAdmin: false,
      authorName: 'Kakashi',
      nowMs
    });
    assert.equal(appendedDraft.nextStatus, 'Draft');
    assert.equal(appendedDraft.movedFromPublishedToPending, false);
  });

  it('validates schedule windows and enforces Published status without bypassing review', () => {
    const draftTest = makeTest([makeQuestion(1)], { status: 'Draft', hasPrivateAnswerKeys: true });
    assert.throws(
      () =>
        prepareScheduleTestUpdate({
          test: draftTest,
          startDate: '2026-06-10T09:00',
          endDate: '2026-06-20T18:00'
        }),
      /Approve & Publish it first/i
    );

    const publishedTest = makeTest([makeQuestion(1)], {
      status: 'Published',
      hasPrivateAnswerKeys: true
    });
    assert.throws(
      () =>
        prepareScheduleTestUpdate({
          test: publishedTest,
          startDate: '2026-06-20T18:00',
          endDate: '2026-06-10T09:00'
        }),
      /earlier than or equal to/i
    );

    const schedule = prepareScheduleTestUpdate({
      test: publishedTest,
      startDate: '2026-06-10T09:00:00.000Z',
      endDate: '2026-06-20T18:00:00.000Z'
    });
    assert.equal(schedule.nextStatus, 'Published');

    const scheduledTest = makeTest([makeQuestion(1)], {
      status: schedule.nextStatus,
      hasPrivateAnswerKeys: true,
      startDate: schedule.startDate,
      endDate: schedule.endDate
    });

    const beforeWindow = evaluateCandidateTestEligibility(scheduledTest, {
      nowMs: Date.parse('2026-06-09T09:00:00.000Z')
    });
    assert.equal(beforeWindow.eligible, false);
    assert.ok(beforeWindow.reasons.includes('outside_schedule_window'));

    const insideWindow = evaluateCandidateTestEligibility(scheduledTest, {
      nowMs: Date.parse('2026-06-15T09:00:00.000Z')
    });
    assert.equal(insideWindow.eligible, true);
    assert.equal(evaluateEducatorTestHealth(scheduledTest, Date.parse('2026-06-09T09:00:00.000Z')).code, 'outside_schedule_window');
  });

  it('summarizes legacy migration warnings and distinguishes offline server vs unpublished catalog', () => {
    const legacyPub = makeTest([makeQuestion(1)], {
      id: 'legacy-pub',
      status: 'Published',
      hasPrivateAnswerKeys: false
    });
    const strippedKeyQ = makeQuestion(1);
    delete (strippedKeyQ as unknown as Record<string, unknown>).correctAnswer;
    const legacyPendingMissing = makeTest([strippedKeyQ], {
      id: 'legacy-pend',
      status: 'Pending Approval',
      hasPrivateAnswerKeys: false
    });
    const readyTest = makeTest([makeQuestion(1)], {
      id: 'ready-1',
      status: 'Published',
      hasPrivateAnswerKeys: true
    });
    const draftTest = makeTest([makeQuestion(1)], {
      id: 'draft-1',
      status: 'Draft',
      hasPrivateAnswerKeys: true
    });

    const summary = summarizeLegacyMigrationWarnings([
      legacyPub,
      legacyPendingMissing,
      readyTest,
      makeTest([], { id: 'archived-legacy', status: 'Archived', hasPrivateAnswerKeys: false })
    ]);
    assert.equal(summary.totalUnmigratedCount, 2);
    assert.equal(summary.publishedHiddenCount, 1);
    assert.equal(summary.pendingUnmigratedCount, 1);
    assert.equal(summary.migratableFromInlineCount, 1);
    assert.equal(summary.missingKeysCompletelyCount, 1);

    // Server offline WITH published ready test -> server_unavailable (NOT no_published_tests)
    const offlineWithTests = evaluateOfficialLaunchReadiness({
      tests: [readyTest],
      officialExamServerStatus: 'unavailable'
    });
    assert.equal(offlineWithTests.overallStatus, 'server_unavailable');
    assert.equal(offlineWithTests.serverStatus, 'unavailable');
    assert.equal(offlineWithTests.readyPublishedCount, 1);
    assert.ok(!offlineWithTests.blockerReasons.includes('no_published_tests'));

    // Server online WITH only Draft + Pending + Legacy Published -> no_published_tests (server ready)
    const onlineNoPublished = evaluateOfficialLaunchReadiness({
      tests: [draftTest, legacyPendingMissing, legacyPub],
      officialExamServerStatus: 'ready'
    });
    assert.equal(onlineNoPublished.overallStatus, 'no_published_tests');
    assert.equal(onlineNoPublished.serverStatus, 'ready');
    assert.equal(onlineNoPublished.readyPublishedCount, 0);
    assert.equal(onlineNoPublished.draftCount, 1);
    assert.equal(onlineNoPublished.pendingApprovalCount, 1);
    assert.ok(onlineNoPublished.blockerReasons.includes('unmigrated_legacy_keys'));

    // Server online WITH ready test -> ready
    const onlineReady = evaluateOfficialLaunchReadiness({
      tests: [readyTest, draftTest],
      officialExamServerStatus: 'ready'
    });
    assert.equal(onlineReady.overallStatus, 'ready');
    assert.equal(onlineReady.readyPublishedCount, 1);
  });
});
