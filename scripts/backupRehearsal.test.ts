import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp } from 'firebase-admin/firestore';
import {
  BACKUP_ARCHIVE_FORMAT,
  BACKUP_EXPORT_HARD_MAX_DOCS,
  PROD_BACKUP_DATABASE_ID,
  PROD_BACKUP_PROJECT_ID,
  assertDemoProjectId,
  assertDistinctDemoEmulatorTargets,
  assertStrictEmulatorHost,
  computeCanonicalAttemptDigest,
  decryptBackupEnvelope,
  encodeFirestoreValue,
  encryptBackupPayloadToEnvelope,
  readAndVerifyEncryptedArchiveFile,
  validateProdReadonlyExportRequest,
  verifyBackupPayloadIntegrity,
  writeEncryptedArchiveFile,
  type BackupPayload,
  type EncryptedArchiveEnvelope
} from './backupRehearsalLib.ts';

const TEST_PASSPHRASE = 'synthetic-offline-rehearsal-passphrase-2026';

function makeSyntheticPayload(): BackupPayload {
  const attemptMap = encodeFirestoreValue({
    id: 'att-synth-1',
    testId: 'test-synth-1',
    studentId: 'stu-synth-secret-uid',
    obtainedMarks: 7.5,
    maxMarks: 10,
    correctCount: 4,
    wrongCount: 1,
    unansweredCount: 0,
    submittedAt: Timestamp.fromDate(new Date('2026-12-26T10:00:00.000Z')),
    nestedMeta: {
      note: 'PLAINTEXT_SENTINEL_SECRET_VALUE',
      tags: ['alpha', 'beta']
    }
  }) as { __t: 'map'; entries: Array<[string, ReturnType<typeof encodeFirestoreValue>]> };

  const attemptDigest = computeCanonicalAttemptDigest('testAttempts/att-synth-1', attemptMap);
  const docSha = '0'.repeat(64);
  const payload: BackupPayload = {
    manifest: {
      format: BACKUP_ARCHIVE_FORMAT,
      sourceProjectId: 'demo-sanskar-backup-src',
      sourceDatabaseId: '(default)',
      sourceMode: 'emulator',
      exportedAt: '2026-12-26T10:05:00.000Z',
      collections: ['testAttempts'],
      totalDocs: 1,
      countsByCollection: { testAttempts: 1 },
      snapshotSha256: '',
      attemptDigests: [attemptDigest]
    },
    documents: [
      {
        path: 'testAttempts/att-synth-1',
        rootCollection: 'testAttempts',
        data: attemptMap,
        sha256: docSha
      }
    ]
  };
  // Compute real matching hashes via node:crypto in test helper
  return recomputeHashes(payload);
}

import crypto from 'node:crypto';
function recomputeHashes(payload: BackupPayload): BackupPayload {
  for (const docItem of payload.documents) {
    docItem.sha256 = crypto.createHash('sha256').update(JSON.stringify(docItem.data)).digest('hex');
  }
  const lines = [...payload.documents]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map(d => `${d.path}:${d.sha256}`);
  payload.manifest.snapshotSha256 = crypto.createHash('sha256').update(lines.join('\n')).digest('hex');
  return payload;
}

test('encrypted archive round-trips cleanly with zero plaintext leakage and rejects wrong passphrase or tampering', () => {
  const payload = makeSyntheticPayload();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanskar-backup-unit-'));
  const archivePath = path.join(tempDir, 'rehearsal.enc');

  try {
    writeEncryptedArchiveFile(archivePath, payload, TEST_PASSPHRASE);
    const rawDiskText = fs.readFileSync(archivePath, 'utf8');

    // No plaintext secrets visible on disk
    assert.equal(rawDiskText.includes('PLAINTEXT_SENTINEL_SECRET_VALUE'), false);
    assert.equal(rawDiskText.includes('stu-synth-secret-uid'), false);
    assert.equal(rawDiskText.includes('att-synth-1'), false);

    // Valid decrypt + integrity check passes
    const restored = readAndVerifyEncryptedArchiveFile(archivePath, TEST_PASSPHRASE);
    assert.equal(restored.manifest.snapshotSha256, payload.manifest.snapshotSha256);
    assert.equal(restored.documents.length, 1);

    // Wrong passphrase fails closed
    assert.throws(
      () => readAndVerifyEncryptedArchiveFile(archivePath, 'wrong-passphrase-value-2026'),
      /decryption failed/i
    );

    // Tampered ciphertext / auth tag fails closed
    const env = JSON.parse(rawDiskText) as EncryptedArchiveEnvelope;
    const mutated: EncryptedArchiveEnvelope = {
      ...env,
      ciphertextBase64: Buffer.from(
        Buffer.from(env.ciphertextBase64, 'base64').map((b, i) => (i === 0 ? b ^ 0xff : b))
      ).toString('base64')
    };
    assert.throws(() => decryptBackupEnvelope(mutated, TEST_PASSPHRASE), /decryption failed/i);

    // Corrupted JSON file fails closed
    const badPath = path.join(tempDir, 'corrupt.enc');
    fs.writeFileSync(badPath, '{not-json', 'utf8');
    assert.throws(
      () => readAndVerifyEncryptedArchiveFile(badPath, TEST_PASSPHRASE),
      /not valid JSON/i
    );

    // Tampered manifest digest fails closed
    const tamperedPayload = structuredClone(payload);
    tamperedPayload.manifest.snapshotSha256 = 'f'.repeat(64);
    assert.throws(
      () => verifyBackupPayloadIntegrity(tamperedPayload),
      /digest mismatch/i
    );
    assert.throws(
      () => encryptBackupPayloadToEnvelope(tamperedPayload, TEST_PASSPHRASE),
      /digest mismatch/i
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('host, demo project isolation, and read-only prod export guards fail closed', () => {
  assert.throws(() => assertStrictEmulatorHost(undefined), /127\.0\.0\.1:18758/);
  assert.throws(() => assertStrictEmulatorHost('127.0.0.1:8080'), /127\.0\.0\.1:18758/);
  assert.equal(assertStrictEmulatorHost('127.0.0.1:18758'), '127.0.0.1:18758');

  assert.throws(() => assertDemoProjectId('sanskar-x-narutoquiz', 'target'), /demo-\*/);
  assert.throws(
    () => assertDistinctDemoEmulatorTargets('demo-same', 'demo-same'),
    /separate/i
  );
  assert.deepEqual(assertDistinctDemoEmulatorTargets('demo-src', 'demo-dst'), {
    sourceProjectId: 'demo-src',
    targetProjectId: 'demo-dst'
  });

  const repoRoot = '/app/applet';
  const validProd = validateProdReadonlyExportRequest({
    explicitFlag: true,
    confirmProjectId: PROD_BACKUP_PROJECT_ID,
    confirmDatabaseId: PROD_BACKUP_DATABASE_ID,
    collections: ['tests', 'testAttempts'],
    maxDocs: 5000,
    outputPath: '/tmp/outside-backup.enc',
    credentialsFilePath: '/tmp/outside-viewer.json',
    passphrase: TEST_PASSPHRASE,
    repoRootDir: repoRoot
  });
  assert.equal(validProd.projectId, PROD_BACKUP_PROJECT_ID);

  // Disallowed collection refused
  assert.throws(
    () =>
      validateProdReadonlyExportRequest({
        explicitFlag: true,
        confirmProjectId: PROD_BACKUP_PROJECT_ID,
        confirmDatabaseId: PROD_BACKUP_DATABASE_ID,
        collections: ['tests', 'notAllowlistedCollection'],
        maxDocs: 100,
        outputPath: '/tmp/outside-backup.enc',
        credentialsFilePath: '/tmp/outside-viewer.json',
        passphrase: TEST_PASSPHRASE,
        repoRootDir: repoRoot
      }),
    /allowlist/i
  );

  // Excessive doc cap refused
  assert.throws(
    () =>
      validateProdReadonlyExportRequest({
        explicitFlag: true,
        confirmProjectId: PROD_BACKUP_PROJECT_ID,
        confirmDatabaseId: PROD_BACKUP_DATABASE_ID,
        collections: ['tests'],
        maxDocs: BACKUP_EXPORT_HARD_MAX_DOCS + 1,
        outputPath: '/tmp/outside-backup.enc',
        credentialsFilePath: '/tmp/outside-viewer.json',
        passphrase: TEST_PASSPHRASE,
        repoRootDir: repoRoot
      }),
    /max-docs/i
  );

  // Plaintext output or repo-internal archive/credentials refused
  assert.throws(
    () =>
      validateProdReadonlyExportRequest({
        explicitFlag: true,
        confirmProjectId: PROD_BACKUP_PROJECT_ID,
        confirmDatabaseId: PROD_BACKUP_DATABASE_ID,
        collections: ['tests'],
        maxDocs: 100,
        outputPath: '/tmp/outside-backup.json',
        credentialsFilePath: '/tmp/outside-viewer.json',
        passphrase: TEST_PASSPHRASE,
        repoRootDir: repoRoot
      }),
    /\.enc/i
  );
  assert.throws(
    () =>
      validateProdReadonlyExportRequest({
        explicitFlag: true,
        confirmProjectId: PROD_BACKUP_PROJECT_ID,
        confirmDatabaseId: PROD_BACKUP_DATABASE_ID,
        collections: ['tests'],
        maxDocs: 100,
        outputPath: '/app/applet/backup.enc',
        credentialsFilePath: '/tmp/outside-viewer.json',
        passphrase: TEST_PASSPHRASE,
        repoRootDir: repoRoot
      }),
    /outside the git repository/i
  );
  assert.throws(
    () =>
      validateProdReadonlyExportRequest({
        explicitFlag: true,
        confirmProjectId: PROD_BACKUP_PROJECT_ID,
        confirmDatabaseId: PROD_BACKUP_DATABASE_ID,
        collections: ['tests'],
        maxDocs: 100,
        outputPath: '/tmp/outside-backup.enc',
        credentialsFilePath: '/app/applet/viewer.json',
        passphrase: TEST_PASSPHRASE,
        repoRootDir: repoRoot
      }),
    /outside the git repository/i
  );
});
