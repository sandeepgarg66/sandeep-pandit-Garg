import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { GeoPoint, Timestamp, getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  assertDistinctDemoEmulatorTargets,
  assertStrictEmulatorHost,
  exportFirestoreSnapshot,
  readAndVerifyEncryptedArchiveFile,
  restoreBackupPayloadToEmptyEmulatorTarget,
  writeEncryptedArchiveFile,
  type EncryptedArchiveEnvelope
} from './backupRehearsalLib.ts';

const SOURCE_PROJECT = 'demo-sanskar-backup-src';
const TARGET_PROJECT = 'demo-sanskar-backup-dst';
const TEST_PASSPHRASE = 'synthetic-emulator-rehearsal-passphrase-2026';

let srcApp: App;
let dstApp: App;
let srcDb: Firestore;
let dstDb: Firestore;
let tempDir: string;

async function deleteAllCollections(db: Firestore): Promise<void> {
  const cols = await db.listCollections();
  for (const col of cols) {
    const snap = await col.get();
    for (const d of snap.docs) {
      const subCols = await d.ref.listCollections();
      for (const sub of subCols) {
        const subSnap = await sub.get();
        for (const sd of subSnap.docs) {
          await sd.ref.delete();
        }
      }
      await d.ref.delete();
    }
  }
}

before(async () => {
  assertStrictEmulatorHost();
  assertDistinctDemoEmulatorTargets(SOURCE_PROJECT, TARGET_PROJECT);
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanskar-backup-emu-'));
  srcApp = initializeApp({ projectId: SOURCE_PROJECT }, 'backup-rehearsal-src');
  dstApp = initializeApp({ projectId: TARGET_PROJECT }, 'backup-rehearsal-dst');
  srcDb = getFirestore(srcApp);
  dstDb = getFirestore(dstApp);
  await Promise.all([deleteAllCollections(srcDb), deleteAllCollections(dstDb)]);
});

after(async () => {
  if (srcDb && dstDb) {
    await Promise.all([deleteAllCollections(srcDb), deleteAllCollections(dstDb)]);
  }
  await Promise.all([srcApp ? deleteApp(srcApp) : undefined, dstApp ? deleteApp(dstApp) : undefined]);
  if (tempDir) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('encrypted snapshot exports synthetic nested data, timestamps, and attempts, restores cleanly to empty demo target, and blocks invalid restores', async () => {
  const submittedTs = Timestamp.fromDate(new Date('2026-12-26T09:30:00.000Z'));
  const createdTs = Timestamp.fromDate(new Date('2026-12-20T08:00:00.000Z'));
  const sampleLocation = new GeoPoint(26.9124, 75.7873);
  const sampleBytes = Buffer.from('binary-sample-payload', 'utf8');

  await srcDb.collection('tests').doc('test-emu-1').set({
    id: 'test-emu-1',
    title: 'Synthetic Backup Paper SECRET_TITLE_MARKER',
    totalQuestions: 2,
    createdAt: createdTs,
    meta: { location: sampleLocation, blob: sampleBytes, nullable: null }
  });
  await srcDb
    .collection('tests')
    .doc('test-emu-1')
    .collection('candidateChunks')
    .doc('chunk-0')
    .set({
      chunkIndex: 0,
      questions: [{ id: 'q1', statement: 'Synthetic Q1' }, { id: 'q2', statement: 'Synthetic Q2' }]
    });
  await srcDb.collection('testAttempts').doc('test-emu-1_stu-1').set({
    id: 'test-emu-1_stu-1',
    testId: 'test-emu-1',
    studentId: 'stu-1',
    obtainedMarks: 7.5,
    maxMarks: 10,
    correctCount: 4,
    wrongCount: 1,
    unansweredCount: 0,
    submittedAt: submittedTs
  });

  const archivePath = path.join(tempDir, 'synthetic-backup.enc');
  const exported = await exportFirestoreSnapshot({
    db: srcDb,
    sourceProjectId: SOURCE_PROJECT,
    sourceDatabaseId: '(default)',
    sourceMode: 'emulator',
    collections: ['tests', 'testAttempts'],
    pageSize: 1
  });
  assert.equal(exported.manifest.totalDocs, 3);
  assert.equal(exported.manifest.attemptDigests.length, 1);

  writeEncryptedArchiveFile(archivePath, exported, TEST_PASSPHRASE);
  const rawDisk = fs.readFileSync(archivePath, 'utf8');
  assert.equal(rawDisk.includes('SECRET_TITLE_MARKER'), false);
  assert.equal(rawDisk.includes('test-emu-1_stu-1'), false);

  // Bad archive guards (wrong passphrase + tampered ciphertext)
  assert.throws(
    () => readAndVerifyEncryptedArchiveFile(archivePath, 'incorrect-passphrase-2026'),
    /decryption failed/i
  );
  const env = JSON.parse(rawDisk) as EncryptedArchiveEnvelope;
  const tamperedPath = path.join(tempDir, 'tampered.enc');
  fs.writeFileSync(
    tamperedPath,
    JSON.stringify({ ...env, authTagBase64: Buffer.alloc(16, 1).toString('base64') }),
    'utf8'
  );
  assert.throws(
    () => readAndVerifyEncryptedArchiveFile(tamperedPath, TEST_PASSPHRASE),
    /decryption failed/i
  );

  // Valid decrypt + restore to empty separate demo target
  const verified = readAndVerifyEncryptedArchiveFile(archivePath, TEST_PASSPHRASE);
  const restored = await restoreBackupPayloadToEmptyEmulatorTarget({
    targetDb: dstDb,
    targetProjectId: TARGET_PROJECT,
    payload: verified
  });
  assert.equal(restored.restoredDocs, 3);

  // Verify nested subcollection, Timestamp, GeoPoint, Bytes, null, and attempt restored identically
  const dstTest = (await dstDb.collection('tests').doc('test-emu-1').get()).data()!;
  assert.equal(dstTest.title, 'Synthetic Backup Paper SECRET_TITLE_MARKER');
  assert.equal((dstTest.createdAt as Timestamp).isEqual(createdTs), true);
  assert.equal((dstTest.meta.location as GeoPoint).isEqual(sampleLocation), true);
  assert.equal(Buffer.from(dstTest.meta.blob as Uint8Array).toString('utf8'), 'binary-sample-payload');
  assert.equal(dstTest.meta.nullable, null);

  const dstChunk = (
    await dstDb.collection('tests').doc('test-emu-1').collection('candidateChunks').doc('chunk-0').get()
  ).data()!;
  assert.equal(dstChunk.questions.length, 2);

  const dstAttempt = (await dstDb.collection('testAttempts').doc('test-emu-1_stu-1').get()).data()!;
  assert.equal(dstAttempt.obtainedMarks, 7.5);
  assert.equal((dstAttempt.submittedAt as Timestamp).isEqual(submittedTs), true);

  // Re-export target and verify exact snapshot SHA-256 parity
  const reExported = await exportFirestoreSnapshot({
    db: dstDb,
    sourceProjectId: TARGET_PROJECT,
    sourceDatabaseId: '(default)',
    sourceMode: 'emulator',
    collections: ['tests', 'testAttempts']
  });
  assert.equal(reExported.manifest.snapshotSha256, verified.manifest.snapshotSha256);

  // Duplicate restore / non-empty target guard refuses cleanly
  await assert.rejects(
    () =>
      restoreBackupPayloadToEmptyEmulatorTarget({
        targetDb: dstDb,
        targetProjectId: TARGET_PROJECT,
        payload: verified
      }),
    /not empty/i
  );

  // Same source & target project refused
  await assert.rejects(
    () =>
      restoreBackupPayloadToEmptyEmulatorTarget({
        targetDb: srcDb,
        targetProjectId: SOURCE_PROJECT,
        payload: verified
      }),
    /separate/i
  );

  // Production project restore refused unconditionally
  await assert.rejects(
    () =>
      restoreBackupPayloadToEmptyEmulatorTarget({
        targetDb: dstDb,
        targetProjectId: 'sanskar-x-narutoquiz',
        payload: verified
      }),
    /demo-\*/
  );

  // Invalid host fails closed
  const origHost = process.env.FIRESTORE_EMULATOR_HOST;
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:9999';
  try {
    await assert.rejects(
      () =>
        restoreBackupPayloadToEmptyEmulatorTarget({
          targetDb: dstDb,
          targetProjectId: TARGET_PROJECT,
          payload: verified
        }),
      /127\.0\.0\.1:18758/
    );
  } finally {
    process.env.FIRESTORE_EMULATOR_HOST = origHost;
  }
});
