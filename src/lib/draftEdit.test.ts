import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  CandidateQuestionChunkDoc,
  Question,
  Test,
  TestAnswerKeyDoc
} from '../types/quiz.ts';
import {
  OFFICIAL_NEW_TEST_MARKS_PER_CORRECT,
  OFFICIAL_NEW_TEST_NEGATIVE_MARKS
} from './questionMarks.ts';
import { splitTestForPrivateAnswerKeys } from './testAnswerKeys.ts';
import { prepareClonedTestDraft } from './testClone.ts';
import {
  DraftEditError,
  canTeacherEditDraftRow,
  executeTransactionalDraftUpdate,
  extractDraftConcurrencyToken,
  hasQuestionSnapshotDiverged,
  prepareEditableDraftState,
  validateDraftFormInputs,
  type DraftTransactionStore
} from './draftEdit.ts';

function makeQuestion(id: string, createdBy = 'teacher-1', marks = 2): Question {
  return {
    id,
    statement: `Sample question ${id}`,
    options: { A: 'Opt A', B: 'Opt B', C: 'Opt C', D: 'Opt D' },
    correctAnswer: id.endsWith('2') ? 'B' : 'A',
    explanation: `Explanation for ${id}`,
    subject: 'Indian Polity',
    topic: 'Parliament',
    difficulty: 'Medium',
    marks,
    createdBy,
    createdByName: 'Prof. Sharma'
  };
}

function makeManyQuestions(count: number, prefix = 'q', createdBy = 'teacher-1'): Question[] {
  return Array.from({ length: count }, (_, idx) => makeQuestion(`${prefix}-${idx + 1}`, createdBy, 2));
}

function createFakeTransactionalDb() {
  const tests = new Map<string, Test>();
  const answerKeys = new Map<string, TestAnswerKeyDoc>();
  const chunks = new Map<string, CandidateQuestionChunkDoc>();
  let txCount = 0;

  const chunkKey = (testId: string, chunkId: string) => `${testId}::${chunkId}`;

  const clone = <T>(v: T): T => structuredClone(v);

  const seedTest = (fullTest: Test, nowIso = '2026-01-01T00:00:00.000Z') => {
    const split = splitTestForPrivateAnswerKeys(fullTest, nowIso);
    tests.set(fullTest.id, clone(split.sanitizedTest));
    answerKeys.set(fullTest.id, clone(split.answerKeyDoc));
    for (const c of split.candidateChunks) {
      chunks.set(chunkKey(fullTest.id, c.chunkId), clone(c.doc));
    }
  };

  const getChunkListForTest = (testId: string): CandidateQuestionChunkDoc[] => {
    const list: CandidateQuestionChunkDoc[] = [];
    for (const [k, v] of chunks.entries()) {
      if (k.startsWith(`${testId}::`)) {
        list.push(clone(v));
      }
    }
    return list.sort((a, b) => a.chunkIndex - b.chunkIndex);
  };

  const store: DraftTransactionStore = {
    runTransaction: async fn => {
      txCount += 1;
      const pendingTestUpdates: Array<{ id: string; data: Record<string, unknown> }> = [];
      const pendingKeySets: Array<{ id: string; data: TestAnswerKeyDoc }> = [];
      const pendingChunkSets: Array<{ testId: string; chunkId: string; data: CandidateQuestionChunkDoc }> = [];
      const pendingChunkDeletes: Array<{ testId: string; chunkId: string }> = [];
      let writeStarted = false;

      const result = await fn({
        getTest: async id => {
          assert.equal(writeStarted, false, 'Firestore tx requires all reads before writes');
          const row = tests.get(id);
          return row ? clone(row) : null;
        },
        getAnswerKey: async id => {
          assert.equal(writeStarted, false, 'Firestore tx requires all reads before writes');
          const row = answerKeys.get(id);
          return row ? clone(row) : null;
        },
        getChunk: async (testId, chunkId) => {
          assert.equal(writeStarted, false, 'Firestore tx requires all reads before writes');
          const row = chunks.get(chunkKey(testId, chunkId));
          return row ? clone(row) : null;
        },
        updateTest: (id, data) => {
          writeStarted = true;
          pendingTestUpdates.push({ id, data: clone(data) });
        },
        setAnswerKey: (id, data) => {
          writeStarted = true;
          pendingKeySets.push({ id, data: clone(data) });
        },
        setChunk: (testId, chunkId, data) => {
          writeStarted = true;
          pendingChunkSets.push({ testId, chunkId, data: clone(data) });
        },
        deleteChunk: (testId, chunkId) => {
          writeStarted = true;
          pendingChunkDeletes.push({ testId, chunkId });
        }
      });

      // Commit atomically ONLY if callback did not throw
      for (const u of pendingTestUpdates) {
        const existing = tests.get(u.id);
        assert.ok(existing, `Cannot update missing test ${u.id}`);
        tests.set(u.id, { ...existing, ...(u.data as Partial<Test>) });
      }
      for (const k of pendingKeySets) {
        answerKeys.set(k.id, k.data);
      }
      for (const s of pendingChunkSets) {
        chunks.set(chunkKey(s.testId, s.chunkId), s.data);
      }
      for (const d of pendingChunkDeletes) {
        chunks.delete(chunkKey(d.testId, d.chunkId));
      }

      return result;
    }
  };

  return {
    tests,
    answerKeys,
    chunks,
    seedTest,
    getChunkListForTest,
    getTxCount: () => txCount,
    store
  };
}

test('full lifecycle: copy draft -> save -> reopen -> edit & save same ID -> reopen -> submit same ID -> admin queue & locked', async () => {
  const db = createFakeTransactionalDb();

  // Original published official assessment keeps its legacy +2 / -0.5 marking scheme untouched
  const publishedSource: Test = {
    id: 'test-published-legacy',
    title: 'Polity Legacy Official Paper',
    description: 'Published legacy paper',
    category: 'Mock Test',
    subject: 'Indian Polity',
    topic: 'Constitution',
    durationMinutes: 60,
    totalQuestions: 2,
    maxMarks: 4,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    approvalStatus: 'Approved',
    approvedBy: 'admin-1',
    approvedByName: 'Chief Admin',
    approvedAt: '2025-12-01T00:00:00.000Z',
    createdBy: 'teacher-1',
    teacherName: 'Prof. Sharma',
    createdAt: '2025-11-28T00:00:00.000Z',
    questions: [makeQuestion('q-1'), makeQuestion('q-2')]
  };
  db.seedTest(publishedSource, '2025-12-01T00:00:00.000Z');

  // 1. Copy Test produces an unsaved Draft with (Copy) and Phase 55 fixed scheme (+1 / -0.33)
  const cloneResult = prepareClonedTestDraft({
    sourceTest: db.tests.get('test-published-legacy'),
    answerKeyDoc: db.answerKeys.get('test-published-legacy'),
    viewerUid: 'teacher-1',
    fallbackTeacherName: 'Prof. Sharma'
  });
  assert.equal(cloneResult.ok, true);
  assert.equal(cloneResult.draft.title, 'Polity Legacy Official Paper (Copy)');
  assert.equal(cloneResult.draft.marksPerCorrect, OFFICIAL_NEW_TEST_MARKS_PER_CORRECT);
  assert.equal(cloneResult.draft.negativeMarks, OFFICIAL_NEW_TEST_NEGATIVE_MARKS);
  assert.equal(cloneResult.draft.maxMarks, 2);

  // 2. Teacher saves the copied draft under a brand-new Draft ID
  const draftId = 'test-draft-copy-1';
  const savedCopyDoc: Test = {
    ...cloneResult.draft,
    id: draftId,
    createdBy: 'teacher-1',
    teacherName: 'Prof. Sharma',
    createdAt: '2026-01-01T01:00:00.000Z',
    submittedAt: '2026-01-01T01:00:00.000Z',
    approvalStatus: 'Pending'
  };
  db.seedTest(savedCopyDoc, '2026-01-01T01:00:00.000Z');
  assert.equal(db.tests.size, 2);

  // Eligibility: published row NOT draft-editable; saved copy Draft IS draft-editable
  assert.equal(canTeacherEditDraftRow(db.tests.get('test-published-legacy'), 'teacher-1'), false);
  assert.equal(canTeacherEditDraftRow(db.tests.get(draftId), 'teacher-1'), true);
  assert.equal(canTeacherEditDraftRow(db.tests.get(draftId), 'teacher-2'), false);

  // 3. Reopen the saved Copy Draft via Edit Draft (even if bank entries were edited/deleted!)
  const openedDraft = prepareEditableDraftState({
    sourceTest: db.tests.get(draftId),
    answerKeyDoc: db.answerKeys.get(draftId),
    viewerUid: 'teacher-1',
    fallbackTeacherName: 'Prof. Sharma'
  });
  assert.equal(openedDraft.ok, true);
  assert.equal(openedDraft.draft.id, draftId);
  assert.equal(openedDraft.draft.title, 'Polity Legacy Official Paper (Copy)'); // NO double "(Copy)"!
  assert.deepEqual(
    openedDraft.draft.questions.map(q => q.id),
    ['q-1', 'q-2']
  );

  // 4. Edit metadata, remove q-1, add q-3, reorder [q-3, q-2], Save Changes -> SAME ID, stays Draft
  const editedQuestions = [makeQuestion('q-3', 'teacher-1', 5), openedDraft.draft.questions[1]];
  const saveResult = await executeTransactionalDraftUpdate({
    testId: draftId,
    callerUid: 'teacher-1',
    callerName: 'Prof. Sharma',
    targetStatus: 'Draft',
    expectedConcurrency: openedDraft.draft.concurrencyToken,
    nowIso: '2026-01-01T02:00:00.000Z',
    draftPayload: {
      title: 'Polity Revised Draft',
      description: 'Updated description',
      category: 'Weekly Test',
      subject: 'Indian Polity',
      topic: 'Union Executive',
      durationMinutes: 30,
      questions: editedQuestions
    },
    store: db.store
  });

  assert.equal(db.tests.size, 2); // NO duplicate test created!
  assert.equal(saveResult.updatedTest.id, draftId);
  assert.equal(saveResult.updatedTest.status, 'Draft');
  assert.equal(saveResult.updatedTest.draftVersion, 1);
  assert.equal(saveResult.updatedTest.marksPerCorrect, OFFICIAL_NEW_TEST_MARKS_PER_CORRECT);
  assert.equal(saveResult.updatedTest.negativeMarks, OFFICIAL_NEW_TEST_NEGATIVE_MARKS);
  assert.equal(saveResult.updatedTest.maxMarks, 2);
  assert.deepEqual(
    db.tests.get(draftId)?.questions.map(q => q.id),
    ['q-3', 'q-2']
  );

  // Legacy published paper completely untouched!
  const legacyAfter = db.tests.get('test-published-legacy')!;
  assert.equal(legacyAfter.status, 'Published');
  assert.equal(legacyAfter.marksPerCorrect, 2);
  assert.equal(legacyAfter.negativeMarks, 0.5);
  assert.equal(legacyAfter.maxMarks, 4);

  // 5. Reopen saved draft and Submit for Admin Approval -> SAME ID, Pending Approval
  const reopened = prepareEditableDraftState({
    sourceTest: db.tests.get(draftId),
    answerKeyDoc: db.answerKeys.get(draftId),
    viewerUid: 'teacher-1'
  });
  assert.equal(reopened.ok, true);
  assert.equal(reopened.draft.title, 'Polity Revised Draft');
  assert.equal(reopened.draft.concurrencyToken.draftVersion, 1);

  const submitResult = await executeTransactionalDraftUpdate({
    testId: draftId,
    callerUid: 'teacher-1',
    callerName: 'Prof. Sharma',
    targetStatus: 'Pending Approval',
    expectedConcurrency: reopened.draft.concurrencyToken,
    nowIso: '2026-01-01T03:00:00.000Z',
    draftPayload: {
      title: 'Polity Final Draft',
      description: 'Ready for admin review',
      category: 'Weekly Test',
      subject: 'Indian Polity',
      topic: 'Union Executive',
      durationMinutes: 30,
      questions: reopened.draft.questions
    },
    store: db.store
  });

  assert.equal(db.tests.size, 2); // Still NO duplicate test created!
  assert.equal(submitResult.updatedTest.id, draftId);
  assert.equal(submitResult.updatedTest.status, 'Pending Approval');
  assert.equal(submitResult.updatedTest.approvalStatus, 'Pending');
  assert.equal(submitResult.updatedTest.draftVersion, 2);
  assert.equal(db.tests.get(draftId)?.approvedBy, null);
  assert.equal(db.tests.get(draftId)?.approvedAt, null);

  // Visible in admin approval queue predicate (`status === 'Pending Approval'`)
  const pendingQueue = Array.from(db.tests.values()).filter(t => t.status === 'Pending Approval');
  assert.deepEqual(pendingQueue.map(t => t.id), [draftId]);

  // No longer draft-editable in catalog OR openable OR updatable
  assert.equal(canTeacherEditDraftRow(db.tests.get(draftId), 'teacher-1'), false);
  const lockedOpen = prepareEditableDraftState({
    sourceTest: db.tests.get(draftId),
    answerKeyDoc: db.answerKeys.get(draftId),
    viewerUid: 'teacher-1'
  });
  assert.equal(lockedOpen.ok, false);

  await assert.rejects(
    () =>
      executeTransactionalDraftUpdate({
        testId: draftId,
        callerUid: 'teacher-1',
        targetStatus: 'Draft',
        draftPayload: {
          title: 'Sneaky Overwrite',
          description: 'Must fail',
          category: 'Daily Test',
          subject: 'Polity',
          topic: 'Test',
          durationMinutes: 15,
          questions: reopened.draft.questions
        },
        store: db.store
      }),
    (err: unknown) => err instanceof DraftEditError && err.code === 'NOT_DRAFT'
  );
});

test('stale-edit conflict detection preserves server state and allows retry after reload', async () => {
  const db = createFakeTransactionalDb();
  db.seedTest({
    id: 'draft-stale-1',
    title: 'Initial Draft',
    description: 'v0',
    category: 'Daily Test',
    subject: 'History',
    topic: 'Modern',
    durationMinutes: 20,
    totalQuestions: 2,
    maxMarks: 2,
    marksPerCorrect: 1,
    negativeMarkingEnabled: true,
    negativeMarks: 0.33,
    status: 'Draft',
    approvalStatus: 'Pending',
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions: [makeQuestion('q-1'), makeQuestion('q-2')]
  });

  // Tab A and Tab B both open version 0
  const tabAToken = extractDraftConcurrencyToken(db.tests.get('draft-stale-1')!);
  const tabBToken = extractDraftConcurrencyToken(db.tests.get('draft-stale-1')!);

  // Tab B saves first -> version 1
  await executeTransactionalDraftUpdate({
    testId: 'draft-stale-1',
    callerUid: 'teacher-1',
    targetStatus: 'Draft',
    expectedConcurrency: tabBToken,
    nowIso: '2026-01-01T01:00:00.000Z',
    draftPayload: {
      title: 'Tab B Saved Title',
      description: 'Tab B edit',
      category: 'Daily Test',
      subject: 'History',
      topic: 'Modern',
      durationMinutes: 25,
      questions: [makeQuestion('q-1'), makeQuestion('q-2')]
    },
    store: db.store
  });

  // Tab A tries to save stale token -> rejected with STALE_DRAFT, Tab B data untouched
  await assert.rejects(
    () =>
      executeTransactionalDraftUpdate({
        testId: 'draft-stale-1',
        callerUid: 'teacher-1',
        targetStatus: 'Draft',
        expectedConcurrency: tabAToken,
        nowIso: '2026-01-01T01:05:00.000Z',
        draftPayload: {
          title: 'Tab A Stale Title',
          description: 'Would clobber Tab B',
          category: 'Daily Test',
          subject: 'History',
          topic: 'Modern',
          durationMinutes: 30,
          questions: [makeQuestion('q-1')]
        },
        store: db.store
      }),
    (err: unknown) => err instanceof DraftEditError && err.code === 'STALE_DRAFT'
  );

  assert.equal(db.tests.get('draft-stale-1')?.title, 'Tab B Saved Title');
  assert.equal(db.tests.get('draft-stale-1')?.draftVersion, 1);

  // Retry after refreshing concurrency token succeeds cleanly
  const refreshedToken = extractDraftConcurrencyToken(db.tests.get('draft-stale-1')!);
  const retried = await executeTransactionalDraftUpdate({
    testId: 'draft-stale-1',
    callerUid: 'teacher-1',
    targetStatus: 'Draft',
    expectedConcurrency: refreshedToken,
    nowIso: '2026-01-01T01:10:00.000Z',
    draftPayload: {
      title: 'Tab A Rebased Title',
      description: 'Merged cleanly',
      category: 'Daily Test',
      subject: 'History',
      topic: 'Modern',
      durationMinutes: 30,
      questions: [makeQuestion('q-1'), makeQuestion('q-2'), makeQuestion('q-3')]
    },
    store: db.store
  });
  assert.equal(retried.updatedDraftVersion, 2);
  assert.equal(db.tests.get('draft-stale-1')?.title, 'Tab A Rebased Title');
});

test('concurrent status transitions (Scheduled / Published / Pending) block draft save atomically', async () => {
  for (const status of ['Pending Approval', 'Published', 'Scheduled', 'Rejected', 'Archived'] as const) {
    const db = createFakeTransactionalDb();
    db.seedTest({
      id: `draft-status-${status}`,
      title: 'Protected Test',
      description: 'desc',
      category: 'Daily Test',
      subject: 'Polity',
      topic: 'Topic',
      durationMinutes: 15,
      totalQuestions: 1,
      maxMarks: 1,
      marksPerCorrect: 1,
      negativeMarkingEnabled: true,
      negativeMarks: 0.33,
      status,
      createdBy: 'teacher-1',
      createdAt: '2026-01-01T00:00:00.000Z',
      questions: [makeQuestion('q-1')]
    });

    await assert.rejects(
      () =>
        executeTransactionalDraftUpdate({
          testId: `draft-status-${status}`,
          callerUid: 'teacher-1',
          targetStatus: 'Pending Approval',
          draftPayload: {
            title: 'Attempted overwrite',
            description: 'desc',
            category: 'Daily Test',
            subject: 'Polity',
            topic: 'Topic',
            durationMinutes: 15,
            questions: [makeQuestion('q-1')]
          },
          store: db.store
        }),
      (err: unknown) => err instanceof DraftEditError && err.code === 'NOT_DRAFT'
    );
    assert.equal(db.tests.get(`draft-status-${status}`)?.title, 'Protected Test');
  }
});

test('ownership, auth, answer key mismatch, and incomplete hydration all fail closed', async () => {
  const db = createFakeTransactionalDb();
  db.seedTest({
    id: 'draft-owner-1',
    title: 'Teacher 1 Draft',
    description: 'desc',
    category: 'Daily Test',
    subject: 'Geography',
    topic: 'Rivers',
    durationMinutes: 15,
    totalQuestions: 2,
    maxMarks: 2,
    marksPerCorrect: 1,
    negativeMarkingEnabled: true,
    negativeMarks: 0.33,
    status: 'Draft',
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions: [makeQuestion('q-1', 'teacher-1'), makeQuestion('q-2', 'teacher-1')]
  });

  // Other teacher cannot open or update
  assert.equal(
    prepareEditableDraftState({
      sourceTest: db.tests.get('draft-owner-1'),
      answerKeyDoc: db.answerKeys.get('draft-owner-1'),
      viewerUid: 'teacher-2'
    }).ok,
    false
  );
  await assert.rejects(
    () =>
      executeTransactionalDraftUpdate({
        testId: 'draft-owner-1',
        callerUid: 'teacher-2',
        targetStatus: 'Draft',
        draftPayload: {
          title: 'Hijacked',
          description: 'desc',
          category: 'Daily Test',
          subject: 'Geography',
          topic: 'Rivers',
          durationMinutes: 15,
          questions: [makeQuestion('q-1', 'teacher-2')]
        },
        store: db.store
      }),
    (err: unknown) => err instanceof DraftEditError && err.code === 'UNAUTHORIZED'
  );

  // Missing auth rejected
  await assert.rejects(
    () =>
      executeTransactionalDraftUpdate({
        testId: 'draft-owner-1',
        callerUid: '',
        targetStatus: 'Draft',
        draftPayload: {
          title: 'No Auth',
          description: 'desc',
          category: 'Daily Test',
          subject: 'Geography',
          topic: 'Rivers',
          durationMinutes: 15,
          questions: [makeQuestion('q-1')]
        },
        store: db.store
      }),
    (err: unknown) => err instanceof DraftEditError && err.code === 'UNAUTHENTICATED'
  );

  // Foreign question inside payload rejected
  await assert.rejects(
    () =>
      executeTransactionalDraftUpdate({
        testId: 'draft-owner-1',
        callerUid: 'teacher-1',
        targetStatus: 'Draft',
        draftPayload: {
          title: 'Foreign Q',
          description: 'desc',
          category: 'Daily Test',
          subject: 'Geography',
          topic: 'Rivers',
          durationMinutes: 15,
          questions: [makeQuestion('q-1', 'teacher-1'), makeQuestion('q-2', 'other-teacher')]
        },
        store: db.store
      }),
    (err: unknown) => err instanceof DraftEditError && err.code === 'UNAUTHORIZED'
  );

  // Mismatched answerKeyDoc owner fails closed inside transaction
  const tamperedKey = structuredClone(db.answerKeys.get('draft-owner-1')!);
  tamperedKey.createdBy = 'teacher-2';
  db.answerKeys.set('draft-owner-1', tamperedKey);

  await assert.rejects(
    () =>
      executeTransactionalDraftUpdate({
        testId: 'draft-owner-1',
        callerUid: 'teacher-1',
        targetStatus: 'Draft',
        draftPayload: {
          title: 'Key Mismatch',
          description: 'desc',
          category: 'Daily Test',
          subject: 'Geography',
          topic: 'Rivers',
          durationMinutes: 15,
          questions: [makeQuestion('q-1', 'teacher-1')]
        },
        store: db.store
      }),
    (err: unknown) => err instanceof DraftEditError && err.code === 'KEY_OWNERSHIP_MISMATCH'
  );

  // Missing chunked questions fail closed on open
  const chunkedDraft: Test = {
    id: 'draft-chunked-missing',
    title: 'Long Draft',
    description: 'desc',
    category: 'Mock Test',
    subject: 'GS',
    topic: 'All',
    durationMinutes: 90,
    totalQuestions: 55,
    maxMarks: 55,
    marksPerCorrect: 1,
    negativeMarkingEnabled: true,
    negativeMarks: 0.33,
    status: 'Draft',
    questionStorage: 'chunks',
    chunkCount: 2,
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions: []
  };
  const partialLoaded = prepareEditableDraftState({
    sourceTest: chunkedDraft,
    answerKeyDoc: {
      testId: 'draft-chunked-missing',
      createdBy: 'teacher-1',
      questionKeys: {},
      questionCount: 55,
      updatedAt: '2026-01-01T00:00:00.000Z'
    },
    loadedQuestions: makeManyQuestions(40),
    viewerUid: 'teacher-1'
  });
  assert.equal(partialLoaded.ok, false);
});

test('chunk transitions: inline->chunks, shrink chunks deleting only stale chunks, and chunks->inline cleanup', async () => {
  const db = createFakeTransactionalDb();
  const id = 'draft-chunks-life';
  db.seedTest({
    id,
    title: 'Expandable Draft',
    description: 'Starts inline',
    category: 'Mock Test',
    subject: 'GS',
    topic: 'Mixed',
    durationMinutes: 60,
    totalQuestions: 3,
    maxMarks: 3,
    marksPerCorrect: 1,
    negativeMarkingEnabled: true,
    negativeMarks: 0.33,
    status: 'Draft',
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions: makeManyQuestions(3, 'init')
  });

  // 1. Inline (3) -> Chunked (95 => 3 chunks: 0, 1, 2)
  const r1 = await executeTransactionalDraftUpdate({
    testId: id,
    callerUid: 'teacher-1',
    targetStatus: 'Draft',
    nowIso: '2026-01-01T01:00:00.000Z',
    draftPayload: {
      title: '95Q Draft',
      description: 'Expanded',
      category: 'Mock Test',
      subject: 'GS',
      topic: 'Mixed',
      durationMinutes: 120,
      questions: makeManyQuestions(95, 'big')
    },
    store: db.store
  });
  assert.equal(r1.storageMode, 'chunks');
  assert.deepEqual(r1.writtenChunkIds, ['0', '1', '2']);
  assert.deepEqual(r1.deletedStaleChunkIds, []);
  assert.equal(db.tests.get(id)?.questionStorage, 'chunks');
  assert.equal(db.tests.get(id)?.chunkCount, 3);
  assert.equal(db.tests.get(id)?.questions.length, 0);
  assert.equal(db.tests.get(id)?.maxMarks, 95);
  assert.equal(db.tests.get(id)?.marksPerCorrect, 1);
  assert.equal(db.tests.get(id)?.negativeMarks, 0.33);
  assert.equal(db.getChunkListForTest(id).length, 3);
  assert.equal(db.answerKeys.get(id)?.questionCount, 95);

  // 2. Chunked (95 => 3 chunks) -> Chunked (50 => 2 chunks): deletes stale chunk '2' ONLY
  const r2 = await executeTransactionalDraftUpdate({
    testId: id,
    callerUid: 'teacher-1',
    targetStatus: 'Draft',
    expectedConcurrency: extractDraftConcurrencyToken(db.tests.get(id)!),
    nowIso: '2026-01-01T02:00:00.000Z',
    draftPayload: {
      title: '50Q Draft',
      description: 'Shrunk',
      category: 'Mock Test',
      subject: 'GS',
      topic: 'Mixed',
      durationMinutes: 60,
      questions: makeManyQuestions(50, 'med')
    },
    store: db.store
  });
  assert.equal(r2.storageMode, 'chunks');
  assert.deepEqual(r2.writtenChunkIds, ['0', '1']);
  assert.deepEqual(r2.deletedStaleChunkIds, ['2']);
  assert.deepEqual(
    db.getChunkListForTest(id).map(c => c.chunkIndex),
    [0, 1]
  );
  assert.equal(db.tests.get(id)?.chunkCount, 2);
  assert.equal(db.tests.get(id)?.maxMarks, 50);

  // 3. Chunked (50 => 2 chunks) -> Inline (10): sets chunkCount=0 and deletes stale chunks '0' & '1'
  const r3 = await executeTransactionalDraftUpdate({
    testId: id,
    callerUid: 'teacher-1',
    targetStatus: 'Pending Approval',
    expectedConcurrency: extractDraftConcurrencyToken(db.tests.get(id)!),
    nowIso: '2026-01-01T03:00:00.000Z',
    draftPayload: {
      title: '10Q Final Draft',
      description: 'Back to inline',
      category: 'Daily Test',
      subject: 'GS',
      topic: 'Mixed',
      durationMinutes: 15,
      questions: makeManyQuestions(10, 'small')
    },
    store: db.store
  });
  assert.equal(r3.storageMode, 'inline');
  assert.deepEqual(r3.writtenChunkIds, []);
  assert.deepEqual(r3.deletedStaleChunkIds, ['0', '1']);
  assert.equal(db.getChunkListForTest(id).length, 0);
  assert.equal(db.tests.get(id)?.questionStorage, 'inline');
  assert.equal(db.tests.get(id)?.chunkCount, 0);
  assert.equal(db.tests.get(id)?.questions.length, 10);
  assert.equal(db.tests.get(id)?.maxMarks, 10);
  assert.equal(db.tests.get(id)?.status, 'Pending Approval');
  assert.equal(db.answerKeys.get(id)?.questionCount, 10);
});

test('missing private key doc blocks update when freshTest.hasPrivateAnswerKeys is true', async () => {
  const db = createFakeTransactionalDb();
  const id = 'draft-missing-key-doc';
  db.seedTest({
    id,
    title: 'Draft With Missing Key',
    description: 'desc',
    category: 'Daily Test',
    subject: 'Polity',
    topic: 'Rights',
    durationMinutes: 15,
    totalQuestions: 1,
    maxMarks: 1,
    marksPerCorrect: 1,
    negativeMarkingEnabled: true,
    negativeMarks: 0.33,
    status: 'Draft',
    hasPrivateAnswerKeys: true,
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions: [makeQuestion('q-1', 'teacher-1')]
  });
  db.answerKeys.delete(id);

  await assert.rejects(
    () =>
      executeTransactionalDraftUpdate({
        testId: id,
        callerUid: 'teacher-1',
        targetStatus: 'Draft',
        draftPayload: {
          title: 'Should Fail',
          description: 'desc',
          category: 'Daily Test',
          subject: 'Polity',
          topic: 'Rights',
          durationMinutes: 15,
          questions: [makeQuestion('q-1', 'teacher-1')]
        },
        store: db.store
      }),
    (err: unknown) => err instanceof DraftEditError && err.code === 'KEY_MISSING'
  );
  assert.equal(db.tests.get(id)?.title, 'Draft With Missing Key');
  assert.equal(db.answerKeys.has(id), false);
});

test('validateDraftFormInputs enforces required title/description/subject/topic and integer 5-180 minutes', () => {
  const base = {
    title: 'Valid Paper',
    description: 'Guidelines',
    subject: 'Polity',
    topic: 'Parliament',
    durationMinutes: '30'
  };
  assert.deepEqual(validateDraftFormInputs(base), { valid: true, durationMinutes: 30 });
  assert.deepEqual(validateDraftFormInputs({ ...base, durationMinutes: 5 }), { valid: true, durationMinutes: 5 });
  assert.deepEqual(validateDraftFormInputs({ ...base, durationMinutes: 180 }), { valid: true, durationMinutes: 180 });

  assert.equal(validateDraftFormInputs({ ...base, title: '   ' }).valid, false);
  assert.equal(validateDraftFormInputs({ ...base, description: '' }).valid, false);
  assert.equal(validateDraftFormInputs({ ...base, subject: ' ' }).valid, false);
  assert.equal(validateDraftFormInputs({ ...base, topic: '' }).valid, false);
  assert.equal(validateDraftFormInputs({ ...base, durationMinutes: '' }).valid, false);
  assert.equal(validateDraftFormInputs({ ...base, durationMinutes: '4' }).valid, false);
  assert.equal(validateDraftFormInputs({ ...base, durationMinutes: '181' }).valid, false);
  assert.equal(validateDraftFormInputs({ ...base, durationMinutes: '12.5' }).valid, false);
  assert.equal(validateDraftFormInputs({ ...base, durationMinutes: 0 }).valid, false);
});

test('hasQuestionSnapshotDiverged detects edits while ignoring identical or deleted bank entries', () => {
  const snap = makeQuestion('q-1', 'teacher-1', 1);
  assert.equal(hasQuestionSnapshotDiverged(snap, undefined), false);
  assert.equal(hasQuestionSnapshotDiverged(snap, { ...snap, options: { ...snap.options } }), false);
  assert.equal(hasQuestionSnapshotDiverged(snap, { ...snap, statement: 'Changed statement' }), true);
  assert.equal(hasQuestionSnapshotDiverged(snap, { ...snap, correctAnswer: 'D' }), true);
  assert.equal(hasQuestionSnapshotDiverged(snap, { ...snap, explanation: 'Updated explanation' }), true);
  assert.equal(
    hasQuestionSnapshotDiverged(snap, { ...snap, options: { ...snap.options, B: 'Changed B' } }),
    true
  );
});
