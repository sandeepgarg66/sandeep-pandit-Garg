import fs from 'node:fs';
import { cert, deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  BACKUP_EXPORT_DEFAULT_MAX_DOCS,
  assertDistinctDemoEmulatorTargets,
  assertStrictEmulatorHost,
  assertValidArchivePassphrase,
  exportFirestoreSnapshot,
  readAndVerifyEncryptedArchiveFile,
  restoreBackupPayloadToEmptyEmulatorTarget,
  validateProdReadonlyExportRequest,
  writeEncryptedArchiveFile
} from './backupRehearsalLib.ts';

function parseFlag(args: string[], prefix: string): string | undefined {
  const hit = args.find(arg => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

async function runEmulatorRehearse(args: string[]): Promise<void> {
  assertStrictEmulatorHost();
  const sourceProject = parseFlag(args, '--source-project=') ?? '';
  const targetProject = parseFlag(args, '--target-project=') ?? '';
  const collectionsArg = parseFlag(args, '--collections=') ?? '';
  const archivePath = parseFlag(args, '--archive=') ?? '';
  const passphrase = assertValidArchivePassphrase(process.env.BACKUP_ARCHIVE_PASSPHRASE);

  const { sourceProjectId, targetProjectId } = assertDistinctDemoEmulatorTargets(
    sourceProject,
    targetProject
  );
  const collections = collectionsArg
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (collections.length === 0) {
    throw new Error('Provide explicit --collections=col1,col2 for emulator rehearsal.');
  }
  if (!archivePath.endsWith('.enc')) {
    throw new Error('Archive path must end with .enc (encrypted at rest only).');
  }

  const srcApp = initializeApp({ projectId: sourceProjectId }, `rehearse-src-${Date.now()}`);
  const dstApp = initializeApp({ projectId: targetProjectId }, `rehearse-dst-${Date.now()}`);
  try {
    const srcDb = getFirestore(srcApp);
    const dstDb = getFirestore(dstApp);

    const payload = await exportFirestoreSnapshot({
      db: srcDb,
      sourceProjectId,
      sourceDatabaseId: '(default)',
      sourceMode: 'emulator',
      collections
    });

    writeEncryptedArchiveFile(archivePath, payload, passphrase);
    const verified = readAndVerifyEncryptedArchiveFile(archivePath, passphrase);
    const restored = await restoreBackupPayloadToEmptyEmulatorTarget({
      targetDb: dstDb,
      targetProjectId,
      payload: verified
    });

    const reExported = await exportFirestoreSnapshot({
      db: dstDb,
      sourceProjectId: targetProjectId,
      sourceDatabaseId: '(default)',
      sourceMode: 'emulator',
      collections: verified.manifest.collections
    });

    if (reExported.manifest.snapshotSha256 !== verified.manifest.snapshotSha256) {
      throw new Error('Restore integrity mismatch: restored snapshot SHA-256 differs from archive manifest.');
    }

    console.log(
      JSON.stringify({
        ok: true,
        mode: 'emulator_rehearse',
        restoredDocs: restored.restoredDocs,
        snapshotSha256: restored.snapshotSha256,
        attemptDigestCount: verified.manifest.attemptDigests.length
      })
    );
  } finally {
    await Promise.all([deleteApp(srcApp), deleteApp(dstApp)]);
  }
}

function runVerify(args: string[]): void {
  const archivePath = parseFlag(args, '--archive=') ?? '';
  if (!archivePath) {
    throw new Error('Provide --archive=/path/to/backup.enc');
  }
  const passphrase = assertValidArchivePassphrase(process.env.BACKUP_ARCHIVE_PASSPHRASE);
  const payload = readAndVerifyEncryptedArchiveFile(archivePath, passphrase);
  console.log(
    JSON.stringify({
      ok: true,
      mode: 'verify',
      sourceProjectId: payload.manifest.sourceProjectId,
      sourceDatabaseId: payload.manifest.sourceDatabaseId,
      sourceMode: payload.manifest.sourceMode,
      exportedAt: payload.manifest.exportedAt,
      totalDocs: payload.manifest.totalDocs,
      countsByCollection: payload.manifest.countsByCollection,
      snapshotSha256: payload.manifest.snapshotSha256,
      attemptDigestCount: payload.manifest.attemptDigests.length
    })
  );
}

async function runReadonlyProdExport(args: string[]): Promise<void> {
  const validated = validateProdReadonlyExportRequest({
    explicitFlag: args.includes('--export-readonly-prod'),
    confirmProjectId: parseFlag(args, '--confirm-project=') ?? '',
    confirmDatabaseId: parseFlag(args, '--confirm-db=') ?? '',
    collections: (parseFlag(args, '--collections=') ?? '').split(','),
    maxDocs: Number(parseFlag(args, '--max-docs=') ?? BACKUP_EXPORT_DEFAULT_MAX_DOCS),
    outputPath: parseFlag(args, '--archive=') ?? '',
    credentialsFilePath: process.env.BACKUP_VIEWER_CREDENTIALS_FILE ?? '',
    passphrase: process.env.BACKUP_ARCHIVE_PASSPHRASE ?? '',
    repoRootDir: process.cwd()
  });

  if (process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error('Refusing read-only production export while FIRESTORE_EMULATOR_HOST is set.');
  }

  const rawCreds = JSON.parse(fs.readFileSync(validated.credentialsFilePath, 'utf8'));
  const app = initializeApp(
    {
      credential: cert(rawCreds),
      projectId: validated.projectId
    },
    `readonly-export-${Date.now()}`
  );
  try {
    const db = getFirestore(app, validated.databaseId);
    const payload = await exportFirestoreSnapshot({
      db,
      sourceProjectId: validated.projectId,
      sourceDatabaseId: validated.databaseId,
      sourceMode: 'readonly_prod',
      collections: validated.collections,
      maxDocs: validated.maxDocs
    });
    writeEncryptedArchiveFile(
      validated.outputPath,
      payload,
      assertValidArchivePassphrase(process.env.BACKUP_ARCHIVE_PASSPHRASE)
    );
    console.log(
      JSON.stringify({
        ok: true,
        mode: 'readonly_prod_export',
        totalDocs: payload.manifest.totalDocs,
        countsByCollection: payload.manifest.countsByCollection,
        snapshotSha256: payload.manifest.snapshotSha256
      })
    );
  } finally {
    await deleteApp(app);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--restore-prod')) {
    throw new Error('Production restore is permanently forbidden by this tool.');
  }
  if (args.includes('--rehearse-emulator')) {
    await runEmulatorRehearse(args);
    return;
  }
  if (args.includes('--verify')) {
    runVerify(args);
    return;
  }
  if (args.includes('--export-readonly-prod')) {
    await runReadonlyProdExport(args);
    return;
  }
  throw new Error(
    `Usage:
  BACKUP_ARCHIVE_PASSPHRASE=... node --import tsx scripts/backupRehearsalCli.ts --rehearse-emulator --source-project=demo-src --target-project=demo-dst --collections=tests,testAttempts --archive=/tmp/rehearsal.enc
  BACKUP_ARCHIVE_PASSPHRASE=... node --import tsx scripts/backupRehearsalCli.ts --verify --archive=/tmp/rehearsal.enc
  BACKUP_ARCHIVE_PASSPHRASE=... BACKUP_VIEWER_CREDENTIALS_FILE=/outside/repo/viewer.json node --import tsx scripts/backupRehearsalCli.ts --export-readonly-prod --confirm-project=sanskar-x-narutoquiz --confirm-db=(default) --collections=tests,testAttempts --max-docs=5000 --archive=/outside/repo/backup.enc`
  );
}

main().catch(err => {
  const msg = err instanceof Error ? err.message : 'Backup rehearsal CLI failed.';
  console.error(`ERROR: ${msg}`);
  process.exit(1);
});
