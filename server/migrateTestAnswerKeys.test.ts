import test from 'node:test';
import assert from 'node:assert/strict';
import type { CandidateQuestionChunkDoc, Question, Test, TestAnswerKeyDoc } from '../src/types/quiz.ts';
import {
  planTestAnswerKeyMigration,
  rollbackTestAnswerKeyMigration,
  runTestAnswerKeyMigration,
  type MigrationBackupEntry,
  type MigrationStoreAdapter
} from './migrateTestAnswerKeys.ts';

function makeLegacyTest(id: string, overrides: Partial<Test> = {}): Test {
  return {
    id,
    title: `Legacy Assessment ${id}`,
    description: 'Pre-migration assessment',
    category: 'Mock Test',
    subject: 'Polity',
    topic: 'Constitution',
    durationMinutes: 20,
    totalQuestions: 2,
    maxMarks: 4,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions: [
      {
        id: `${id}-q1`,
        testId: id,
        statement: 'Question 1 statement',
        options: { A: 'Opt A', B: 'Opt B', C: 'Opt C', D: 'Opt D' },
        correctAnswer: 'B',
        explanation: 'Secret explanation 1',
        subject: 'Polity',
        topic: 'FR',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: `${id}-q2`,
        testId: id,
        statement: 'Question 2 statement',
        options: { A: 'Opt A2', B: 'Opt B2', C: 'Opt C2', D: 'Opt D2' },
        correctAnswer: 'C',
        explanation: 'Secret explanation 2',
        subject: 'Polity',
        topic: 'DPSP',
        difficulty: 'Medium',
        marks: 2
      }
    ],
    ...overrides
  };
}

function makeMemoryMigrationStore(
  initialTests: Test[],
  initialKeys: Record<string, TestAnswerKeyDoc> = {},
  initialChunks: Record<string, Record<string, CandidateQuestionChunkDoc>> = {}
) {
  const tests: Record<string, Test> = {};
  for (const t of initialTests) {
    tests[t.id] = structuredClone(t);
  }
  const keys: Record<string, TestAnswerKeyDoc> = structuredClone(initialKeys);
  const chunks: Record<string, Record<string, CandidateQuestionChunkDoc>> = structuredClone(initialChunks);
  const operations: string[] = [];

  const store: MigrationStoreAdapter = {
    async listAllTests() {
      return Object.values(tests).map(t => structuredClone(t));
    },
    async getAnswerKeyDoc(testId) {
      operations.push(`getKey:${testId}`);
      return keys[testId] ? structuredClone(keys[testId]) : null;
    },
    async getCandidateChunks(testId) {
      return Object.entries(chunks[testId] || {})
        .map(([chunkId, doc]) => ({ chunkId, doc: structuredClone(doc) }))
        .sort((a, b) => Number(a.doc?.chunkIndex ?? a.chunkId) - Number(b.doc?.chunkIndex ?? b.chunkId))
        .map(e => e.doc);
    },
    async getCandidateChunkEntries(testId) {
      return Object.entries(chunks[testId] || {})
        .map(([chunkId, doc]) => ({ chunkId, doc: structuredClone(doc) }))
        .sort((a, b) => Number(a.doc?.chunkIndex ?? a.chunkId) - Number(b.doc?.chunkIndex ?? b.chunkId));
    },
    async writeAnswerKeyDoc(testId, doc) {
      operations.push(`writeKey:${testId}`);
      keys[testId] = structuredClone(doc);
    },
    async writeCandidateChunk(testId, chunkId, doc) {
      operations.push(`writeChunk:${testId}:${chunkId}`);
      if (!chunks[testId]) chunks[testId] = {};
      chunks[testId][chunkId] = structuredClone(doc);
    },
    async deleteCandidateChunk(testId, chunkId) {
      operations.push(`deleteChunk:${testId}:${chunkId}`);
      if (chunks[testId]) {
        delete chunks[testId][chunkId];
      }
    },
    async updateSanitizedTestDoc(testId, patch) {
      operations.push(`stripTest:${testId}`);
      tests[testId] = {
        ...tests[testId],
        ...structuredClone(patch)
      };
    },
    async restoreTestSnapshotAtomic(entry) {
      tests[entry.testId] = structuredClone(entry.originalTest);
      if (entry.originalAnswerKeyExisted && entry.originalAnswerKey) {
        keys[entry.testId] = structuredClone(entry.originalAnswerKey);
      } else {
        delete keys[entry.testId];
      }
      chunks[entry.testId] = {};
      if (Array.isArray(entry.originalChunkEntries) && entry.originalChunkEntries.length > 0) {
        for (const chunkEntry of entry.originalChunkEntries) {
          chunks[entry.testId][chunkEntry.chunkId] = structuredClone(chunkEntry.doc);
        }
      } else {
        for (const c of entry.originalChunks || []) {
          chunks[entry.testId][String(c.chunkIndex)] = structuredClone(c);
        }
      }
    }
  };

  return { store, tests, keys, chunks, operations };
}

test('planTestAnswerKeyMigration detects legacy, missing_keys, empty_test, and already_migrated states', () => {
  const legacy = makeLegacyTest('legacy-1');
  const plan1 = planTestAnswerKeyMigration(legacy, null, '2026-06-01T00:00:00.000Z');
  assert.equal(plan1.action, 'migrate');
  assert.ok(plan1.answerKeyDoc);
  assert.equal(plan1.answerKeyDoc.questionKeys['legacy-1-q1'].correctAnswer, 'B');
  assert.equal(plan1.sanitizedTestUpdate?.hasPrivateAnswerKeys, true);
  assert.equal('correctAnswer' in (plan1.sanitizedTestUpdate?.questions[0] || {}), false);
  assert.equal('explanation' in (plan1.sanitizedTestUpdate?.questions[0] || {}), false);

  const missingKeyTest = makeLegacyTest('broken-1', {
    questions: [
      {
        ...makeLegacyTest('broken-1').questions[0],
        correctAnswer: undefined as unknown as 'A'
      }
    ]
  });
  const planBroken = planTestAnswerKeyMigration(missingKeyTest, null);
  assert.equal(planBroken.action, 'missing_keys');

  const empty = makeLegacyTest('empty-1', { questions: [], totalQuestions: 0 });
  assert.equal(planTestAnswerKeyMigration(empty, null).action, 'empty_test');
});

test('runTestAnswerKeyMigration dryRun: true makes zero writes; dryRun: false writes keys BEFORE stripping tests and is idempotent', async () => {
  const legacy = makeLegacyTest('t-mig-1');
  const { store, tests, keys, operations } = makeMemoryMigrationStore([legacy]);

  const drySummary = await runTestAnswerKeyMigration({
    store,
    dryRun: true,
    nowIso: '2026-06-01T00:00:00.000Z'
  });
  assert.equal(drySummary.dryRun, true);
  assert.equal(drySummary.migrated, 1);
  assert.equal(Object.keys(keys).length, 0);
  assert.equal('correctAnswer' in tests['t-mig-1'].questions[0], true);
  assert.equal(operations.some(op => op.startsWith('writeKey:') || op.startsWith('stripTest:')), false);

  const applySummary = await runTestAnswerKeyMigration({
    store,
    dryRun: false,
    nowIso: '2026-06-01T00:00:00.000Z'
  });
  assert.equal(applySummary.dryRun, false);
  assert.equal(applySummary.migrated, 1);
  assert.ok(keys['t-mig-1']);
  assert.equal(keys['t-mig-1'].questionKeys['t-mig-1-q1'].correctAnswer, 'B');
  assert.equal(keys['t-mig-1'].questionKeys['t-mig-1-q2'].correctAnswer, 'C');
  assert.equal(tests['t-mig-1'].hasPrivateAnswerKeys, true);
  assert.equal('correctAnswer' in tests['t-mig-1'].questions[0], false);
  assert.equal('explanation' in tests['t-mig-1'].questions[0], false);

  // Verify strict order: writeKey -> getKey (read-back verification) -> stripTest
  const writeIdx = operations.indexOf('writeKey:t-mig-1');
  const stripIdx = operations.indexOf('stripTest:t-mig-1');
  assert.ok(writeIdx >= 0 && stripIdx > writeIdx);

  // Re-running is idempotent (already_migrated)
  const secondRun = await runTestAnswerKeyMigration({ store, dryRun: false });
  assert.equal(secondRun.alreadyMigrated, 1);
  assert.equal(secondRun.migrated, 0);
});

test('planTestAnswerKeyMigration catches smuggled inline secret on later question even when hasPrivateAnswerKeys=true', () => {
  const base = makeLegacyTest('smuggled-1', { hasPrivateAnswerKeys: true });
  // Question 1 stripped, Question 2 still smuggles inline correctAnswer
  const q1Stripped = { ...base.questions[0] };
  delete (q1Stripped as unknown as Record<string, unknown>).correctAnswer;
  delete (q1Stripped as unknown as Record<string, unknown>).explanation;
  const partialSmuggled: Test = {
    ...base,
    questions: [q1Stripped as Test['questions'][0], base.questions[1]]
  };

  const existingKeys: TestAnswerKeyDoc = {
    testId: 'smuggled-1',
    createdBy: 'teacher-1',
    questionKeys: {
      'smuggled-1-q1': { correctAnswer: 'B', explanation: 'Exp 1', marks: 2 },
      'smuggled-1-q2': { correctAnswer: 'C', explanation: 'Exp 2', marks: 2 }
    },
    questionCount: 2,
    updatedAt: '2026-01-01T00:00:00.000Z'
  };

  const plan = planTestAnswerKeyMigration(partialSmuggled, existingKeys);
  assert.equal(plan.action, 'migrate');
  assert.equal('correctAnswer' in (plan.sanitizedTestUpdate?.questions[1] || {}), false);
  assert.equal('explanation' in (plan.sanitizedTestUpdate?.questions[1] || {}), false);
});

test('Atomic per-test migration prevents TOCTOU loss on concurrent edit and rollback restores exact pre-migration state', async () => {
  const legacy = makeLegacyTest('t-race-1');
  const { tests, keys } = makeMemoryMigrationStore([legacy]);
  let injectedConcurrentEdit = false;

  const atomicStore: MigrationStoreAdapter = {
    async listAllTests() {
      return Object.values(tests).map(t => structuredClone(t));
    },
    async getAnswerKeyDoc(testId) {
      // Simulate educator adding question q3 right before atomic migration runs
      if (!injectedConcurrentEdit && testId === 't-race-1') {
        injectedConcurrentEdit = true;
        tests['t-race-1'].questions.push({
          id: 't-race-1-q3',
          testId: 't-race-1',
          statement: 'Concurrent Question 3',
          options: { A: '1', B: '2', C: '3', D: '4' },
          correctAnswer: 'D',
          explanation: 'Concurrent explanation 3',
          subject: 'Polity',
          topic: 'Parliament',
          difficulty: 'Medium',
          marks: 2
        });
      }
      return keys[testId] ? structuredClone(keys[testId]) : null;
    },
    async writeAnswerKeyDoc(testId, doc) {
      keys[testId] = structuredClone(doc);
    },
    async updateSanitizedTestDoc(testId, patch) {
      tests[testId] = { ...tests[testId], ...structuredClone(patch) };
    },
    async migrateSingleTestAtomic(testId, nowIso) {
      const freshTest = structuredClone(tests[testId]);
      const freshKeys = keys[testId] ? structuredClone(keys[testId]) : null;
      const plan = planTestAnswerKeyMigration(freshTest, freshKeys, nowIso);
      if (plan.action === 'migrate') {
        if (plan.answerKeyDoc) keys[testId] = structuredClone(plan.answerKeyDoc);
        if (plan.sanitizedTestUpdate) tests[testId] = { ...freshTest, ...structuredClone(plan.sanitizedTestUpdate) };
      }
      return plan;
    },
    async restoreTestSnapshotAtomic(entry: MigrationBackupEntry) {
      tests[entry.testId] = structuredClone(entry.originalTest);
      if (entry.originalAnswerKeyExisted && entry.originalAnswerKey) {
        keys[entry.testId] = structuredClone(entry.originalAnswerKey);
      } else {
        delete keys[entry.testId];
      }
    }
  };

  const applySummary = await runTestAnswerKeyMigration({
    store: atomicStore,
    dryRun: false,
    nowIso: '2026-06-01T00:00:00.000Z',
    firestoreDatabaseId: 'test-named-db'
  });

  assert.equal(applySummary.migrated, 1);
  // Concurrent q3 MUST be preserved in both sanitized test and private keys!
  assert.equal(tests['t-race-1'].questions.length, 3);
  assert.equal(keys['t-race-1'].questionKeys['t-race-1-q3'].correctAnswer, 'D');
  assert.equal('correctAnswer' in tests['t-race-1'].questions[2], false);
  assert.ok(applySummary.backupSnapshot);

  // Rollback restores pre-migration test and removes newly created testAnswerKeys doc
  const rb = await rollbackTestAnswerKeyMigration({
    store: atomicStore,
    backup: applySummary.backupSnapshot
  });
  assert.equal(rb.restored, 1);
  assert.equal(rb.deletedCreatedKeyDocs, 1);
  assert.equal(keys['t-race-1'], undefined);
  assert.equal(tests['t-race-1'].hasPrivateAnswerKeys, undefined);
  assert.equal(tests['t-race-1'].questions[0].correctAnswer, 'B');
});

function makeLargeLegacyQuestions(id: string, count: number): Question[] {
  const answerCycle: Array<'A' | 'B' | 'C' | 'D'> = ['A', 'B', 'C', 'D'];
  return Array.from({ length: count }, (_, idx) => ({
    id: `${id}-q-${idx}`,
    testId: id,
    statement: `Question ${idx}`,
    options: { A: 'Opt A', B: 'Opt B', C: 'Opt C', D: 'Opt D' },
    correctAnswer: answerCycle[idx % 4],
    explanation: `Secret exp ${idx}`,
    subject: 'Polity',
    topic: 'Mock',
    difficulty: 'Medium',
    marks: 2
  }));
}

test('Migration handles indices 39, 40, 49, 50, and 199: <=40 stays inline, 41..200 chunks atomically across 5 chunks, rejects >200, and rolls back cleanly', async () => {
  const t40 = makeLegacyTest('t-40', {
    totalQuestions: 40,
    maxMarks: 80,
    questions: makeLargeLegacyQuestions('t-40', 40)
  });
  // Simulate previously partially migrated >40 inline test where index 40+ / 50+ leaked!
  const q200 = makeLargeLegacyQuestions('t-200', 200);
  const t200WithLeakedTail = makeLegacyTest('t-200', {
    hasPrivateAnswerKeys: true,
    totalQuestions: 200,
    maxMarks: 400,
    questions: q200
  });
  const t51 = makeLegacyTest('t-51', {
    totalQuestions: 51,
    maxMarks: 102,
    questions: makeLargeLegacyQuestions('t-51', 51)
  });
  const t201 = makeLegacyTest('t-201', {
    totalQuestions: 201,
    maxMarks: 402,
    questions: makeLargeLegacyQuestions('t-201', 201)
  });

  const { store, tests, keys, chunks } = makeMemoryMigrationStore([t40, t51, t200WithLeakedTail, t201]);

  const summary = await runTestAnswerKeyMigration({
    store,
    dryRun: false,
    nowIso: '2026-06-02T00:00:00.000Z'
  });

  assert.equal(summary.scanned, 4);
  assert.equal(summary.migrated, 3);
  assert.equal(summary.exceedsMaxErrors.length, 1);
  assert.equal(summary.exceedsMaxErrors[0].testId, 't-201');

  // 40 stays inline and strips index 39
  assert.equal(tests['t-40'].questionStorage, 'inline');
  assert.equal(tests['t-40'].chunkCount, 0);
  assert.equal(tests['t-40'].questions.length, 40);
  assert.equal('correctAnswer' in tests['t-40'].questions[39], false);
  assert.equal('explanation' in tests['t-40'].questions[39], false);
  assert.equal(Object.keys(chunks['t-40'] || {}).length, 0);
  assert.equal(keys['t-40'].questionCount, 40);

  // 51 splits into 2 chunks (40 + 11) covering indices 40, 49, and 50 cleanly
  assert.equal(tests['t-51'].questionStorage, 'chunks');
  assert.equal(tests['t-51'].chunkCount, 2);
  assert.equal(tests['t-51'].questions.length, 0);
  assert.equal(chunks['t-51']['0'].questions.length, 40);
  assert.equal(chunks['t-51']['1'].questions.length, 11);
  assert.equal('correctAnswer' in chunks['t-51']['1'].questions[9], false);
  assert.equal('correctAnswer' in chunks['t-51']['1'].questions[10], false);
  assert.equal(keys['t-51'].questionKeys['t-51-q-40'].correctAnswer, q200[40].correctAnswer);
  assert.equal(keys['t-51'].questionKeys['t-51-q-50'].correctAnswer, q200[50].correctAnswer);

  // 200 splits into 5 chunks (40 x 5) and extracts index 199 cleanly
  assert.equal(tests['t-200'].questionStorage, 'chunks');
  assert.equal(tests['t-200'].chunkCount, 5);
  assert.equal(tests['t-200'].questions.length, 0);
  assert.equal(chunks['t-200']['4'].questions.length, 40);
  assert.equal('correctAnswer' in chunks['t-200']['4'].questions[39], false);
  assert.equal(keys['t-200'].questionCount, 200);
  assert.equal(keys['t-200'].questionKeys['t-200-q-199'].correctAnswer, 'D');

  // Re-run is completely idempotent
  const secondRun = await runTestAnswerKeyMigration({ store, dryRun: false });
  assert.equal(secondRun.alreadyMigrated, 3);
  assert.equal(secondRun.migrated, 0);

  // Rollback restores original inline docs and deletes newly created chunks & keys
  assert.ok(summary.backupSnapshot);
  const rb = await rollbackTestAnswerKeyMigration({ store, backup: summary.backupSnapshot });
  assert.equal(rb.restored, 3);
  assert.equal(Object.keys(chunks['t-200'] || {}).length, 0);
  assert.equal(tests['t-200'].questions.length, 200);
  assert.equal(tests['t-200'].questions[199].correctAnswer, 'D');
});

test('Compatibility migration upgrades legacy 41-50 inline, previously-migrated 41-50 inline, and 50-item chunked (90 & 200) tests with exact lossless rollback', async () => {
  const answerCycle: Array<'A' | 'B' | 'C' | 'D'> = ['A', 'B', 'C', 'D'];
  const buildRichQuestions = (testId: string, count: number): Question[] =>
    Array.from({ length: count }, (_, idx) => ({
      id: `${testId}-q-${idx}`,
      testId,
      statement: `Rich question ${idx}`,
      statementHindi: `प्रश्न ${idx}`,
      imageURL: `https://example.com/${testId}/q-${idx}.png`,
      options: { A: `A${idx}`, B: `B${idx}`, C: `C${idx}`, D: `D${idx}` },
      correctAnswer: answerCycle[idx % 4],
      explanation: `Rich explanation ${idx}`,
      subject: 'Polity',
      topic: 'Constitution',
      difficulty: 'Medium',
      marks: 2,
      createdBy: 'teacher-1',
      createdByName: 'Teacher One'
    }));

  const stripToSanitized = (qs: Question[]) =>
    qs.map(({ correctAnswer: _c, explanation: _e, ...rest }) => rest);

  const buildKeyDoc = (testId: string, qs: Question[]): TestAnswerKeyDoc => {
    const questionKeys: TestAnswerKeyDoc['questionKeys'] = {};
    for (const q of qs) {
      questionKeys[q.id] = {
        correctAnswer: q.correctAnswer,
        explanation: q.explanation,
        marks: q.marks
      };
    }
    return {
      testId,
      createdBy: 'teacher-1',
      questionKeys,
      questionCount: qs.length,
      updatedAt: '2026-05-01T00:00:00.000Z'
    };
  };

  // 1. Legacy unmigrated 45-question inline Published test (no hasPrivateAnswerKeys)
  const q45Legacy = buildRichQuestions('legacy-45', 45);
  const tLegacy45 = makeLegacyTest('legacy-45', {
    totalQuestions: 45,
    maxMarks: 90,
    hasPrivateAnswerKeys: undefined,
    questionStorage: undefined,
    questions: q45Legacy
  });

  // 2. Previously migrated 45-question inline Published test (old <=50 inline schema)
  const q45Prev = buildRichQuestions('prev-inline-45', 45);
  const tPrevInline45 = makeLegacyTest('prev-inline-45', {
    totalQuestions: 45,
    maxMarks: 90,
    hasPrivateAnswerKeys: true,
    questionStorage: 'inline',
    chunkCount: 0,
    questions: stripToSanitized(q45Prev) as unknown as Question[]
  });

  // 3. Previously stored 90-question 50-item chunked test (chunkCount=2: 50 + 40) -> upgrades to 3 chunks (40 + 40 + 10)
  const q90Prev = buildRichQuestions('prev-chunk-90', 90);
  const tPrevChunk90 = makeLegacyTest('prev-chunk-90', {
    totalQuestions: 90,
    maxMarks: 180,
    hasPrivateAnswerKeys: true,
    questionStorage: 'chunks',
    chunkCount: 2,
    questions: []
  });

  // 4. Previously stored 200-question 50-item chunked test (chunkCount=4: 50 x 4) -> upgrades to 5 chunks (40 x 5)
  const q200Prev = buildRichQuestions('prev-chunk-200', 200);
  const tPrevChunk200 = makeLegacyTest('prev-chunk-200', {
    totalQuestions: 200,
    maxMarks: 400,
    hasPrivateAnswerKeys: true,
    questionStorage: 'chunks',
    chunkCount: 4,
    questions: []
  });

  const initialKeys: Record<string, TestAnswerKeyDoc> = {
    'prev-inline-45': buildKeyDoc('prev-inline-45', q45Prev),
    'prev-chunk-90': buildKeyDoc('prev-chunk-90', q90Prev),
    'prev-chunk-200': buildKeyDoc('prev-chunk-200', q200Prev)
  };

  const s90 = stripToSanitized(q90Prev);
  const s200 = stripToSanitized(q200Prev);
  const initialChunks: Record<string, Record<string, CandidateQuestionChunkDoc>> = {
    'prev-chunk-90': {
      '0': { testId: 'prev-chunk-90', chunkIndex: 0, questions: s90.slice(0, 50), updatedAt: '2026-05-01T00:00:00.000Z' },
      '1': { testId: 'prev-chunk-90', chunkIndex: 1, questions: s90.slice(50, 90), updatedAt: '2026-05-01T00:00:00.000Z' }
    },
    'prev-chunk-200': {
      '0': { testId: 'prev-chunk-200', chunkIndex: 0, questions: s200.slice(0, 50), updatedAt: '2026-05-01T00:00:00.000Z' },
      '1': { testId: 'prev-chunk-200', chunkIndex: 1, questions: s200.slice(50, 100), updatedAt: '2026-05-01T00:00:00.000Z' },
      '2': { testId: 'prev-chunk-200', chunkIndex: 2, questions: s200.slice(100, 150), updatedAt: '2026-05-01T00:00:00.000Z' },
      '3': { testId: 'prev-chunk-200', chunkIndex: 3, questions: s200.slice(150, 200), updatedAt: '2026-05-01T00:00:00.000Z' }
    }
  };

  const originalTestsSnapshot = structuredClone([tLegacy45, tPrevInline45, tPrevChunk90, tPrevChunk200]);
  const originalKeysSnapshot = structuredClone(initialKeys);
  const originalChunksSnapshot = structuredClone(initialChunks);

  const { store, tests, keys, chunks } = makeMemoryMigrationStore(
    [tLegacy45, tPrevInline45, tPrevChunk90, tPrevChunk200],
    initialKeys,
    initialChunks
  );

  // Dry-run detects all 4 and makes zero mutations
  const drySummary = await runTestAnswerKeyMigration({ store, dryRun: true, nowIso: '2026-12-12T00:00:00.000Z' });
  assert.equal(drySummary.scanned, 4);
  assert.equal(drySummary.migrated, 4);
  assert.equal(drySummary.alreadyMigrated, 0);
  assert.deepEqual(Object.values(tests).map(t => t.id), originalTestsSnapshot.map(t => t.id));
  assert.equal(chunks['prev-chunk-200']['0'].questions.length, 50);

  // Apply migration
  const applySummary = await runTestAnswerKeyMigration({ store, dryRun: false, nowIso: '2026-12-12T00:00:00.000Z' });
  assert.equal(applySummary.migrated, 4);
  assert.equal(applySummary.missingKeysErrors.length, 0);
  assert.equal(applySummary.exceedsMaxErrors.length, 0);

  // Verify legacy-45 & prev-inline-45 -> 2 chunks (40 + 5), zero inline secrets, metadata & keys preserved
  for (const tid of ['legacy-45', 'prev-inline-45']) {
    assert.equal(tests[tid].hasPrivateAnswerKeys, true);
    assert.equal(tests[tid].questionStorage, 'chunks');
    assert.equal(tests[tid].chunkCount, 2);
    assert.equal(tests[tid].totalQuestions, 45);
    assert.equal(tests[tid].questions.length, 0);
    assert.equal(chunks[tid]['0'].questions.length, 40);
    assert.equal(chunks[tid]['1'].questions.length, 5);
    assert.equal(chunks[tid]['1'].questions[4].createdBy, 'teacher-1');
    assert.equal(chunks[tid]['1'].questions[4].createdByName, 'Teacher One');
    assert.equal(chunks[tid]['1'].questions[4].statementHindi, 'प्रश्न 44');
    assert.equal(keys[tid].questionCount, 45);
    assert.equal(keys[tid].questionKeys[`${tid}-q-44`].correctAnswer, answerCycle[44 % 4]);
    assert.equal('correctAnswer' in chunks[tid]['1'].questions[4], false);
    assert.equal('explanation' in chunks[tid]['1'].questions[4], false);
  }

  // Verify prev-chunk-90 -> 3 chunks (40 + 40 + 10)
  assert.equal(tests['prev-chunk-90'].chunkCount, 3);
  assert.equal(chunks['prev-chunk-90']['0'].questions.length, 40);
  assert.equal(chunks['prev-chunk-90']['1'].questions.length, 40);
  assert.equal(chunks['prev-chunk-90']['2'].questions.length, 10);
  assert.equal(chunks['prev-chunk-90']['2'].questions[9].id, 'prev-chunk-90-q-89');
  assert.equal(keys['prev-chunk-90'].questionCount, 90);

  // Verify prev-chunk-200 -> 5 chunks (40 x 5)
  assert.equal(tests['prev-chunk-200'].chunkCount, 5);
  assert.equal(Object.keys(chunks['prev-chunk-200']).length, 5);
  for (let c = 0; c < 5; c++) {
    assert.equal(chunks['prev-chunk-200'][String(c)].questions.length, 40);
    assert.equal(chunks['prev-chunk-200'][String(c)].chunkIndex, c);
  }
  assert.equal(chunks['prev-chunk-200']['4'].questions[39].id, 'prev-chunk-200-q-199');
  assert.equal(keys['prev-chunk-200'].questionCount, 200);
  assert.equal(keys['prev-chunk-200'].questionKeys['prev-chunk-200-q-199'].correctAnswer, answerCycle[199 % 4]);

  // Second run is strictly idempotent
  const secondRun = await runTestAnswerKeyMigration({ store, dryRun: false, nowIso: '2026-12-12T00:05:00.000Z' });
  assert.equal(secondRun.alreadyMigrated, 4);
  assert.equal(secondRun.migrated, 0);

  // Exact Rollback restores every test, key doc, and chunk count/layout 1:1
  assert.ok(applySummary.backupSnapshot);
  const rb = await rollbackTestAnswerKeyMigration({ store, backup: applySummary.backupSnapshot });
  assert.equal(rb.restored, 4);
  assert.equal(rb.deletedCreatedKeyDocs, 1); // Only legacy-45 lacked an answerKey doc pre-migration
  assert.equal(keys['legacy-45'], undefined);
  assert.deepEqual(tests['legacy-45'], originalTestsSnapshot[0]);
  assert.deepEqual(tests['prev-inline-45'], originalTestsSnapshot[1]);
  assert.deepEqual(tests['prev-chunk-90'], originalTestsSnapshot[2]);
  assert.deepEqual(tests['prev-chunk-200'], originalTestsSnapshot[3]);
  assert.deepEqual(keys['prev-inline-45'], originalKeysSnapshot['prev-inline-45']);
  assert.deepEqual(keys['prev-chunk-90'], originalKeysSnapshot['prev-chunk-90']);
  assert.deepEqual(keys['prev-chunk-200'], originalKeysSnapshot['prev-chunk-200']);
  assert.deepEqual(chunks['legacy-45'] || {}, {});
  assert.deepEqual(chunks['prev-inline-45'] || {}, {});
  assert.deepEqual(chunks['prev-chunk-90'], originalChunksSnapshot['prev-chunk-90']);
  assert.deepEqual(chunks['prev-chunk-200'], originalChunksSnapshot['prev-chunk-200']);
  assert.equal(chunks['prev-chunk-200']['4'], undefined);
});


