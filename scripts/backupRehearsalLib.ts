import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  GeoPoint,
  Timestamp,
  type DocumentReference,
  type Firestore
} from 'firebase-admin/firestore';

export const REQUIRED_BACKUP_EMULATOR_HOST = '127.0.0.1:18758';
export const PROD_BACKUP_PROJECT_ID = 'sanskar-x-narutoquiz';
export const PROD_BACKUP_DATABASE_ID = '(default)';
export const BACKUP_ARCHIVE_FORMAT = 'sanskar-firestore-encrypted-backup-v1';
export const BACKUP_EXPORT_DEFAULT_PAGE_SIZE = 250;
export const BACKUP_EXPORT_DEFAULT_MAX_DOCS = 5000;
export const BACKUP_EXPORT_HARD_MAX_DOCS = 40_000;
export const MIN_ARCHIVE_PASSPHRASE_LENGTH = 16;

const DEMO_PROJECT_REGEX = /^demo-[a-z0-9-]+$/;
const COLLECTION_NAME_REGEX = /^[a-zA-Z0-9_-]{1,100}$/;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 32;
const SALT_LENGTH = 16;
const IV_LENGTH = 12;

export const ALLOWED_PROD_EXPORT_COLLECTIONS: ReadonlySet<string> = new Set([
  'users',
  'studentProfiles',
  'teacherProfiles',
  'tests',
  'testAnswerKeys',
  'questions',
  'bookmarks',
  'subjects',
  'leaderboardEntries',
  'pyqs',
  'platformSettings',
  'testAttempts',
  'examSessions',
  'notifications',
  'auditLogs',
  'contactMessages'
]);

export type TypedBackupValue =
  | null
  | boolean
  | number
  | string
  | { __t: 'timestamp'; seconds: number; nanoseconds: number }
  | { __t: 'date'; iso: string }
  | { __t: 'geopoint'; latitude: number; longitude: number }
  | { __t: 'bytes'; base64: string }
  | { __t: 'ref'; path: string }
  | { __t: 'array'; items: TypedBackupValue[] }
  | { __t: 'map'; entries: Array<[string, TypedBackupValue]> };

export interface SerializedFirestoreDoc {
  /** Full Firestore document path relative to database root (e.g. "tests/t1" or "tests/t1/candidateChunks/c0") */
  path: string;
  /** Top-level collection name */
  rootCollection: string;
  /** Canonical typed map encoding */
  data: { __t: 'map'; entries: Array<[string, TypedBackupValue]> };
  /** Canonical SHA-256 digest of the typed document payload */
  sha256: string;
}

export interface BackupAttemptDigest {
  id: string;
  path: string;
  sha256: string;
}

export interface BackupManifest {
  format: typeof BACKUP_ARCHIVE_FORMAT;
  sourceProjectId: string;
  sourceDatabaseId: string;
  sourceMode: 'emulator' | 'readonly_prod';
  exportedAt: string;
  collections: string[];
  totalDocs: number;
  countsByCollection: Record<string, number>;
  snapshotSha256: string;
  attemptDigests: BackupAttemptDigest[];
}

export interface BackupPayload {
  manifest: BackupManifest;
  documents: SerializedFirestoreDoc[];
}

export interface EncryptedArchiveEnvelope {
  format: typeof BACKUP_ARCHIVE_FORMAT;
  kdf: 'scrypt';
  kdfParams: { N: number; r: number; p: number; dkLen: number };
  cipher: 'aes-256-gcm';
  saltBase64: string;
  ivBase64: string;
  authTagBase64: string;
  ciphertextBase64: string;
}

export interface ProdReadonlyExportValidationInput {
  explicitFlag: boolean;
  confirmProjectId: string;
  confirmDatabaseId: string;
  collections: string[];
  maxDocs: number;
  outputPath: string;
  credentialsFilePath: string;
  passphrase: string;
  repoRootDir: string;
}

export function assertStrictEmulatorHost(host: string | undefined = process.env.FIRESTORE_EMULATOR_HOST): string {
  if (host !== REQUIRED_BACKUP_EMULATOR_HOST) {
    throw new Error(
      `Refusing emulator operation: FIRESTORE_EMULATOR_HOST must be strictly "${REQUIRED_BACKUP_EMULATOR_HOST}".`
    );
  }
  return host;
}

export function assertDemoProjectId(projectId: string, label: string): string {
  const trimmed = typeof projectId === 'string' ? projectId.trim() : '';
  if (!DEMO_PROJECT_REGEX.test(trimmed)) {
    throw new Error(
      `Refusing operation: ${label} projectId must be a hardcoded isolated demo-* identifier.`
    );
  }
  return trimmed;
}

export function assertDistinctDemoEmulatorTargets(sourceProjectId: string, targetProjectId: string): {
  sourceProjectId: string;
  targetProjectId: string;
} {
  const src = assertDemoProjectId(sourceProjectId, 'source');
  const dst = assertDemoProjectId(targetProjectId, 'target');
  if (src === dst) {
    throw new Error(
      'Refusing restore rehearsal: target demo-* project must be separate from source demo-* project.'
    );
  }
  return { sourceProjectId: src, targetProjectId: dst };
}

export function assertValidArchivePassphrase(passphrase: string | undefined): string {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_ARCHIVE_PASSPHRASE_LENGTH) {
    throw new Error(
      `Archive passphrase must be provided via environment variable and be at least ${MIN_ARCHIVE_PASSPHRASE_LENGTH} characters.`
    );
  }
  return passphrase;
}

function isPathInsideDir(candidatePath: string, parentDir: string): boolean {
  const resolvedCandidate = path.resolve(candidatePath);
  const resolvedParent = path.resolve(parentDir);
  const rel = path.relative(resolvedParent, resolvedCandidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function validateProdReadonlyExportRequest(input: ProdReadonlyExportValidationInput): {
  projectId: string;
  databaseId: string;
  collections: string[];
  maxDocs: number;
  outputPath: string;
  credentialsFilePath: string;
} {
  if (!input.explicitFlag) {
    throw new Error('Production read-only export requires explicit --export-readonly-prod flag.');
  }
  if (input.confirmProjectId !== PROD_BACKUP_PROJECT_ID) {
    throw new Error(
      `Production export refused: --confirm-project must equal "${PROD_BACKUP_PROJECT_ID}".`
    );
  }
  if (input.confirmDatabaseId !== PROD_BACKUP_DATABASE_ID) {
    throw new Error(
      `Production export refused: --confirm-db must equal "${PROD_BACKUP_DATABASE_ID}".`
    );
  }
  const uniqueCollections = Array.from(
    new Set(input.collections.map(c => c.trim()).filter(Boolean))
  );
  if (uniqueCollections.length === 0) {
    throw new Error('Production export requires an explicit non-empty --collections allowlist.');
  }
  for (const col of uniqueCollections) {
    if (!COLLECTION_NAME_REGEX.test(col) || !ALLOWED_PROD_EXPORT_COLLECTIONS.has(col)) {
      throw new Error(`Production export refused: collection "${col}" is not in the explicit allowlist.`);
    }
  }
  const maxDocs = Math.floor(Number(input.maxDocs));
  if (!Number.isFinite(maxDocs) || maxDocs < 1 || maxDocs > BACKUP_EXPORT_HARD_MAX_DOCS) {
    throw new Error(
      `Production export refused: --max-docs must be between 1 and ${BACKUP_EXPORT_HARD_MAX_DOCS}.`
    );
  }
  assertValidArchivePassphrase(input.passphrase);

  const outputPath = input.outputPath.trim();
  if (!outputPath || !outputPath.endsWith('.enc')) {
    throw new Error('Production export requires an explicit .enc output archive path (no plaintext export).');
  }
  if (isPathInsideDir(outputPath, input.repoRootDir)) {
    throw new Error('Production export refused: output archive path must be outside the git repository.');
  }

  const credentialsFilePath = input.credentialsFilePath.trim();
  if (!credentialsFilePath) {
    throw new Error('Production export requires separate viewer credentials via BACKUP_VIEWER_CREDENTIALS_FILE.');
  }
  if (isPathInsideDir(credentialsFilePath, input.repoRootDir)) {
    throw new Error('Production export refused: viewer credentials file must reside outside the git repository.');
  }

  return {
    projectId: PROD_BACKUP_PROJECT_ID,
    databaseId: PROD_BACKUP_DATABASE_ID,
    collections: uniqueCollections.sort(),
    maxDocs,
    outputPath: path.resolve(outputPath),
    credentialsFilePath: path.resolve(credentialsFilePath)
  };
}

function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function isDocumentReference(val: unknown): val is DocumentReference {
  return (
    typeof val === 'object' &&
    val !== null &&
    typeof (val as DocumentReference).path === 'string' &&
    typeof (val as DocumentReference).id === 'string' &&
    typeof (val as DocumentReference).collection === 'function' &&
    typeof (val as DocumentReference).firestore === 'object'
  );
}

export function encodeFirestoreValue(value: unknown): TypedBackupValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Non-finite numeric value cannot be serialized in snapshot backup.');
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (value instanceof Timestamp) {
    return { __t: 'timestamp', seconds: value.seconds, nanoseconds: value.nanoseconds };
  }
  if (value instanceof Date) {
    return { __t: 'date', iso: value.toISOString() };
  }
  if (value instanceof GeoPoint) {
    return { __t: 'geopoint', latitude: value.latitude, longitude: value.longitude };
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return { __t: 'bytes', base64: Buffer.from(value).toString('base64') };
  }
  if (isDocumentReference(value)) {
    return { __t: 'ref', path: value.path };
  }
  if (Array.isArray(value)) {
    return { __t: 'array', items: value.map(item => encodeFirestoreValue(item)) };
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record)
      .filter(key => record[key] !== undefined)
      .sort();
    return {
      __t: 'map',
      entries: sortedKeys.map(key => [key, encodeFirestoreValue(record[key])])
    };
  }
  throw new Error(`Unsupported Firestore value type: ${typeof value}`);
}

export function decodeFirestoreValue(value: TypedBackupValue, targetDb: Firestore): unknown {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    typeof value === 'string'
  ) {
    return value;
  }
  if (typeof value !== 'object' || !('__t' in value)) {
    throw new Error('Corrupt typed backup value encountered.');
  }
  switch (value.__t) {
    case 'timestamp':
      return new Timestamp(value.seconds, value.nanoseconds);
    case 'date':
      return new Date(value.iso);
    case 'geopoint':
      return new GeoPoint(value.latitude, value.longitude);
    case 'bytes':
      return Buffer.from(value.base64, 'base64');
    case 'ref':
      return targetDb.doc(value.path);
    case 'array':
      return value.items.map(item => decodeFirestoreValue(item, targetDb));
    case 'map': {
      const out: Record<string, unknown> = {};
      for (const [key, entryVal] of value.entries) {
        out[key] = decodeFirestoreValue(entryVal, targetDb);
      }
      return out;
    }
    default:
      throw new Error('Unsupported typed backup tag encountered.');
  }
}

export function computeCanonicalAttemptDigest(
  docPath: string,
  encodedMap: { __t: 'map'; entries: Array<[string, TypedBackupValue]> }
): BackupAttemptDigest {
  const byKey = new Map(encodedMap.entries);
  const pick = (k: string): TypedBackupValue => (byKey.has(k) ? byKey.get(k)! : null);
  const canonical = {
    id: pick('id'),
    testId: pick('testId'),
    studentId: pick('studentId'),
    obtainedMarks: pick('obtainedMarks'),
    maxMarks: pick('maxMarks'),
    correctCount: pick('correctCount'),
    wrongCount: pick('wrongCount'),
    unansweredCount: pick('unansweredCount'),
    submittedAt: pick('submittedAt')
  };
  const segments = docPath.split('/');
  const id = segments[segments.length - 1] || '';
  return {
    id,
    path: docPath,
    sha256: sha256Hex(JSON.stringify(canonical))
  };
}

function buildSnapshotDigest(documents: SerializedFirestoreDoc[]): string {
  const lines = [...documents]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map(d => `${d.path}:${d.sha256}`);
  return sha256Hex(lines.join('\n'));
}

export async function exportFirestoreSnapshot(params: {
  db: Firestore;
  sourceProjectId: string;
  sourceDatabaseId: string;
  sourceMode: 'emulator' | 'readonly_prod';
  collections: string[];
  maxDocs?: number;
  pageSize?: number;
  includeSubcollections?: boolean;
  exportedAt?: string;
}): Promise<BackupPayload> {
  const maxDocs = Math.max(1, Math.min(BACKUP_EXPORT_HARD_MAX_DOCS, Math.floor(params.maxDocs ?? BACKUP_EXPORT_DEFAULT_MAX_DOCS)));
  const pageSize = Math.max(1, Math.min(500, Math.floor(params.pageSize ?? BACKUP_EXPORT_DEFAULT_PAGE_SIZE)));
  const includeSubcollections = params.includeSubcollections !== false;

  const documents: SerializedFirestoreDoc[] = [];
  const countsByCollection: Record<string, number> = {};
  const attemptDigests: BackupAttemptDigest[] = [];

  async function walkCollection(colRef: FirebaseFirestore.CollectionReference, rootCollection: string): Promise<void> {
    let lastDoc: FirebaseFirestore.QueryDocumentSnapshot | null = null;
    while (true) {
      if (documents.length >= maxDocs) {
        throw new Error(`Export read cap exceeded (maxDocs=${maxDocs}). Narrow collections or increase cap within limit.`);
      }
      const remaining = maxDocs - documents.length;
      const limitCount = Math.min(pageSize, remaining + 1);
      let q: FirebaseFirestore.Query = colRef.orderBy('__name__').limit(limitCount);
      if (lastDoc) {
        q = q.startAfter(lastDoc);
      }
      const snap = await q.get();
      if (snap.empty) break;

      for (const docSnap of snap.docs) {
        if (documents.length >= maxDocs) {
          throw new Error(`Export read cap exceeded (maxDocs=${maxDocs}). Narrow collections or increase cap within limit.`);
        }
        const rawData = docSnap.data();
        const encoded = encodeFirestoreValue(rawData);
        if (typeof encoded !== 'object' || encoded === null || !('__t' in encoded) || encoded.__t !== 'map') {
          throw new Error(`Unexpected non-map document payload at ${docSnap.ref.path}`);
        }
        const docSha = sha256Hex(JSON.stringify(encoded));
        documents.push({
          path: docSnap.ref.path,
          rootCollection,
          data: encoded,
          sha256: docSha
        });
        countsByCollection[rootCollection] = (countsByCollection[rootCollection] ?? 0) + 1;
        if (rootCollection === 'testAttempts' && docSnap.ref.parent.parent === null) {
          attemptDigests.push(computeCanonicalAttemptDigest(docSnap.ref.path, encoded));
        }
        if (includeSubcollections) {
          const subCols = await docSnap.ref.listCollections();
          const sortedSubCols = [...subCols].sort((a, b) => a.id.localeCompare(b.id));
          for (const subCol of sortedSubCols) {
            await walkCollection(subCol, rootCollection);
          }
        }
      }

      if (snap.docs.length < limitCount) break;
      lastDoc = snap.docs[snap.docs.length - 1];
    }
  }

  const sortedCollections = Array.from(new Set(params.collections.map(c => c.trim()).filter(Boolean))).sort();
  for (const colName of sortedCollections) {
    if (!COLLECTION_NAME_REGEX.test(colName)) {
      throw new Error(`Invalid collection name: "${colName}"`);
    }
    countsByCollection[colName] = countsByCollection[colName] ?? 0;
    await walkCollection(params.db.collection(colName), colName);
  }

  documents.sort((a, b) => a.path.localeCompare(b.path));
  attemptDigests.sort((a, b) => a.path.localeCompare(b.path));

  const manifest: BackupManifest = {
    format: BACKUP_ARCHIVE_FORMAT,
    sourceProjectId: params.sourceProjectId,
    sourceDatabaseId: params.sourceDatabaseId,
    sourceMode: params.sourceMode,
    exportedAt: params.exportedAt ?? new Date().toISOString(),
    collections: sortedCollections,
    totalDocs: documents.length,
    countsByCollection,
    snapshotSha256: buildSnapshotDigest(documents),
    attemptDigests
  };

  return { manifest, documents };
}

export function verifyBackupPayloadIntegrity(payload: BackupPayload): void {
  if (!payload || typeof payload !== 'object' || !payload.manifest || !Array.isArray(payload.documents)) {
    throw new Error('Invalid backup archive payload structure.');
  }
  const { manifest, documents } = payload;
  if (manifest.format !== BACKUP_ARCHIVE_FORMAT) {
    throw new Error('Unsupported backup archive format.');
  }
  if (manifest.totalDocs !== documents.length) {
    throw new Error(`Archive document count mismatch (manifest=${manifest.totalDocs}, actual=${documents.length}).`);
  }
  const seenPaths = new Set<string>();
  const computedCounts: Record<string, number> = {};
  for (const col of manifest.collections) {
    computedCounts[col] = 0;
  }
  const computedAttempts: BackupAttemptDigest[] = [];

  for (const docItem of documents) {
    if (!docItem || typeof docItem.path !== 'string' || !docItem.data) {
      throw new Error('Corrupt document entry inside backup archive.');
    }
    if (seenPaths.has(docItem.path)) {
      throw new Error(`Duplicate document path in archive: ${docItem.path}`);
    }
    seenPaths.add(docItem.path);
    const recomputedDocSha = sha256Hex(JSON.stringify(docItem.data));
    if (recomputedDocSha !== docItem.sha256) {
      throw new Error(`Document digest mismatch for ${docItem.path}.`);
    }
    computedCounts[docItem.rootCollection] = (computedCounts[docItem.rootCollection] ?? 0) + 1;
    if (docItem.rootCollection === 'testAttempts' && docItem.path.split('/').length === 2) {
      computedAttempts.push(computeCanonicalAttemptDigest(docItem.path, docItem.data));
    }
  }

  for (const [col, count] of Object.entries(manifest.countsByCollection)) {
    if ((computedCounts[col] ?? 0) !== count) {
      throw new Error(`Collection count mismatch for "${col}".`);
    }
  }

  const recomputedSnapshotSha = buildSnapshotDigest(documents);
  if (recomputedSnapshotSha !== manifest.snapshotSha256) {
    throw new Error('Archive snapshot SHA-256 digest mismatch.');
  }

  computedAttempts.sort((a, b) => a.path.localeCompare(b.path));
  const manifestAttempts = [...manifest.attemptDigests].sort((a, b) => a.path.localeCompare(b.path));
  if (JSON.stringify(computedAttempts) !== JSON.stringify(manifestAttempts)) {
    throw new Error('Archive attempt digest manifest mismatch.');
  }
}

export function encryptBackupPayloadToEnvelope(
  payload: BackupPayload,
  passphrase: string
): EncryptedArchiveEnvelope {
  const validPassphrase = assertValidArchivePassphrase(passphrase);
  verifyBackupPayloadIntegrity(payload);

  const salt = crypto.randomBytes(SALT_LENGTH);
  const iv = crypto.randomBytes(IV_LENGTH);
  const key = crypto.scryptSync(validPassphrase, salt, KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P
  });

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(BACKUP_ARCHIVE_FORMAT, 'utf8'));
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  key.fill(0);

  return {
    format: BACKUP_ARCHIVE_FORMAT,
    kdf: 'scrypt',
    kdfParams: { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, dkLen: KEY_LENGTH },
    cipher: 'aes-256-gcm',
    saltBase64: salt.toString('base64'),
    ivBase64: iv.toString('base64'),
    authTagBase64: authTag.toString('base64'),
    ciphertextBase64: ciphertext.toString('base64')
  };
}

export function decryptBackupEnvelope(
  envelope: EncryptedArchiveEnvelope,
  passphrase: string
): BackupPayload {
  const validPassphrase = assertValidArchivePassphrase(passphrase);
  if (!envelope || typeof envelope !== 'object') {
    throw new Error('Invalid encrypted archive envelope.');
  }
  if (
    envelope.format !== BACKUP_ARCHIVE_FORMAT ||
    envelope.kdf !== 'scrypt' ||
    envelope.cipher !== 'aes-256-gcm'
  ) {
    throw new Error('Unsupported encrypted archive envelope format or cipher.');
  }
  const salt = Buffer.from(envelope.saltBase64 || '', 'base64');
  const iv = Buffer.from(envelope.ivBase64 || '', 'base64');
  const authTag = Buffer.from(envelope.authTagBase64 || '', 'base64');
  const ciphertext = Buffer.from(envelope.ciphertextBase64 || '', 'base64');
  if (salt.length !== SALT_LENGTH || iv.length !== IV_LENGTH || authTag.length !== 16 || ciphertext.length === 0) {
    throw new Error('Corrupt encrypted archive parameters.');
  }

  const key = crypto.scryptSync(validPassphrase, salt, KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P
  });

  let plaintext: Buffer;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(BACKUP_ARCHIVE_FORMAT, 'utf8'));
    decipher.setAuthTag(authTag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error('Archive decryption failed (wrong passphrase or tampered archive).');
  } finally {
    key.fill(0);
  }

  let parsed: BackupPayload;
  try {
    parsed = JSON.parse(plaintext.toString('utf8')) as BackupPayload;
  } catch {
    throw new Error('Archive plaintext payload is not valid JSON.');
  }
  verifyBackupPayloadIntegrity(parsed);
  return parsed;
}

export function writeEncryptedArchiveFile(
  filePath: string,
  payload: BackupPayload,
  passphrase: string
): void {
  const envelope = encryptBackupPayloadToEnvelope(payload, passphrase);
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(path.resolve(filePath), JSON.stringify(envelope, null, 2), {
    encoding: 'utf8',
    mode: 0o600
  });
}

export function readAndVerifyEncryptedArchiveFile(
  filePath: string,
  passphrase: string
): BackupPayload {
  const raw = fs.readFileSync(path.resolve(filePath), 'utf8');
  let envelope: EncryptedArchiveEnvelope;
  try {
    envelope = JSON.parse(raw) as EncryptedArchiveEnvelope;
  } catch {
    throw new Error('Encrypted archive file is not valid JSON.');
  }
  return decryptBackupEnvelope(envelope, passphrase);
}

export async function assertEmulatorTargetDatabaseIsEmpty(
  targetDb: Firestore,
  targetProjectId: string
): Promise<void> {
  assertStrictEmulatorHost();
  assertDemoProjectId(targetProjectId, 'target');
  const existingCols = await targetDb.listCollections();
  for (const col of existingCols) {
    const snap = await col.limit(1).get();
    if (!snap.empty) {
      throw new Error(
        `Refusing restore rehearsal: target emulator database "${targetProjectId}" is not empty (found data in "${col.id}").`
      );
    }
  }
}

/**
 * Restores a verified backup payload strictly into an EMPTY isolated demo-* Firestore emulator database.
 * Unconditionally refuses non-demo projects and invalid emulator hosts.
 */
export async function restoreBackupPayloadToEmptyEmulatorTarget(params: {
  targetDb: Firestore;
  targetProjectId: string;
  payload: BackupPayload;
}): Promise<{ restoredDocs: number; snapshotSha256: string }> {
  assertStrictEmulatorHost();
  assertDemoProjectId(params.targetProjectId, 'target');
  verifyBackupPayloadIntegrity(params.payload);

  if (params.payload.manifest.sourceProjectId === params.targetProjectId) {
    throw new Error(
      'Refusing restore rehearsal: target demo-* project must be separate from archive source project.'
    );
  }

  await assertEmulatorTargetDatabaseIsEmpty(params.targetDb, params.targetProjectId);

  const batchSize = 250;
  for (let i = 0; i < params.payload.documents.length; i += batchSize) {
    const batch = params.targetDb.batch();
    for (const item of params.payload.documents.slice(i, i + batchSize)) {
      const ref = params.targetDb.doc(item.path);
      const data = decodeFirestoreValue(item.data, params.targetDb) as Record<string, unknown>;
      batch.create(ref, data);
    }
    await batch.commit();
  }

  return {
    restoredDocs: params.payload.documents.length,
    snapshotSha256: params.payload.manifest.snapshotSha256
  };
}
