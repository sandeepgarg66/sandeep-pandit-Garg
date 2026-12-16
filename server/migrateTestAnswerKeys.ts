import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CandidateQuestionChunkDoc, Question, Test, TestAnswerKeyDoc } from '../src/types/quiz.ts';
import {
  ALL_CANDIDATE_CHUNK_IDS,
  CANDIDATE_QUESTION_ALLOWED_KEYS,
  MAX_INLINE_PUBLIC_QUESTIONS,
  MAX_TOTAL_TEST_QUESTIONS,
  assembleQuestionsFromChunks,
  normalizeOptionKey,
  splitTestForPrivateAnswerKeys,
  validateCompletePrivateAnswerKeys,
  type CandidateChunkWrite
} from '../src/lib/testAnswerKeys.ts';

export interface MigrationPlanResult {
  testId: string;
  action: 'already_migrated' | 'migrate' | 'empty_test' | 'missing_keys' | 'exceeds_max_questions';
  reason?: string;
  answerKeyDoc?: TestAnswerKeyDoc;
  candidateChunks?: CandidateChunkWrite[];
  staleChunkIds?: string[];
  sanitizedTestUpdate?: {
    questions: Test['questions'];
    questionStorage: 'inline' | 'chunks';
    chunkCount: number;
    totalQuestions: number;
    maxMarks: number;
    hasPrivateAnswerKeys: true;
    answerKeyMigratedAt: string;
  };
  /**
   * Exact pre-transaction snapshot captured atomically when `migrateSingleTestAtomic` runs.
   */
  atomicBackupEntry?: MigrationBackupEntry;
}

export interface MigrationChunkEntry {
  chunkId: string;
  doc: CandidateQuestionChunkDoc;
}

export interface MigrationBackupEntry {
  testId: string;
  originalTest: Test;
  originalAnswerKeyExisted: boolean;
  originalAnswerKey: TestAnswerKeyDoc | null;
  originalChunks: CandidateQuestionChunkDoc[];
  originalChunkEntries?: MigrationChunkEntry[];
}

export interface MigrationBackupSnapshot {
  version: 1;
  createdAt: string;
  firestoreDatabaseId?: string;
  entries: MigrationBackupEntry[];
}

export interface MigrationStoreAdapter {
  listAllTests(): Promise<Test[]>;
  getAnswerKeyDoc(testId: string): Promise<TestAnswerKeyDoc | null>;
  getCandidateChunks?(testId: string): Promise<CandidateQuestionChunkDoc[]>;
  getCandidateChunkEntries?(testId: string): Promise<MigrationChunkEntry[]>;
  writeAnswerKeyDoc(testId: string, doc: TestAnswerKeyDoc): Promise<void>;
  writeCandidateChunk?(testId: string, chunkId: string, doc: CandidateQuestionChunkDoc): Promise<void>;
  deleteCandidateChunk?(testId: string, chunkId: string): Promise<void>;
  updateSanitizedTestDoc(testId: string, patch: NonNullable<MigrationPlanResult['sanitizedTestUpdate']>): Promise<void>;
  /**
   * Optional transactional per-test migration (re-reads test + answerKey + chunks inside one transaction
   * to prevent TOCTOU overwrites if an educator edits the test concurrently during migration).
   */
  migrateSingleTestAtomic?(testId: string, nowIso: string): Promise<MigrationPlanResult>;
  /**
   * Optional restoration method for deterministic backup rollback.
   */
  restoreTestSnapshotAtomic?(entry: MigrationBackupEntry): Promise<void>;
}

export interface MigrationSummary {
  dryRun: boolean;
  scanned: number;
  alreadyMigrated: number;
  migrated: number;
  emptyTests: number;
  missingKeysErrors: Array<{ testId: string; reason: string }>;
  exceedsMaxErrors: Array<{ testId: string; reason: string }>;
  plans: MigrationPlanResult[];
  backupSnapshot?: MigrationBackupSnapshot;
}

export interface RollbackSummary {
  restored: number;
  deletedCreatedKeyDocs: number;
  restoredTestIds: string[];
}

function hasDisallowedQuestionFields(qs: unknown[]): boolean {
  return qs.some(q => {
    if (!q || typeof q !== 'object' || Array.isArray(q)) return true;
    const keys = Object.keys(q as Record<string, unknown>);
    return keys.some(k => !CANDIDATE_QUESTION_ALLOWED_KEYS.has(k));
  });
}

function chunksAreConsistent(
  existingChunks: CandidateQuestionChunkDoc[] | undefined,
  expectedTestId: string,
  expectedChunkCount: number,
  expectedTotalQuestions: number,
  existingChunkIds?: string[]
): boolean {
  if (!Array.isArray(existingChunks) || existingChunks.length !== expectedChunkCount) {
    return false;
  }
  if (Array.isArray(existingChunkIds)) {
    const expectedIds = ALL_CANDIDATE_CHUNK_IDS.slice(0, expectedChunkCount);
    if (
      existingChunkIds.length !== expectedIds.length ||
      existingChunkIds.some(id => !expectedIds.includes(id as (typeof ALL_CANDIDATE_CHUNK_IDS)[number]))
    ) {
      return false;
    }
  }
  const sorted = [...existingChunks].sort((a, b) => Number(a.chunkIndex) - Number(b.chunkIndex));
  let total = 0;
  for (let i = 0; i < expectedChunkCount; i++) {
    const chunk = sorted[i];
    if (!chunk || chunk.testId !== expectedTestId || chunk.chunkIndex !== i || !Array.isArray(chunk.questions)) {
      return false;
    }
    if (chunk.questions.length === 0 || chunk.questions.length > MAX_INLINE_PUBLIC_QUESTIONS) {
      return false;
    }
    if (hasDisallowedQuestionFields(chunk.questions)) {
      return false;
    }
    total += chunk.questions.length;
  }
  return total === expectedTotalQuestions;
}

function collectStaleChunkIds(baseStaleIds: string[], activeChunkIds: string[], existingChunkIds?: string[]): string[] {
  const stale = new Set(baseStaleIds);
  if (Array.isArray(existingChunkIds)) {
    const activeSet = new Set(activeChunkIds);
    for (const id of existingChunkIds) {
      if (!activeSet.has(id)) {
        stale.add(id);
      }
    }
  }
  return Array.from(stale);
}

export function planTestAnswerKeyMigration(
  testDoc: Test,
  existingAnswerKeyDoc: TestAnswerKeyDoc | null | undefined,
  nowIso: string = new Date().toISOString(),
  existingChunks?: CandidateQuestionChunkDoc[],
  existingChunkIds?: string[]
): MigrationPlanResult {
  const inlineQuestions = Array.isArray(testDoc.questions) ? testDoc.questions : [];
  const chunkList = Array.isArray(existingChunks) ? existingChunks : [];
  const chunkQuestions = assembleQuestionsFromChunks([], chunkList) as unknown as Question[];
  const effectiveQuestions =
    inlineQuestions.length > 0
      ? inlineQuestions
      : testDoc.questionStorage === 'chunks'
      ? chunkQuestions
      : [];

  if (effectiveQuestions.length === 0) {
    return {
      testId: testDoc.id,
      action: 'empty_test',
      reason: 'Assessment has 0 questions.'
    };
  }

  if (effectiveQuestions.length > MAX_TOTAL_TEST_QUESTIONS) {
    return {
      testId: testDoc.id,
      action: 'exceeds_max_questions',
      reason: `Assessment has ${effectiveQuestions.length} questions, exceeding the maximum of ${MAX_TOTAL_TEST_QUESTIONS}.`
    };
  }

  const effectiveTestDoc: Test = {
    ...testDoc,
    questions: effectiveQuestions
  };
  const existingCheck = validateCompletePrivateAnswerKeys(effectiveTestDoc, existingAnswerKeyDoc);
  const inlineHasDisallowed = hasDisallowedQuestionFields(inlineQuestions);

  const shouldUseChunks = effectiveQuestions.length > MAX_INLINE_PUBLIC_QUESTIONS;
  const expectedChunkCount = shouldUseChunks
    ? Math.ceil(effectiveQuestions.length / MAX_INLINE_PUBLIC_QUESTIONS)
    : 0;

  const storageLayoutValid = shouldUseChunks
    ? testDoc.questionStorage === 'chunks' &&
      inlineQuestions.length === 0 &&
      Number(testDoc.chunkCount) === expectedChunkCount &&
      Number(testDoc.totalQuestions) === effectiveQuestions.length &&
      chunksAreConsistent(chunkList, testDoc.id, expectedChunkCount, effectiveQuestions.length, existingChunkIds)
    : (testDoc.questionStorage === undefined || testDoc.questionStorage === 'inline') &&
      (!testDoc.chunkCount || testDoc.chunkCount === 0) &&
      inlineQuestions.length === effectiveQuestions.length &&
      chunkList.length === 0 &&
      (!Array.isArray(existingChunkIds) || existingChunkIds.length === 0);

  if (
    testDoc.hasPrivateAnswerKeys === true &&
    existingCheck.valid &&
    !inlineHasDisallowed &&
    storageLayoutValid
  ) {
    return {
      testId: testDoc.id,
      action: 'already_migrated'
    };
  }

  // If private key doc is already complete and we need to strip inline secrets and/or split >40 questions into chunks
  if (existingCheck.valid && existingAnswerKeyDoc) {
    const hydratedTest: Test = {
      ...effectiveTestDoc,
      questions: effectiveQuestions.map(q => ({
        ...q,
        correctAnswer: existingCheck.questionKeys[q.id].correctAnswer,
        explanation: existingCheck.questionKeys[q.id].explanation,
        marks: existingCheck.questionKeys[q.id].marks
      }))
    };
    const { sanitizedTest, candidateChunks, staleChunkIds } = splitTestForPrivateAnswerKeys(
      hydratedTest,
      nowIso
    );
    const mergedStaleIds = collectStaleChunkIds(
      staleChunkIds,
      candidateChunks.map(c => c.chunkId),
      existingChunkIds
    );
    return {
      testId: testDoc.id,
      action: 'migrate',
      candidateChunks,
      staleChunkIds: mergedStaleIds,
      sanitizedTestUpdate: {
        questions: sanitizedTest.questions,
        questionStorage: sanitizedTest.questionStorage || (shouldUseChunks ? 'chunks' : 'inline'),
        chunkCount: sanitizedTest.chunkCount ?? expectedChunkCount,
        totalQuestions: sanitizedTest.totalQuestions,
        maxMarks: sanitizedTest.maxMarks,
        hasPrivateAnswerKeys: true,
        answerKeyMigratedAt: testDoc.answerKeyMigratedAt || nowIso
      }
    };
  }

  // Verify every question has an inline valid correctAnswer before migrating
  for (const q of effectiveQuestions) {
    const key = normalizeOptionKey((q as unknown as Record<string, unknown>).correctAnswer);
    if (!key) {
      return {
        testId: testDoc.id,
        action: 'missing_keys',
        reason: `Question "${q.id}" lacks a valid inline correctAnswer (A-D) and has no private key entry.`
      };
    }
  }

  const { sanitizedTest, answerKeyDoc, candidateChunks, staleChunkIds } = splitTestForPrivateAnswerKeys(
    effectiveTestDoc,
    nowIso
  );
  const mergedStaleIds = collectStaleChunkIds(
    staleChunkIds,
    candidateChunks.map(c => c.chunkId),
    existingChunkIds
  );
  return {
    testId: testDoc.id,
    action: 'migrate',
    answerKeyDoc,
    candidateChunks,
    staleChunkIds: mergedStaleIds,
    sanitizedTestUpdate: {
      questions: sanitizedTest.questions,
      questionStorage: sanitizedTest.questionStorage || (shouldUseChunks ? 'chunks' : 'inline'),
      chunkCount: sanitizedTest.chunkCount ?? expectedChunkCount,
      totalQuestions: sanitizedTest.totalQuestions,
      maxMarks: sanitizedTest.maxMarks,
      hasPrivateAnswerKeys: true,
      answerKeyMigratedAt: nowIso
    }
  };
}

/**
 * Non-destructive migration runner:
 * 1. Scans `tests` without touching `testAttempts`, `users`, `studentProfiles`, `leaderboardEntries`, or `questions`.
 * 2. Captures an in-memory/file backup snapshot BEFORE mutating any test scheduled for migration.
 * 3. In `--apply` mode (`dryRun: false`), prefers atomic per-test transactions (`migrateSingleTestAtomic`) to eliminate
 *    TOCTOU races; otherwise writes `testAnswerKeys/{testId}` + `candidateChunks/*` first, verifies read-back, and then updates `tests/{testId}`.
 */
export async function runTestAnswerKeyMigration(params: {
  store: MigrationStoreAdapter;
  dryRun?: boolean;
  nowIso?: string;
  firestoreDatabaseId?: string;
}): Promise<MigrationSummary> {
  const dryRun = params.dryRun !== false;
  const nowIso = params.nowIso || new Date().toISOString();
  const allTests = await params.store.listAllTests();

  const summary: MigrationSummary = {
    dryRun,
    scanned: allTests.length,
    alreadyMigrated: 0,
    migrated: 0,
    emptyTests: 0,
    missingKeysErrors: [],
    exceedsMaxErrors: [],
    plans: []
  };

  const backupEntries: MigrationBackupEntry[] = [];

  for (const testDoc of allTests) {
    const [existingKeys, existingChunkEntries] = await Promise.all([
      params.store.getAnswerKeyDoc(testDoc.id),
      params.store.getCandidateChunkEntries
        ? params.store.getCandidateChunkEntries(testDoc.id)
        : params.store.getCandidateChunks
        ? params.store.getCandidateChunks(testDoc.id).then(list =>
            list.map((doc, idx) => ({
              chunkId: String(doc?.chunkIndex ?? idx),
              doc
            }))
          )
        : Promise.resolve([] as MigrationChunkEntry[])
    ]);
    const existingChunks = existingChunkEntries.map(e => e.doc);
    const existingChunkIds = existingChunkEntries.map(e => e.chunkId);
    const prePlan = planTestAnswerKeyMigration(testDoc, existingKeys, nowIso, existingChunks, existingChunkIds);

    if (prePlan.action === 'already_migrated') {
      summary.plans.push(prePlan);
      summary.alreadyMigrated++;
      continue;
    }
    if (prePlan.action === 'empty_test') {
      summary.plans.push(prePlan);
      summary.emptyTests++;
      continue;
    }
    if (prePlan.action === 'missing_keys') {
      summary.plans.push(prePlan);
      summary.missingKeysErrors.push({
        testId: testDoc.id,
        reason: prePlan.reason || 'Missing private answer keys.'
      });
      continue;
    }
    if (prePlan.action === 'exceeds_max_questions') {
      summary.plans.push(prePlan);
      summary.exceedsMaxErrors.push({
        testId: testDoc.id,
        reason: prePlan.reason || `Exceeds ${MAX_TOTAL_TEST_QUESTIONS} question maximum.`
      });
      continue;
    }

    const preBackupEntry: MigrationBackupEntry = {
      testId: testDoc.id,
      originalTest: structuredClone(testDoc),
      originalAnswerKeyExisted: Boolean(existingKeys),
      originalAnswerKey: existingKeys ? structuredClone(existingKeys) : null,
      originalChunks: structuredClone(existingChunks),
      originalChunkEntries: structuredClone(existingChunkEntries)
    };

    if (dryRun) {
      summary.plans.push(prePlan);
      summary.migrated++;
      continue;
    }

    if (params.store.migrateSingleTestAtomic) {
      const txPlan = await params.store.migrateSingleTestAtomic(testDoc.id, nowIso);
      const { atomicBackupEntry, ...publicPlan } = txPlan;
      summary.plans.push(publicPlan);
      if (txPlan.action === 'already_migrated') {
        summary.alreadyMigrated++;
      } else if (txPlan.action === 'empty_test') {
        summary.emptyTests++;
      } else if (txPlan.action === 'missing_keys') {
        summary.missingKeysErrors.push({
          testId: testDoc.id,
          reason: txPlan.reason || 'Missing private answer keys.'
        });
      } else if (txPlan.action === 'exceeds_max_questions') {
        summary.exceedsMaxErrors.push({
          testId: testDoc.id,
          reason: txPlan.reason || `Exceeds ${MAX_TOTAL_TEST_QUESTIONS} question maximum.`
        });
      } else {
        backupEntries.push(atomicBackupEntry ? structuredClone(atomicBackupEntry) : preBackupEntry);
        summary.migrated++;
      }
    } else {
      backupEntries.push(preBackupEntry);
      summary.plans.push(prePlan);
      const effectiveTestForVerification: Test = {
        ...testDoc,
        questions:
          Array.isArray(testDoc.questions) && testDoc.questions.length > 0
            ? testDoc.questions
            : (assembleQuestionsFromChunks([], existingChunks) as unknown as Question[])
      };
      if (prePlan.answerKeyDoc) {
        await params.store.writeAnswerKeyDoc(testDoc.id, prePlan.answerKeyDoc);
        const verifiedRead = await params.store.getAnswerKeyDoc(testDoc.id);
        const verifiedCheck = validateCompletePrivateAnswerKeys(effectiveTestForVerification, verifiedRead);
        if (!verifiedCheck.valid) {
          throw new Error(
            `Aborting sanitization for test "${testDoc.id}": read-back verification failed (${'reason' in verifiedCheck ? verifiedCheck.reason : 'invalid'}).`
          );
        }
      }
      if (prePlan.candidateChunks && params.store.writeCandidateChunk) {
        for (const chunk of prePlan.candidateChunks) {
          await params.store.writeCandidateChunk(testDoc.id, chunk.chunkId, chunk.doc);
        }
      }
      if (prePlan.staleChunkIds && params.store.deleteCandidateChunk) {
        for (const staleId of prePlan.staleChunkIds) {
          await params.store.deleteCandidateChunk(testDoc.id, staleId);
        }
      }
      if (prePlan.sanitizedTestUpdate) {
        await params.store.updateSanitizedTestDoc(testDoc.id, prePlan.sanitizedTestUpdate);
      }
      summary.migrated++;
    }
  }

  if (!dryRun) {
    summary.backupSnapshot = {
      version: 1,
      createdAt: nowIso,
      ...(params.firestoreDatabaseId ? { firestoreDatabaseId: params.firestoreDatabaseId } : {}),
      entries: backupEntries
    };
  }

  return summary;
}

export async function rollbackTestAnswerKeyMigration(params: {
  store: MigrationStoreAdapter;
  backup: MigrationBackupSnapshot;
}): Promise<RollbackSummary> {
  if (!params.backup || params.backup.version !== 1 || !Array.isArray(params.backup.entries)) {
    throw new Error('Invalid migration backup snapshot format.');
  }
  if (!params.store.restoreTestSnapshotAtomic) {
    throw new Error('Migration store adapter does not support rollback restoration.');
  }

  let restored = 0;
  let deletedCreatedKeyDocs = 0;
  const restoredTestIds: string[] = [];

  for (const entry of params.backup.entries) {
    await params.store.restoreTestSnapshotAtomic(entry);
    restored++;
    if (!entry.originalAnswerKeyExisted) {
      deletedCreatedKeyDocs++;
    }
    restoredTestIds.push(entry.testId);
  }

  return {
    restored,
    deletedCreatedKeyDocs,
    restoredTestIds
  };
}

function getArgValue(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) return null;
  const val = process.argv[idx + 1];
  return val && !val.startsWith('--') ? val : null;
}

async function runCli() {
  const apply = process.argv.includes('--apply');
  const rollbackPath = getArgValue('--rollback');
  const explicitBackupPath = getArgValue('--backup');

  const { getAdminFirestoreDb, isAdminSdkConfigured, loadFirebaseConfig } = await import('./firebaseAdmin.ts');
  const db = getAdminFirestoreDb();
  if (!isAdminSdkConfigured() || !db) {
    console.error(
      'ERROR: FIREBASE_SERVICE_ACCOUNT_JSON is required to run test answer-key migration against Firestore.'
    );
    process.exit(1);
  }

  const config = loadFirebaseConfig();

  const store: MigrationStoreAdapter = {
    async listAllTests() {
      const snap = await db.collection('tests').get();
      return snap.docs.map(d => ({ id: d.id, ...(d.data() as Omit<Test, 'id'>) }));
    },
    async getAnswerKeyDoc(testId: string) {
      const snap = await db.collection('testAnswerKeys').doc(testId).get();
      return snap.exists ? (snap.data() as TestAnswerKeyDoc) : null;
    },
    async getCandidateChunks(testId: string) {
      const snap = await db.collection('tests').doc(testId).collection('candidateChunks').get();
      return snap.docs
        .map(d => ({ chunkId: d.id, doc: d.data() as CandidateQuestionChunkDoc }))
        .sort((a, b) => Number(a.doc?.chunkIndex ?? a.chunkId) - Number(b.doc?.chunkIndex ?? b.chunkId))
        .map(entry => entry.doc);
    },
    async getCandidateChunkEntries(testId: string) {
      const snap = await db.collection('tests').doc(testId).collection('candidateChunks').get();
      return snap.docs
        .map(d => ({ chunkId: d.id, doc: d.data() as CandidateQuestionChunkDoc }))
        .sort((a, b) => Number(a.doc?.chunkIndex ?? a.chunkId) - Number(b.doc?.chunkIndex ?? b.chunkId));
    },
    async writeAnswerKeyDoc(testId: string, docData: TestAnswerKeyDoc) {
      await db.collection('testAnswerKeys').doc(testId).set(docData);
    },
    async writeCandidateChunk(testId: string, chunkId: string, docData: CandidateQuestionChunkDoc) {
      await db.collection('tests').doc(testId).collection('candidateChunks').doc(chunkId).set(docData);
    },
    async deleteCandidateChunk(testId: string, chunkId: string) {
      await db.collection('tests').doc(testId).collection('candidateChunks').doc(chunkId).delete();
    },
    async updateSanitizedTestDoc(testId: string, patch) {
      await db.collection('tests').doc(testId).update(patch as Record<string, unknown>);
    },
    async migrateSingleTestAtomic(testId: string, nowIso: string) {
      return db.runTransaction(async tx => {
        const testRef = db.collection('tests').doc(testId);
        const keyRef = db.collection('testAnswerKeys').doc(testId);
        const chunksQuery = testRef.collection('candidateChunks');
        const [testSnap, keySnap, chunksSnap] = await Promise.all([
          tx.get(testRef),
          tx.get(keyRef),
          tx.get(chunksQuery)
        ]);

        if (!testSnap.exists) {
          return { testId, action: 'empty_test' as const, reason: 'Test document was deleted concurrently.' };
        }
        const freshTest = { id: testSnap.id, ...(testSnap.data() as Omit<Test, 'id'>) };
        const freshKeys = keySnap.exists ? (keySnap.data() as TestAnswerKeyDoc) : null;
        const freshChunkEntries = chunksSnap.docs
          .map(d => ({ chunkId: d.id, doc: d.data() as CandidateQuestionChunkDoc }))
          .sort((a, b) => Number(a.doc?.chunkIndex ?? a.chunkId) - Number(b.doc?.chunkIndex ?? b.chunkId));
        const freshChunks = freshChunkEntries.map(e => e.doc);
        const freshChunkIds = freshChunkEntries.map(e => e.chunkId);
        const plan = planTestAnswerKeyMigration(freshTest, freshKeys, nowIso, freshChunks, freshChunkIds);

        if (plan.action !== 'migrate') {
          return plan;
        }
        const atomicBackupEntry: MigrationBackupEntry = {
          testId,
          originalTest: structuredClone(freshTest),
          originalAnswerKeyExisted: Boolean(freshKeys),
          originalAnswerKey: freshKeys ? structuredClone(freshKeys) : null,
          originalChunks: structuredClone(freshChunks),
          originalChunkEntries: structuredClone(freshChunkEntries)
        };
        if (plan.answerKeyDoc) {
          tx.set(keyRef, plan.answerKeyDoc);
        }
        if (plan.candidateChunks) {
          for (const chunk of plan.candidateChunks) {
            tx.set(testRef.collection('candidateChunks').doc(chunk.chunkId), chunk.doc);
          }
        }
        if (plan.staleChunkIds) {
          for (const staleId of plan.staleChunkIds) {
            tx.delete(testRef.collection('candidateChunks').doc(staleId));
          }
        }
        if (plan.sanitizedTestUpdate) {
          tx.update(testRef, plan.sanitizedTestUpdate as Record<string, unknown>);
        }
        return {
          ...plan,
          atomicBackupEntry
        };
      });
    },
    async restoreTestSnapshotAtomic(entry: MigrationBackupEntry) {
      await db.runTransaction(async tx => {
        const testRef = db.collection('tests').doc(entry.testId);
        const keyRef = db.collection('testAnswerKeys').doc(entry.testId);
        const existingChunksSnap = await tx.get(testRef.collection('candidateChunks'));

        tx.set(testRef, entry.originalTest);
        if (entry.originalAnswerKeyExisted && entry.originalAnswerKey) {
          tx.set(keyRef, entry.originalAnswerKey);
        } else {
          tx.delete(keyRef);
        }

        const originalChunksById = new Map<string, CandidateQuestionChunkDoc>();
        if (Array.isArray(entry.originalChunkEntries) && entry.originalChunkEntries.length > 0) {
          for (const chunkEntry of entry.originalChunkEntries) {
            originalChunksById.set(chunkEntry.chunkId, chunkEntry.doc);
          }
        } else {
          for (const chunk of entry.originalChunks || []) {
            originalChunksById.set(String(chunk.chunkIndex), chunk);
          }
        }

        const allChunkIds = new Set<string>([
          ...ALL_CANDIDATE_CHUNK_IDS,
          ...existingChunksSnap.docs.map(d => d.id),
          ...originalChunksById.keys()
        ]);

        for (const chunkId of allChunkIds) {
          const chunkRef = testRef.collection('candidateChunks').doc(chunkId);
          const orig = originalChunksById.get(chunkId);
          if (orig) {
            tx.set(chunkRef, orig);
          } else {
            tx.delete(chunkRef);
          }
        }
      });
    }
  };

  if (rollbackPath) {
    const resolvedRollback = path.resolve(process.cwd(), rollbackPath);
    const backup = JSON.parse(fs.readFileSync(resolvedRollback, 'utf-8')) as MigrationBackupSnapshot;
    const rollbackResult = await rollbackTestAnswerKeyMigration({ store, backup });
    console.log(JSON.stringify({ rollback: true, ...rollbackResult }, null, 2));
    return;
  }

  const result = await runTestAnswerKeyMigration({
    store,
    dryRun: !apply,
    firestoreDatabaseId: config.firestoreDatabaseId
  });

  if (apply && result.backupSnapshot) {
    const backupFile =
      explicitBackupPath ||
      path.join('.migration-backups', `answer-keys-backup-${Date.now()}.json`);
    const resolvedBackup = path.resolve(process.cwd(), backupFile);
    fs.mkdirSync(path.dirname(resolvedBackup), { recursive: true });
    fs.writeFileSync(resolvedBackup, JSON.stringify(result.backupSnapshot, null, 2), 'utf-8');
    console.error(`Backup snapshot saved to ${resolvedBackup}`);
  }

  const { backupSnapshot: _omittedFromStdout, ...printable } = result;
  console.log(JSON.stringify(printable, null, 2));
  if (result.missingKeysErrors.length > 0 || result.exceedsMaxErrors.length > 0) {
    process.exitCode = 2;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runCli().catch(err => {
    console.error('Migration failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
