import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { initializeApp, applicationDefault, cert, deleteApp, getApps, type App } from 'firebase-admin/app';
import type { Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import type {
  AdminAuditLog,
  LeaderboardEntryDoc,
  NotificationAnnouncement,
  PlatformSettings,
  Question,
  TeacherProfile,
  Test,
  TestAnswerKeyDoc,
  TestAttempt,
  UserAccount
} from '../src/types/quiz.ts';
import { assembleQuestionsFromChunks } from '../src/lib/testAnswerKeys.ts';
import { extractSignInProviderFromClaims } from '../src/lib/bootstrapOwner.ts';
import {
  buildStandingKey,
  buildStandingKeyPrefixRange,
  buildStandingKeyStrictlyHigherRange
} from '../src/lib/testStanding.ts';
import type {
  AttemptStandingPageResult,
  ExamSessionDoc,
  ExamStoreAdapter,
  ExamTransactionContext
} from './examEngineService.ts';

export interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId: string;
}

declare const __SPARK_FIREBASE_CONFIG__: FirebaseAppletConfig | null | undefined;

export function loadFirebaseConfig(): FirebaseAppletConfig {
  if (typeof __SPARK_FIREBASE_CONFIG__ !== 'undefined' && __SPARK_FIREBASE_CONFIG__ !== null) {
    const projectId =
      typeof __SPARK_FIREBASE_CONFIG__.projectId === 'string'
        ? __SPARK_FIREBASE_CONFIG__.projectId.trim()
        : '';
    const firestoreDatabaseId =
      typeof __SPARK_FIREBASE_CONFIG__.firestoreDatabaseId === 'string'
        ? __SPARK_FIREBASE_CONFIG__.firestoreDatabaseId.trim()
        : '';
    if (!projectId || !firestoreDatabaseId) {
      throw new Error('Bundled Spark Firebase configuration is invalid.');
    }
    return { projectId, firestoreDatabaseId };
  }

  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    process.env.LAMBDA_TASK_ROOT
      ? path.resolve(process.env.LAMBDA_TASK_ROOT, 'firebase-applet-config.json')
      : null,
    path.resolve(moduleDir, '..', 'firebase-applet-config.json'),
    path.resolve(moduleDir, '..', '..', 'firebase-applet-config.json'),
    path.resolve(moduleDir, 'firebase-applet-config.json')
  ].filter((p): p is string => Boolean(p));

  const configPath = candidates.find(candidate => fs.existsSync(candidate));
  if (!configPath) {
    throw new Error('Firebase client configuration file (firebase-applet-config.json) was not found.');
  }

  const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  return {
    projectId: String(raw.projectId || ''),
    firestoreDatabaseId: String(raw.firestoreDatabaseId || '(default)')
  };
}

export interface VerifiedCallerToken {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  claims: Record<string, unknown>;
  signInProvider?: string | null;
}

export class RoleStoreHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'RoleStoreHttpError';
    this.status = status;
  }
}

export interface RoleStoreAdapter {
  readonly mode: 'admin_sdk' | 'verified_token_rest';
  readonly customClaimsSupported: boolean;
  getUser(uid: string): Promise<UserAccount | null>;
  listAllUsers(): Promise<UserAccount[]>;
  getTeacherProfile(uid: string): Promise<TeacherProfile | null>;
  setCustomClaims(uid: string, claims: Record<string, unknown>, revokeTokens?: boolean): Promise<boolean>;
  commitChanges(params: {
    userUpdates?: { uid: string; data: Record<string, unknown> };
    teacherProfileUpdates?: { uid: string; data: Record<string, unknown> };
    studentProfileInit?: { uid: string; data: Record<string, unknown> };
    notificationCreate?: NotificationAnnouncement;
    auditLogCreate: AdminAuditLog;
  }): Promise<void>;
  deleteAccountData?(uid: string, auditLogCreate: AdminAuditLog): Promise<boolean>;
  listAuthMetadata?(): Promise<Record<string, { lastSignInTime?: string; creationTime?: string }>>;
}

// ---------------------------------------------------------------------------
// Firebase Admin SDK Initialization (Explicit JSON OR Verified Managed ADC)
// ---------------------------------------------------------------------------
export type AdminCredentialSource = 'none' | 'service_account' | 'adc';

const MANAGED_ADMIN_APP_NAME = 'sanskar-managed-admin';
const ADC_VERIFIED_TTL_MS = 60_000;
const ADC_FAILED_TTL_MS = 15_000;
const ADC_IAM_UNAVAILABLE_TTL_MS = 300_000;
const ADC_PROBE_TIMEOUT_MS = 6_000;

export function isVercelRuntime(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.VERCEL || env.VERCEL_ENV || env.VERCEL_URL);
}

export function isTrustedGoogleServerRuntime(
  env: Record<string, string | undefined> = process.env
): boolean {
  if (isVercelRuntime(env)) {
    return false;
  }
  return Boolean(
    env.GOOGLE_APPLICATION_CREDENTIALS?.trim() ||
      env.K_SERVICE?.trim() ||
      env.CLOUD_RUN_JOB?.trim() ||
      env.FUNCTION_TARGET?.trim() ||
      env.GAE_ENV?.trim()
  );
}

interface ReadinessCacheEntry {
  verified: boolean;
  checkedAtMs: number;
  source: AdminCredentialSource;
  projectId: string;
  databaseId: string;
  ttlMs?: number;
}

let adminApp: App | null = null;
let adminAuth: Auth | null = null;
let adminAuthPromise: Promise<Auth> | null = null;
let adminDb: Firestore | null = null;
let adminConfig: FirebaseAppletConfig | null = null;
let adminInitAttempted = false;
let credentialSource: AdminCredentialSource = 'none';
let readinessCache: ReadinessCacheEntry | null = null;
let readinessProbeInFlight: Promise<boolean> | null = null;
let readinessProbeToken: object | null = null;
let readinessGeneration = 0;
let lastLoggedReadinessNoticeKey: string | null = null;

export async function loadAdminAuthModule(): Promise<typeof import('firebase-admin/auth')> {
  return import('firebase-admin/auth');
}

async function getLazyAdminAuth(app: App): Promise<Auth> {
  if (adminAuth) return adminAuth;
  if (!adminAuthPromise) {
    adminAuthPromise = loadAdminAuthModule()
      .then(({ getAuth }) => {
        adminAuth = getAuth(app);
        return adminAuth;
      })
      .catch(err => {
        adminAuthPromise = null;
        throw err;
      });
  }
  return adminAuthPromise;
}

export function _resetAdminSdkStateForTests(): void {
  readinessGeneration += 1;
  adminInitAttempted = false;
  credentialSource = 'none';
  adminConfig = null;
  readinessCache = null;
  readinessProbeInFlight = null;
  readinessProbeToken = null;
  lastLoggedReadinessNoticeKey = null;
  adminAuth = null;
  adminAuthPromise = null;
  adminDb = null;
  cachedCerts = {};
  certsExpiresAtMs = 0;
  certsFetchInFlight = null;
  const appToDelete = adminApp;
  adminApp = null;
  if (appToDelete) {
    deleteApp(appToDelete).catch(() => {});
  }
}

export function isPermissionOrAuthProbeFailure(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; message?: unknown };
  const code = rec.code;
  const msg = typeof rec.message === 'string' ? rec.message.toLowerCase() : '';
  return (
    code === 7 ||
    code === 16 ||
    code === 'permission-denied' ||
    code === 'unauthenticated' ||
    code === 'auth/insufficient-permission' ||
    msg.includes('permission_denied') ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('insufficient permission') ||
    msg.includes('could not refresh access token') ||
    msg.includes('could not load the default credentials') ||
    msg.includes('unauthenticated')
  );
}

function findMatchingManagedAdminApp(expectedProjectId: string): {
  app: App | null;
  conflict: boolean;
} {
  // Never fall back to getApps()[0]: unrelated apps (e.g., emulator apps or other projects) must stay isolated.
  const existing = getApps().find(a => a.name === MANAGED_ADMIN_APP_NAME);
  if (!existing) {
    return { app: null, conflict: false };
  }
  const existingProjectId =
    typeof existing.options?.projectId === 'string' ? existing.options.projectId.trim() : '';
  if (existingProjectId !== expectedProjectId) {
    return { app: null, conflict: true };
  }
  return { app: existing, conflict: false };
}

function verifyFirestoreTargetMatchesConfig(db: Firestore, config: FirebaseAppletConfig): boolean {
  const dbInternal = db as unknown as {
    _settings?: { projectId?: string; databaseId?: string };
    _projectId?: string;
    databaseId?: string;
  };
  const actualProjectId = dbInternal._settings?.projectId || dbInternal._projectId || '';
  const actualDatabaseId = dbInternal.databaseId || dbInternal._settings?.databaseId || '';
  if (actualProjectId && actualProjectId !== config.projectId) {
    return false;
  }
  if (actualDatabaseId && actualDatabaseId !== config.firestoreDatabaseId) {
    return false;
  }
  return true;
}

function classifyReadinessProbeFailure(err: unknown): string {
  if (!err || typeof err !== 'object') return 'probe_error';
  const rec = err as { code?: unknown; message?: unknown };
  const msg = typeof rec.message === 'string' ? rec.message.toLowerCase() : '';
  if (msg.includes('timed out')) return 'timeout';
  if (
    rec.code === 7 ||
    rec.code === 'permission-denied' ||
    rec.code === 'auth/insufficient-permission' ||
    msg.includes('permission_denied') ||
    msg.includes('missing or insufficient permissions')
  ) {
    return 'permission_denied';
  }
  if (rec.code === 16 || rec.code === 'unauthenticated' || msg.includes('unauthenticated')) {
    return 'unauthenticated';
  }
  return 'probe_error';
}

function resetFailedInitState(): {
  app: null;
  db: null;
  source: 'none';
  config: null;
} {
  adminApp = null;
  adminAuth = null;
  adminAuthPromise = null;
  adminDb = null;
  adminConfig = null;
  readinessCache = null;
  credentialSource = 'none';
  return { app: null, db: null, source: 'none', config: null };
}

function tryInitAdminSdk(): {
  app: App | null;
  db: Firestore | null;
  source: AdminCredentialSource;
  config: FirebaseAppletConfig | null;
} {
  if (adminInitAttempted) {
    return { app: adminApp, db: adminDb, source: credentialSource, config: adminConfig };
  }
  adminInitAttempted = true;

  const rawCreds = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  const config = loadFirebaseConfig();
  if (!config.projectId) {
    console.warn('[firebaseAdmin] Missing projectId in firebase-applet-config.json; Admin SDK disabled.');
    return resetFailedInitState();
  }

  if (rawCreds) {
    try {
      const parsed = rawCreds.startsWith('{')
        ? JSON.parse(rawCreds)
        : JSON.parse(fs.readFileSync(path.resolve(process.cwd(), rawCreds), 'utf-8'));

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        console.warn('[firebaseAdmin] FIREBASE_SERVICE_ACCOUNT_JSON must be a JSON object.');
        return resetFailedInitState();
      }
      const serviceAccount = parsed as Record<string, unknown>;
      const certProjectId =
        typeof serviceAccount.project_id === 'string' ? serviceAccount.project_id.trim() : '';
      if (certProjectId && certProjectId !== config.projectId) {
        console.warn(
          '[firebaseAdmin] FIREBASE_SERVICE_ACCOUNT_JSON project_id does not match configured projectId; refusing initialization.'
        );
        return resetFailedInitState();
      }

      const { app: existing, conflict } = findMatchingManagedAdminApp(config.projectId);
      if (conflict) {
        console.warn(
          '[firebaseAdmin] Existing managed admin app targets a different projectId; refusing reuse.'
        );
        return resetFailedInitState();
      }

      adminApp =
        existing ||
        initializeApp(
          {
            credential: cert(serviceAccount),
            projectId: config.projectId
          },
          MANAGED_ADMIN_APP_NAME
        );

      adminDb = getFirestore(adminApp, config.firestoreDatabaseId);
      adminConfig = config;
      credentialSource = 'service_account';
      return { app: adminApp, db: adminDb, source: credentialSource, config: adminConfig };
    } catch {
      console.warn('[firebaseAdmin] FIREBASE_SERVICE_ACCOUNT_JSON present but could not initialize Admin SDK.');
      return resetFailedInitState();
    }
  }

  if (isTrustedGoogleServerRuntime(process.env)) {
    try {
      const { app: existing, conflict } = findMatchingManagedAdminApp(config.projectId);
      if (conflict) {
        console.warn(
          '[firebaseAdmin] Existing managed admin app targets a different projectId; refusing reuse.'
        );
        return resetFailedInitState();
      }

      adminApp =
        existing ||
        initializeApp(
          {
            credential: applicationDefault(),
            projectId: config.projectId
          },
          MANAGED_ADMIN_APP_NAME
        );

      adminDb = getFirestore(adminApp, config.firestoreDatabaseId);
      adminConfig = config;
      credentialSource = 'adc';
      return { app: adminApp, db: adminDb, source: credentialSource, config: adminConfig };
    } catch {
      console.warn('[firebaseAdmin] Trusted Google server runtime detected, but ADC Admin SDK initialization failed.');
      return resetFailedInitState();
    }
  }

  return resetFailedInitState();
}

export async function probeManagedFirestoreAccess(db: Firestore): Promise<boolean> {
  const probePromise = db
    .collection('platformSettings')
    .doc('global')
    .get()
    .then(() => true);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Admin Firestore readiness probe timed out.')), ADC_PROBE_TIMEOUT_MS);
  });

  try {
    return await Promise.race([probePromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function runBoundedProbe(
  db: Firestore,
  probeFn: (db: Firestore) => Promise<boolean>
): Promise<boolean> {
  if (probeFn === probeManagedFirestoreAccess) {
    return probeManagedFirestoreAccess(db);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Admin Firestore readiness probe timed out.')), ADC_PROBE_TIMEOUT_MS);
  });
  try {
    return Boolean(await Promise.race([probeFn(db), timeoutPromise]));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isReadinessCacheFresh(
  cache: ReadinessCacheEntry | null,
  source: AdminCredentialSource,
  config: FirebaseAppletConfig
): cache is ReadinessCacheEntry {
  if (!cache) return false;
  if (
    cache.source !== source ||
    cache.projectId !== config.projectId ||
    cache.databaseId !== config.firestoreDatabaseId
  ) {
    return false;
  }
  const ttl = cache.ttlMs ?? (cache.verified ? ADC_VERIFIED_TTL_MS : ADC_FAILED_TTL_MS);
  return Date.now() - cache.checkedAtMs < ttl;
}

export async function verifyAdminSdkReadiness(options?: {
  forceRefresh?: boolean;
  probeDb?: (db: Firestore) => Promise<boolean>;
}): Promise<boolean> {
  const { app, db, source, config } = tryInitAdminSdk();
  if (!app || !db || source === 'none' || !config) {
    readinessCache = null;
    return false;
  }

  // Both explicit service_account and managed ADC MUST pass a bounded, cached, read-only named-DB proof.
  if (!options?.forceRefresh && isReadinessCacheFresh(readinessCache, source, config)) {
    return readinessCache.verified;
  }

  if (!options?.forceRefresh && readinessProbeInFlight) {
    return readinessProbeInFlight;
  }

  const probeGeneration = options?.forceRefresh ? ++readinessGeneration : readinessGeneration;
  if (options?.forceRefresh) {
    readinessCache = null;
  }

  const probeToken = {};
  const probeFn = options?.probeDb ?? probeManagedFirestoreAccess;
  const probePromise = (async () => {
    try {
      if (!verifyFirestoreTargetMatchesConfig(db, config)) {
        console.warn('[firebaseAdmin] Readiness probe failed closed: target_mismatch');
        if (probeGeneration === readinessGeneration) {
          readinessCache = {
            verified: false,
            checkedAtMs: Date.now(),
            source,
            projectId: config.projectId,
            databaseId: config.firestoreDatabaseId
          };
        }
        return false;
      }

      const ok = Boolean(await runBoundedProbe(db, probeFn));
      if (ok) {
        lastLoggedReadinessNoticeKey = null;
      } else {
        console.warn('[firebaseAdmin] Readiness probe failed closed: probe_returned_false');
      }
      if (probeGeneration === readinessGeneration) {
        readinessCache = {
          verified: ok,
          checkedAtMs: Date.now(),
          source,
          projectId: config.projectId,
          databaseId: config.firestoreDatabaseId
        };
      }
      return ok;
    } catch (err) {
      const category = classifyReadinessProbeFailure(err);
      const isExpectedAdcIamAbsence =
        source === 'adc' && (category === 'permission_denied' || category === 'unauthenticated');
      if (isExpectedAdcIamAbsence) {
        const noticeKey = `${source}:${config.projectId}:${config.firestoreDatabaseId}:${category}`;
        if (lastLoggedReadinessNoticeKey !== noticeKey) {
          lastLoggedReadinessNoticeKey = noticeKey;
          console.info(
            '[firebaseAdmin] Managed runtime has no Admin SDK access to this project; operating in client-verified REST mode.'
          );
        }
      } else {
        console.warn(`[firebaseAdmin] Readiness probe failed closed: ${category}`);
      }
      if (probeGeneration === readinessGeneration) {
        readinessCache = {
          verified: false,
          checkedAtMs: Date.now(),
          source,
          projectId: config.projectId,
          databaseId: config.firestoreDatabaseId,
          ttlMs: isExpectedAdcIamAbsence ? ADC_IAM_UNAVAILABLE_TTL_MS : ADC_FAILED_TTL_MS
        };
      }
      return false;
    } finally {
      if (readinessProbeToken === probeToken) {
        readinessProbeInFlight = null;
        readinessProbeToken = null;
      }
    }
  })();

  readinessProbeToken = probeToken;
  readinessProbeInFlight = probePromise;
  return probePromise;
}

export function getAdminCredentialSource(): AdminCredentialSource {
  const { source } = tryInitAdminSdk();
  return source;
}

export function isAdminSdkConfigured(): boolean {
  const { app, db, source, config } = tryInitAdminSdk();
  if (!app || !db || source === 'none' || !config) return false;
  return Boolean(
    isReadinessCacheFresh(readinessCache, source, config) && readinessCache.verified
  );
}

export function getAdminFirestoreDb(): Firestore | null {
  const { db } = tryInitAdminSdk();
  return isAdminSdkConfigured() ? db : null;
}

// ---------------------------------------------------------------------------
// Cryptographic Firebase ID Token Verification (Google Public x509 Certs)
// ---------------------------------------------------------------------------
const GOOGLE_CERTS_FETCH_TIMEOUT_MS = 6_000;
let cachedCerts: Record<string, string> = {};
let certsExpiresAtMs = 0;
let certsFetchInFlight: Promise<Record<string, string>> | null = null;

export async function fetchGoogleSecureTokenCerts(options?: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<Record<string, string>> {
  if (Date.now() < certsExpiresAtMs && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  if (certsFetchInFlight) {
    return certsFetchInFlight;
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? GOOGLE_CERTS_FETCH_TIMEOUT_MS;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;

  const fetchPromise = (async () => {
    try {
      const resp = await fetchImpl(
        'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
        { signal: controller?.signal }
      );
      if (!resp.ok) {
        throw new Error(`Failed to fetch Google Firebase public keys (${resp.status})`);
      }
      const cacheControl = resp.headers.get('cache-control') || '';
      const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
      const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
      cachedCerts = (await resp.json()) as Record<string, string>;
      certsExpiresAtMs = Date.now() + Math.max(60, maxAgeSec) * 1000;
      return cachedCerts;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  })();

  certsFetchInFlight = fetchPromise;
  try {
    return await fetchPromise;
  } finally {
    if (certsFetchInFlight === fetchPromise) {
      certsFetchInFlight = null;
    }
  }
}

function decodeBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

export async function verifyCallerFirebaseIdToken(idToken: string): Promise<VerifiedCallerToken> {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Missing Firebase ID token.');
  }

  // Prefer Admin SDK verifyIdToken(token, true) when service-account or verified Auth Admin is active
  const { app, source } = tryInitAdminSdk();
  if (app && source === 'service_account') {
    const auth = await getLazyAdminAuth(app);
    const decoded = await auth.verifyIdToken(idToken, true);
    return {
      uid: decoded.uid,
      email: decoded.email || null,
      emailVerified: decoded.email_verified === true,
      name: (decoded.name as string) || null,
      claims: decoded as unknown as Record<string, unknown>,
      signInProvider: extractSignInProviderFromClaims(decoded as unknown as Record<string, unknown>)
    };
  }
  if (app && source === 'adc' && isAdminSdkConfigured()) {
    try {
      const auth = await getLazyAdminAuth(app);
      const decoded = await auth.verifyIdToken(idToken, true);
      return {
        uid: decoded.uid,
        email: decoded.email || null,
        emailVerified: decoded.email_verified === true,
        name: (decoded.name as string) || null,
        claims: decoded as unknown as Record<string, unknown>,
        signInProvider: extractSignInProviderFromClaims(decoded as unknown as Record<string, unknown>)
      };
    } catch (err) {
      // If ADC only has Firestore IAM (roles/datastore.user) without Identity Toolkit Auth Admin IAM,
      // fall through strictly to full RS256 Google public cert verification (never for expired/invalid tokens).
      if (!isPermissionOrAuthProbeFailure(err)) {
        throw err;
      }
    }
  }

  // Zero-secret fallback: full RS256 signature verification against Google's official Firebase certs
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  let header: { alg?: string; kid?: string };
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(decodeBase64Url(headerB64).toString('utf-8')) as {
      alg?: string;
      kid?: string;
    };
    payload = JSON.parse(decodeBase64Url(payloadB64).toString('utf-8')) as Record<string, unknown>;
  } catch {
    throw new Error('Malformed Firebase ID token.');
  }

  if (!header || typeof header !== 'object' || !payload || typeof payload !== 'object' || header.alg !== 'RS256' || !header.kid) {
    throw new Error('Invalid token algorithm or key identifier.');
  }

  const certs = await fetchGoogleSecureTokenCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    throw new Error('Firebase token signing key not recognized.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const signature = decodeBase64Url(signatureB64);

  if (!verifier.verify(certPem, signature)) {
    throw new Error('Invalid Firebase ID token signature.');
  }

  const config = loadFirebaseConfig();
  const nowSec = Math.floor(Date.now() / 1000);
  const exp = Number(payload.exp || 0);
  const iat = Number(payload.iat || 0);
  const sub = typeof payload.sub === 'string' ? payload.sub : '';

  if (!sub || sub.length > 128) {
    throw new Error('Invalid Firebase subject claim.');
  }
  if (exp <= nowSec) {
    throw new Error('Firebase ID token has expired.');
  }
  if (iat > nowSec + 300) {
    throw new Error('Firebase ID token issued-at timestamp is invalid.');
  }
  if (payload.aud !== config.projectId) {
    throw new Error('Firebase ID token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${config.projectId}`) {
    throw new Error('Firebase ID token issuer mismatch.');
  }

  return {
    uid: sub,
    email: typeof payload.email === 'string' ? payload.email : null,
    emailVerified: payload.email_verified === true,
    name: typeof payload.name === 'string' ? payload.name : null,
    claims: payload,
    signInProvider: extractSignInProviderFromClaims(payload)
  };
}

// ---------------------------------------------------------------------------
// Store Adapter 1: Firebase Admin SDK
// ---------------------------------------------------------------------------
export class AdminSdkRoleStore implements RoleStoreAdapter {
  readonly mode = 'admin_sdk' as const;
  readonly customClaimsSupported = true;
  private app: App;
  private db: Firestore;
  private getAuthFn: () => Promise<Pick<Auth, 'setCustomUserClaims' | 'revokeRefreshTokens' | 'deleteUser' | 'listUsers'>>;

  constructor(
    app: App,
    db: Firestore,
    getAuthFn?: () => Promise<Pick<Auth, 'setCustomUserClaims' | 'revokeRefreshTokens' | 'deleteUser' | 'listUsers'>>
  ) {
    this.app = app;
    this.db = db;
    this.getAuthFn = getAuthFn ?? (() => getLazyAdminAuth(this.app));
  }

  async getUser(uid: string): Promise<UserAccount | null> {
    const snap = await this.db.collection('users').doc(uid).get();
    if (!snap.exists) return null;
    return normalizeUserDoc(snap.id, snap.data() || {});
  }

  async listAllUsers(): Promise<UserAccount[]> {
    const snap = await this.db.collection('users').get();
    return snap.docs.map(d => normalizeUserDoc(d.id, d.data() || {}));
  }

  async getTeacherProfile(uid: string): Promise<TeacherProfile | null> {
    const snap = await this.db.collection('teacherProfiles').doc(uid).get();
    if (!snap.exists) return null;
    return { id: snap.id, ...(snap.data() as Omit<TeacherProfile, 'id'>) };
  }

  async setCustomClaims(uid: string, claims: Record<string, unknown>, revokeTokens = false): Promise<boolean> {
    try {
      const auth = await this.getAuthFn();
      await auth.setCustomUserClaims(uid, claims);
      if (revokeTokens) {
        await auth.revokeRefreshTokens(uid);
      }
      return true;
    } catch (err) {
      if (credentialSource === 'adc' && isPermissionOrAuthProbeFailure(err)) {
        console.warn('[firebaseAdmin] Managed ADC lacks Auth Admin IAM for custom claims; skipping claims sync.');
        return false;
      }
      throw err;
    }
  }

  async commitChanges(params: {
    userUpdates?: { uid: string; data: Record<string, unknown> };
    teacherProfileUpdates?: { uid: string; data: Record<string, unknown> };
    studentProfileInit?: { uid: string; data: Record<string, unknown> };
    notificationCreate?: NotificationAnnouncement;
    auditLogCreate: AdminAuditLog;
  }): Promise<void> {
    const batch = this.db.batch();
    if (params.userUpdates) {
      batch.set(this.db.collection('users').doc(params.userUpdates.uid), stripUndefined(params.userUpdates.data), {
        merge: true
      });
    }
    if (params.teacherProfileUpdates) {
      batch.set(
        this.db.collection('teacherProfiles').doc(params.teacherProfileUpdates.uid),
        stripUndefined(params.teacherProfileUpdates.data),
        { merge: true }
      );
    }
    if (params.studentProfileInit) {
      batch.set(
        this.db.collection('studentProfiles').doc(params.studentProfileInit.uid),
        stripUndefined(params.studentProfileInit.data),
        { merge: true }
      );
    }
    if (params.notificationCreate) {
      batch.set(
        this.db.collection('notifications').doc(params.notificationCreate.id),
        stripUndefined(params.notificationCreate as unknown as Record<string, unknown>)
      );
    }
    batch.set(
      this.db.collection('auditLogs').doc(params.auditLogCreate.id),
      stripUndefined(params.auditLogCreate as unknown as Record<string, unknown>)
    );
    await batch.commit();
  }

  async deleteAccountData(uid: string, auditLogCreate: AdminAuditLog): Promise<boolean> {
    let auth: Pick<Auth, 'deleteUser'>;
    try {
      auth = await this.getAuthFn();
    } catch {
      console.warn('[firebaseAdmin] Admin Auth initialization failed before account deletion.');
      throw new RoleStoreHttpError(
        503,
        'Account deletion is unavailable because server-side Firebase Admin Auth is not available. No account data was deleted.'
      );
    }

    let authAlreadyAbsent = false;
    try {
      await auth.deleteUser(uid);
    } catch (err) {
      const errorCode =
        err && typeof err === 'object' && 'code' in err ? (err as { code?: unknown }).code : undefined;
      if (errorCode === 'auth/user-not-found') {
        authAlreadyAbsent = true;
      } else if (isPermissionOrAuthProbeFailure(err)) {
        console.warn('[firebaseAdmin] Admin Auth deleteUser denied; no Firestore profile data was deleted.');
        throw new RoleStoreHttpError(
          503,
          'Account deletion is unavailable because server-side Firebase Admin Auth lacks permission to delete users. No account data was deleted.'
        );
      } else {
        console.warn(
          '[firebaseAdmin] Admin Auth deleteUser failed; no Firestore profile data was deleted.',
          typeof errorCode === 'string' ? errorCode : 'unknown'
        );
        throw new RoleStoreHttpError(
          502,
          'Firebase Authentication account deletion failed. No Firestore profile data was deleted.'
        );
      }
    }

    try {
      const batch = this.db.batch();
      batch.delete(this.db.collection('users').doc(uid));
      batch.delete(this.db.collection('teacherProfiles').doc(uid));
      batch.delete(this.db.collection('studentProfiles').doc(uid));
      batch.set(
        this.db.collection('auditLogs').doc(auditLogCreate.id),
        stripUndefined(auditLogCreate as unknown as Record<string, unknown>)
      );
      await batch.commit();
    } catch {
      console.warn(
        '[firebaseAdmin] Partial account deletion failure: Auth user deleted or absent, but Firestore cleanup failed.'
      );
      throw new RoleStoreHttpError(
        500,
        authAlreadyAbsent
          ? 'Partial account deletion failure: Firebase Authentication user was already absent, but Firestore profile data cleanup failed. Verify the account state before retrying.'
          : 'Partial account deletion failure: Firebase Authentication account was deleted, but Firestore profile data cleanup failed. Verify the account state before retrying.'
      );
    }

    return true;
  }

  async listAuthMetadata(): Promise<Record<string, { lastSignInTime?: string; creationTime?: string }>> {
    const metadataMap: Record<string, { lastSignInTime?: string; creationTime?: string }> = {};
    let pageToken: string | undefined;
    try {
      const auth = await this.getAuthFn();
      do {
        const result = await auth.listUsers(1000, pageToken);
        for (const u of result.users) {
          metadataMap[u.uid] = {
            lastSignInTime: u.metadata.lastSignInTime,
            creationTime: u.metadata.creationTime
          };
        }
        pageToken = result.pageToken;
      } while (pageToken);
      return metadataMap;
    } catch (err) {
      if (credentialSource === 'adc' && isPermissionOrAuthProbeFailure(err)) {
        console.warn('[firebaseAdmin] Managed ADC lacks Auth Admin IAM for user listing.');
        return {};
      }
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// Store Adapter 2: Verified ID Token + Firestore REST API v1 (Rules-Enforced)
// ---------------------------------------------------------------------------
type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { nullValue: null }
  | { mapValue: { fields: Record<string, FirestoreValue> } }
  | { arrayValue: { values: FirestoreValue[] } };

function toFirestoreValue(val: unknown): FirestoreValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(v => toFirestoreValue(v)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromFirestoreValue(val: Record<string, unknown>): unknown {
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    const arr = (val.arrayValue as { values?: Record<string, unknown>[] })?.values || [];
    return arr.map(fromFirestoreValue);
  }
  if ('mapValue' in val) {
    const fields = (val.mapValue as { fields?: Record<string, Record<string, unknown>> })?.fields || {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

function decodeFirestoreDoc(docJson: { name: string; fields?: Record<string, Record<string, unknown>> }): {
  id: string;
  data: Record<string, unknown>;
} {
  const id = docJson.name.split('/').pop() || '';
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(docJson.fields || {})) {
    data[k] = fromFirestoreValue(v);
  }
  return { id, data };
}

export class VerifiedTokenFirestoreRestStore implements RoleStoreAdapter {
  readonly mode = 'verified_token_rest' as const;
  readonly customClaimsSupported = false;
  private callerIdToken: string;
  private baseDocPath: string;
  private restBaseUrl: string;

  constructor(callerIdToken: string, config: FirebaseAppletConfig) {
    this.callerIdToken = callerIdToken;
    this.baseDocPath = `projects/${config.projectId}/databases/${config.firestoreDatabaseId}/documents`;
    this.restBaseUrl = `https://firestore.googleapis.com/v1/${this.baseDocPath}`;
  }

  private async restFetch(url: string, init?: RequestInit) {
    const resp = await fetch(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.callerIdToken}`,
        ...(init?.headers || {})
      }
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`Firestore REST error (${resp.status}): ${text}`);
    }
    return resp.json();
  }

  async getUser(uid: string): Promise<UserAccount | null> {
    try {
      const docJson = await this.restFetch(`${this.restBaseUrl}/users/${encodeURIComponent(uid)}`);
      const { id, data } = decodeFirestoreDoc(docJson);
      return normalizeUserDoc(id, data);
    } catch (err) {
      if (err instanceof Error && err.message.includes('(404)')) return null;
      throw err;
    }
  }

  async listAllUsers(): Promise<UserAccount[]> {
    const users: UserAccount[] = [];
    let pageToken = '';
    do {
      const qs = pageToken ? `?pageSize=300&pageToken=${encodeURIComponent(pageToken)}` : '?pageSize=300';
      const json = (await this.restFetch(`${this.restBaseUrl}/users${qs}`)) as {
        documents?: Array<{ name: string; fields?: Record<string, Record<string, unknown>> }>;
        nextPageToken?: string;
      };
      for (const docJson of json.documents || []) {
        const { id, data } = decodeFirestoreDoc(docJson);
        users.push(normalizeUserDoc(id, data));
      }
      pageToken = json.nextPageToken || '';
    } while (pageToken);
    return users;
  }

  async getTeacherProfile(uid: string): Promise<TeacherProfile | null> {
    try {
      const docJson = await this.restFetch(`${this.restBaseUrl}/teacherProfiles/${encodeURIComponent(uid)}`);
      const { id, data } = decodeFirestoreDoc(docJson);
      return { id, ...(data as Omit<TeacherProfile, 'id'>) };
    } catch (err) {
      if (err instanceof Error && err.message.includes('(404)')) return null;
      throw err;
    }
  }

  async setCustomClaims(): Promise<boolean> {
    // Requires FIREBASE_SERVICE_ACCOUNT_JSON to mint Admin Auth custom claims
    return false;
  }

  async commitChanges(params: {
    userUpdates?: { uid: string; data: Record<string, unknown> };
    teacherProfileUpdates?: { uid: string; data: Record<string, unknown> };
    studentProfileInit?: { uid: string; data: Record<string, unknown> };
    notificationCreate?: NotificationAnnouncement;
    auditLogCreate: AdminAuditLog;
  }): Promise<void> {
    const writes: Array<Record<string, unknown>> = [];

    if (params.userUpdates) {
      const cleaned = stripUndefined(params.userUpdates.data);
      const fieldPaths = Object.keys(cleaned);
      const fields: Record<string, FirestoreValue> = {};
      fieldPaths.forEach(k => {
        fields[k] = toFirestoreValue(cleaned[k]);
      });
      writes.push({
        updateMask: { fieldPaths },
        update: {
          name: `${this.baseDocPath}/users/${params.userUpdates.uid}`,
          fields
        }
      });
    }

    if (params.teacherProfileUpdates) {
      const cleaned = stripUndefined(params.teacherProfileUpdates.data);
      const fieldPaths = Object.keys(cleaned);
      const fields: Record<string, FirestoreValue> = {};
      fieldPaths.forEach(k => {
        fields[k] = toFirestoreValue(cleaned[k]);
      });
      writes.push({
        updateMask: { fieldPaths },
        update: {
          name: `${this.baseDocPath}/teacherProfiles/${params.teacherProfileUpdates.uid}`,
          fields
        }
      });
    }

    if (params.studentProfileInit) {
      const cleaned = stripUndefined(params.studentProfileInit.data);
      const fieldPaths = Object.keys(cleaned);
      const fields: Record<string, FirestoreValue> = {};
      fieldPaths.forEach(k => {
        fields[k] = toFirestoreValue(cleaned[k]);
      });
      writes.push({
        updateMask: { fieldPaths },
        update: {
          name: `${this.baseDocPath}/studentProfiles/${params.studentProfileInit.uid}`,
          fields
        }
      });
    }

    if (params.notificationCreate) {
      const cleaned = stripUndefined(params.notificationCreate as unknown as Record<string, unknown>);
      const fields: Record<string, FirestoreValue> = {};
      Object.keys(cleaned).forEach(k => {
        fields[k] = toFirestoreValue(cleaned[k]);
      });
      writes.push({
        update: {
          name: `${this.baseDocPath}/notifications/${params.notificationCreate.id}`,
          fields
        }
      });
    }

    {
      const cleaned = stripUndefined(params.auditLogCreate as unknown as Record<string, unknown>);
      const fields: Record<string, FirestoreValue> = {};
      Object.keys(cleaned).forEach(k => {
        fields[k] = toFirestoreValue(cleaned[k]);
      });
      writes.push({
        currentDocument: { exists: false },
        update: {
          name: `${this.baseDocPath}/auditLogs/${params.auditLogCreate.id}`,
          fields
        }
      });
    }

    await this.restFetch(`${this.restBaseUrl}:commit`, {
      method: 'POST',
      body: JSON.stringify({ writes })
    });
  }
}

export function createRoleStoreForCaller(callerIdToken: string): RoleStoreAdapter {
  const { app, db } = tryInitAdminSdk();
  if (app && db && isAdminSdkConfigured()) {
    return new AdminSdkRoleStore(app, db);
  }
  return new VerifiedTokenFirestoreRestStore(callerIdToken, loadFirebaseConfig());
}

export async function createVerifiedRoleStoreForCaller(callerIdToken: string): Promise<RoleStoreAdapter> {
  const ready = await verifyAdminSdkReadiness();
  const { app, db } = tryInitAdminSdk();
  if (ready && app && db) {
    return new AdminSdkRoleStore(app, db);
  }
  return new VerifiedTokenFirestoreRestStore(callerIdToken, loadFirebaseConfig());
}

// ---------------------------------------------------------------------------
// Store Adapter 3: Admin SDK Transactional Exam Store (Fail-Closed)
// ---------------------------------------------------------------------------
class AdminSdkExamStore implements ExamStoreAdapter {
  readonly mode = 'admin_sdk' as const;
  private db: Firestore;

  constructor(db: Firestore) {
    this.db = db;
  }

  async runTransaction<T>(fn: (tx: ExamTransactionContext) => Promise<T>): Promise<T> {
    return this.db.runTransaction(async fsTx => {
      const ctx: ExamTransactionContext = {
        getUser: async (uid: string) => {
          const snap = await fsTx.get(this.db.collection('users').doc(uid));
          if (!snap.exists) return null;
          return normalizeUserDoc(snap.id, snap.data() || {});
        },
        getTest: async (testId: string) => {
          const snap = await fsTx.get(this.db.collection('tests').doc(testId));
          if (!snap.exists) return null;
          const testData = { id: snap.id, ...(snap.data() as Omit<Test, 'id'>) };
          const inlineQuestions = Array.isArray(testData.questions) ? testData.questions : [];
          if (
            testData.questionStorage === 'chunks' ||
            (inlineQuestions.length === 0 && Number(testData.totalQuestions) > 0)
          ) {
            const chunksSnap = await fsTx.get(
              this.db
                .collection('tests')
                .doc(testId)
                .collection('candidateChunks')
                .orderBy('chunkIndex', 'asc')
            );
            const chunks = chunksSnap.docs.map(
              d => d.data() as { chunkIndex?: number; questions?: Question[] }
            );
            return {
              ...testData,
              questions: assembleQuestionsFromChunks<Question>(inlineQuestions, chunks)
            };
          }
          return testData;
        },
        getTestAnswerKeys: async (testId: string) => {
          const snap = await fsTx.get(this.db.collection('testAnswerKeys').doc(testId));
          if (!snap.exists) return null;
          return snap.data() as TestAnswerKeyDoc;
        },
        getAttemptById: async (attemptId: string) => {
          const snap = await fsTx.get(this.db.collection('testAttempts').doc(attemptId));
          if (!snap.exists) return null;
          return snap.data() as TestAttempt;
        },
        findExistingAttemptForStudent: async (testId: string, studentId: string) => {
          const q = this.db
            .collection('testAttempts')
            .where('testId', '==', testId)
            .where('studentId', '==', studentId)
            .limit(1);
          const snap = await fsTx.get(q);
          if (snap.empty) return null;
          return snap.docs[0].data() as TestAttempt;
        },
        getExamSession: async (sessionId: string) => {
          const snap = await fsTx.get(this.db.collection('examSessions').doc(sessionId));
          if (!snap.exists) return null;
          return { id: snap.id, ...(snap.data() as Omit<ExamSessionDoc, 'id'>) };
        },
        getPlatformSettings: async () => {
          const snap = await fsTx.get(this.db.collection('platformSettings').doc('global'));
          if (!snap.exists) return null;
          return snap.data() as PlatformSettings;
        },
        getStudentProfileRaw: async (uid: string) => {
          const snap = await fsTx.get(this.db.collection('studentProfiles').doc(uid));
          if (!snap.exists) return null;
          return (snap.data() || null) as Record<string, unknown> | null;
        },
        getLeaderboardEntryRaw: async (uid: string) => {
          const snap = await fsTx.get(this.db.collection('leaderboardEntries').doc(uid));
          if (!snap.exists) return null;
          return snap.data() as LeaderboardEntryDoc;
        },
        setExamSession: (sessionId: string, data: ExamSessionDoc, merge = false) => {
          const ref = this.db.collection('examSessions').doc(sessionId);
          fsTx.set(ref, stripUndefined(data as unknown as Record<string, unknown>), { merge });
        },
        createAttempt: (attemptId: string, data: TestAttempt) => {
          const ref = this.db.collection('testAttempts').doc(attemptId);
          const cleaned = stripUndefined(data as unknown as Record<string, unknown>);
          // Never trust any incoming standingKey; generate strictly server-side for official attempts only.
          delete cleaned.standingKey;
          if (cleaned.isDemo !== true) {
            const standingKey = buildStandingKey(
              typeof cleaned.testId === 'string' ? cleaned.testId : '',
              Number(cleaned.obtainedMarks)
            );
            if (standingKey) {
              cleaned.standingKey = standingKey;
            }
          }
          fsTx.create(ref, cleaned);
        },
        setStudentProfile: (uid: string, data: Record<string, unknown>, merge = true) => {
          const ref = this.db.collection('studentProfiles').doc(uid);
          fsTx.set(ref, stripUndefined(data), { merge });
        },
        setLeaderboardEntry: (uid: string, data: LeaderboardEntryDoc, merge = true) => {
          const ref = this.db.collection('leaderboardEntries').doc(uid);
          fsTx.set(ref, stripUndefined(data as unknown as Record<string, unknown>), { merge });
        }
      };

      return fn(ctx);
    });
  }

  async countAttemptsForTest(testId: string): Promise<{
    testTotal: number;
    keyedTotal: number;
  }> {
    const range = buildStandingKeyPrefixRange(testId);
    const [testSnap, keyedSnap] = await Promise.all([
      this.db.collection('testAttempts').where('testId', '==', testId).count().get(),
      range
        ? this.db
            .collection('testAttempts')
            .where('standingKey', '>=', range.start)
            .where('standingKey', '<', range.end)
            .count()
            .get()
        : Promise.resolve(null)
    ]);
    return {
      testTotal: Number(testSnap.data().count) || 0,
      keyedTotal: keyedSnap ? Number(keyedSnap.data().count) || 0 : 0
    };
  }

  async countAttemptsStrictlyHigherByStandingKey(
    testId: string,
    callerMarks: number
  ): Promise<number> {
    const range = buildStandingKeyStrictlyHigherRange(testId, callerMarks);
    if (!range) {
      throw new Error('Cannot construct standingKey range for invalid testId or marks.');
    }
    const snap = await this.db
      .collection('testAttempts')
      .where('standingKey', '>', range.after)
      .where('standingKey', '<', range.end)
      .count()
      .get();
    return Number(snap.data().count) || 0;
  }

  async listAttemptStandingProjectionPage(params: {
    testId: string;
    pageSize: number;
    cursor?: unknown;
  }): Promise<AttemptStandingPageResult> {
    const safePageSize = Math.max(1, Math.min(500, Math.floor(params.pageSize || 500)));
    let query = this.db
      .collection('testAttempts')
      .where('testId', '==', params.testId)
      .limit(safePageSize + 1);

    if (params.cursor !== undefined && params.cursor !== null) {
      query = query.startAfter(params.cursor);
    }

    const snap =
      typeof (query as { select?: (...fields: string[]) => typeof query }).select === 'function'
        ? await query.select('studentId', 'obtainedMarks', 'isDemo', 'standingKey').get()
        : await query.get();

    const hasMore = snap.docs.length > safePageSize;
    const pageDocs = hasMore ? snap.docs.slice(0, safePageSize) : snap.docs;
    const nextCursor = hasMore ? pageDocs[pageDocs.length - 1] : null;

    return {
      rows: pageDocs.map(d => {
        const data = (d.data() || {}) as Record<string, unknown>;
        return {
          docId: d.id,
          studentId: typeof data.studentId === 'string' ? data.studentId : '',
          obtainedMarks: Number(data.obtainedMarks),
          isDemo: data.isDemo === true,
          standingKey: typeof data.standingKey === 'string' ? data.standingKey : undefined
        };
      }),
      nextCursor,
      hasMore
    };
  }

  async listAttemptScoresForTest(
    testId: string,
    maxDocs: number
  ): Promise<Array<{ studentId: string; obtainedMarks: number; isDemo?: boolean }>> {
    const safeLimit = Math.max(1, Math.min(1_000_000, Math.floor(maxDocs)));
    const baseQuery = this.db
      .collection('testAttempts')
      .where('testId', '==', testId)
      .limit(safeLimit);
    const snap =
      typeof (baseQuery as { select?: (...fields: string[]) => typeof baseQuery }).select === 'function'
        ? await baseQuery.select('studentId', 'obtainedMarks', 'isDemo').get()
        : await baseQuery.get();

    return snap.docs.map(d => {
      const data = (d.data() || {}) as Record<string, unknown>;
      return {
        studentId: typeof data.studentId === 'string' ? data.studentId : '',
        obtainedMarks: Number(data.obtainedMarks),
        isDemo: data.isDemo === true
      };
    });
  }
}

export function createAdminExamStoreForDb(db: Firestore): ExamStoreAdapter {
  return new AdminSdkExamStore(db);
}

export function createAdminExamStore(): ExamStoreAdapter | null {
  const { app, db } = tryInitAdminSdk();
  if (app && db && isAdminSdkConfigured()) {
    return createAdminExamStoreForDb(db);
  }
  return null;
}

export async function createVerifiedAdminExamStore(): Promise<ExamStoreAdapter | null> {
  const ready = await verifyAdminSdkReadiness();
  const { app, db } = tryInitAdminSdk();
  if (ready && app && db) {
    return createAdminExamStoreForDb(db);
  }
  return null;
}

function stripUndefinedValue(val: unknown): unknown {
  if (Array.isArray(val)) {
    return val.filter(item => item !== undefined).map(item => stripUndefinedValue(item));
  }
  if (val && typeof val === 'object' && val.constructor === Object) {
    return stripUndefined(val as Record<string, unknown>);
  }
  return val;
}

function stripUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = stripUndefinedValue(v);
    }
  }
  return out;
}

function normalizeUserDoc(uid: string, raw: Record<string, unknown>): UserAccount {
  const roleVal = raw.role === 'admin' || raw.role === 'teacher' || raw.role === 'student' ? raw.role : 'student';
  return {
    uid,
    id: uid,
    name: String(raw.displayName || raw.name || 'User'),
    displayName: String(raw.displayName || raw.name || 'User'),
    email: String(raw.email || ''),
    photoURL: typeof raw.photoURL === 'string' ? raw.photoURL : '',
    role: roleVal,
    requestedRole:
      raw.requestedRole === 'teacher' || raw.requestedRole === 'student' ? raw.requestedRole : undefined,
    accountStatus: raw.accountStatus === 'Suspended' ? 'Suspended' : 'Active',
    teacherApprovalStatus:
      raw.teacherApprovalStatus === 'Pending' ||
      raw.teacherApprovalStatus === 'Approved' ||
      raw.teacherApprovalStatus === 'Rejected' ||
      raw.teacherApprovalStatus === 'Suspended' ||
      raw.teacherApprovalStatus === 'None'
        ? raw.teacherApprovalStatus
        : roleVal === 'teacher'
        ? 'Pending'
        : 'None',
    qualification: typeof raw.qualification === 'string' ? raw.qualification : undefined,
    specialization: typeof raw.specialization === 'string' ? raw.specialization : undefined,
    appliedAt: typeof raw.appliedAt === 'string' ? raw.appliedAt : undefined,
    approvedBy: typeof raw.approvedBy === 'string' ? raw.approvedBy : undefined,
    approvedAt: typeof raw.approvedAt === 'string' ? raw.approvedAt : undefined,
    rejectedBy: typeof raw.rejectedBy === 'string' ? raw.rejectedBy : undefined,
    rejectedAt: typeof raw.rejectedAt === 'string' ? raw.rejectedAt : undefined,
    rejectionReason: typeof raw.rejectionReason === 'string' ? raw.rejectionReason : undefined,
    lastLoginAt: typeof raw.lastLoginAt === 'string' ? raw.lastLoginAt : undefined,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString()
  };
}
