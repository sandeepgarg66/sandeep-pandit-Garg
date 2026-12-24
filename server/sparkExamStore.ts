import type { Firestore as AdminFirestore } from 'firebase-admin/firestore';
import type { IdentityPoolClientOptions } from 'google-auth-library';
import {
  createAdminExamStoreForDb,
  loadFirebaseConfig,
  type FirebaseAppletConfig
} from './firebaseAdmin.ts';
import type { ExamStoreAdapter } from './examEngineService.ts';

export const SPARK_PROJECT_ID = 'sanskar-x-narutoquiz';
export const SPARK_DATABASE_ID = '(default)';
export const SPARK_BRANCH_REF = 'codex/spark-exam-preview';
export const SPARK_PRODUCTION_BRANCH_REF = 'main';
export const SPARK_PRODUCTION_PROJECT_NUMBER = '302543917359';
export const SPARK_VERCEL_PROJECT_ID = 'prj_AH8u34GyKCYNPuaZk06cGWzosGx7';
export const SPARK_WIF_POOL_ID = 'quiz-vercel';
export const SPARK_PRODUCTION_WIF_POOL_ID = 'quiz-prod';
export const SPARK_WIF_PROVIDER_ID = 'vercel';
export const SPARK_SERVICE_ACCOUNT_EMAIL =
  'quiz-exams@sanskar-x-narutoquiz.iam.gserviceaccount.com';
export const SPARK_TOKEN_URL = 'https://sts.googleapis.com/v1/token';
export const SPARK_IMPERSONATION_URL =
  `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${SPARK_SERVICE_ACCOUNT_EMAIL}:generateAccessToken`;
export const SPARK_SUBJECT_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:jwt';
export const SPARK_FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';
export const SPARK_UNIVERSE_DOMAIN = 'googleapis.com';

export const SPARK_READINESS_PROBE_TIMEOUT_MS = 3_500;
export const SPARK_READINESS_SUCCESS_TTL_MS = 60_000;
export const SPARK_READINESS_FAILURE_TTL_MS = 15_000;

const NUMERIC_PROJECT_NUMBER_PATTERN = /^[1-9][0-9]{5,19}$/;

const EMULATOR_ENV_VARS = Object.freeze([
  'FIRESTORE_EMULATOR_HOST',
  'FIREBASE_AUTH_EMULATOR_HOST',
  'FIREBASE_EMULATOR_HUB',
  'FIREBASE_STORAGE_EMULATOR_HOST',
  'FIREBASE_DATABASE_EMULATOR_HOST',
  'PUBSUB_EMULATOR_HOST'
]);

const CREDENTIAL_OVERRIDE_ENV_VARS = Object.freeze([
  'GOOGLE_APPLICATION_CREDENTIALS',
  'FIREBASE_SERVICE_ACCOUNT_JSON',
  'FIREBASE_PRIVATE_KEY',
  'FIREBASE_CLIENT_EMAIL',
  'GOOGLE_EXTERNAL_ACCOUNT_ALLOW_EXECUTABLES',
  'GOOGLE_IMPERSONATE_SERVICE_ACCOUNT',
  'FIREBASE_CONFIG'
]);

const ENDPOINT_OVERRIDE_ENV_VARS = Object.freeze([
  'FIRESTORE_API_ENDPOINT',
  'GOOGLE_API_ENDPOINT',
  'CLOUDSDK_API_ENDPOINT_OVERRIDES_FIRESTORE',
  'CLOUDSDK_AUTH_TOKEN_FILE_PATH',
  'STS_ENDPOINT',
  'GOOGLE_STS_URL',
  'IAM_CREDENTIALS_ENDPOINT'
]);

const PROJECT_OVERRIDE_ENV_VARS = Object.freeze([
  'GCLOUD_PROJECT',
  'GOOGLE_CLOUD_PROJECT',
  'FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_PROJECT_ID'
]);

const DATABASE_OVERRIDE_ENV_VARS = Object.freeze([
  'FIRESTORE_DATABASE_ID',
  'FIREBASE_DATABASE_ID',
  'VITE_FIRESTORE_DATABASE_ID',
  'VITE_FIREBASE_DATABASE_ID'
]);

export type SparkPreviewModeResult =
  | { mode: 'disabled' }
  | { mode: 'blocked'; reason: string }
  | {
      mode: 'active';
      environment: 'preview' | 'production';
      poolId: typeof SPARK_WIF_POOL_ID | typeof SPARK_PRODUCTION_WIF_POOL_ID;
      projectId: typeof SPARK_PROJECT_ID;
      databaseId: typeof SPARK_DATABASE_ID;
      projectNumber: string;
      audience: string;
    };

export interface SparkExternalAuthClientLike {
  universeDomain?: string;
}

export interface SparkFirestoreLike {
  collection(path: string): {
    doc(id: string): {
      get(): Promise<unknown>;
    };
  };
}

export interface SparkExamStoreDependencies {
  env?: Record<string, string | undefined>;
  loadConfig?: () => FirebaseAppletConfig;
  getVercelOidcToken?: () => Promise<string>;
  createIdentityPoolClient?: (
    options: IdentityPoolClientOptions
  ) => SparkExternalAuthClientLike | Promise<SparkExternalAuthClientLike>;
  createFirestoreClient?: (settings: {
    projectId: string;
    databaseId: string;
    authClient: SparkExternalAuthClientLike;
  }) => SparkFirestoreLike | Promise<SparkFirestoreLike>;
  createExamStoreForDb?: (db: SparkFirestoreLike) => ExamStoreAdapter;
  now?: () => number;
  probeTimeoutMs?: number;
  successTtlMs?: number;
  failureTtlMs?: number;
  onProbeFailure?: () => void;
}

export interface SparkExamStoreController {
  resolveMode: () => SparkPreviewModeResult;
  verifyReadiness: () => Promise<boolean>;
  createVerifiedExamStore: () => Promise<ExamStoreAdapter | null>;
  resetCacheForTesting: () => void;
}

function hasNonEmptyEnvValue(
  env: Record<string, string | undefined>,
  key: string
): boolean {
  const value = env[key];
  return typeof value === 'string' && value.trim().length > 0;
}

function hasAnyEnvValue(
  env: Record<string, string | undefined>,
  keys: readonly string[]
): boolean {
  return keys.some(key => hasNonEmptyEnvValue(env, key));
}

function hasRawNonEmptyEnvValue(
  env: Record<string, string | undefined>,
  key: string
): boolean {
  const value = env[key];
  return typeof value === 'string' && value.length > 0;
}

export function buildSparkWifAudience(
  projectNumber: string,
  poolId: typeof SPARK_WIF_POOL_ID | typeof SPARK_PRODUCTION_WIF_POOL_ID = SPARK_WIF_POOL_ID
): string {
  return `//iam.googleapis.com/projects/${projectNumber}/locations/global/workloadIdentityPools/${poolId}/providers/${SPARK_WIF_PROVIDER_ID}`;
}

export function resolveSparkPreviewMode(options?: {
  env?: Record<string, string | undefined>;
  loadConfig?: () => FirebaseAppletConfig;
}): SparkPreviewModeResult {
  const env = options?.env ?? process.env;
  const loadConfigFn = options?.loadConfig ?? loadFirebaseConfig;

  const previewOptInSeen = hasRawNonEmptyEnvValue(env, 'QUIZ_SPARK_PREVIEW');
  const productionOptInSeen = hasRawNonEmptyEnvValue(env, 'QUIZ_SPARK_PRODUCTION');

  let config: FirebaseAppletConfig;
  try {
    config = loadConfigFn();
  } catch {
    if (previewOptInSeen || productionOptInSeen) {
      return { mode: 'blocked', reason: 'config_unavailable' };
    }
    return { mode: 'disabled' };
  }

  const sparkProjectSeen = config.projectId === SPARK_PROJECT_ID;
  if (!previewOptInSeen && !productionOptInSeen && !sparkProjectSeen) {
    return { mode: 'disabled' };
  }

  if (previewOptInSeen && productionOptInSeen) {
    return { mode: 'blocked', reason: 'conflicting_spark_flags' };
  }

  if (env.VERCEL !== '1') {
    return { mode: 'blocked', reason: 'vercel_gate_incomplete' };
  }
  if (env.VERCEL_PROJECT_ID !== SPARK_VERCEL_PROJECT_ID) {
    return { mode: 'blocked', reason: 'vercel_project_mismatch' };
  }
  if (config.projectId !== SPARK_PROJECT_ID) {
    return { mode: 'blocked', reason: 'project_mismatch' };
  }
  if (config.firestoreDatabaseId !== SPARK_DATABASE_ID) {
    return { mode: 'blocked', reason: 'database_mismatch' };
  }

  if (hasAnyEnvValue(env, EMULATOR_ENV_VARS)) {
    return { mode: 'blocked', reason: 'emulator_env_rejected' };
  }
  if (hasAnyEnvValue(env, CREDENTIAL_OVERRIDE_ENV_VARS)) {
    return { mode: 'blocked', reason: 'credential_override_rejected' };
  }
  if (hasAnyEnvValue(env, ENDPOINT_OVERRIDE_ENV_VARS)) {
    return { mode: 'blocked', reason: 'endpoint_override_rejected' };
  }
  if (
    hasNonEmptyEnvValue(env, 'GOOGLE_CLOUD_UNIVERSE_DOMAIN') &&
    env.GOOGLE_CLOUD_UNIVERSE_DOMAIN !== SPARK_UNIVERSE_DOMAIN
  ) {
    return { mode: 'blocked', reason: 'universe_domain_rejected' };
  }

  for (const key of PROJECT_OVERRIDE_ENV_VARS) {
    if (hasNonEmptyEnvValue(env, key) && env[key] !== SPARK_PROJECT_ID) {
      return { mode: 'blocked', reason: 'project_override_mismatch' };
    }
  }

  for (const key of DATABASE_OVERRIDE_ENV_VARS) {
    if (hasNonEmptyEnvValue(env, key) && env[key] !== SPARK_DATABASE_ID) {
      return { mode: 'blocked', reason: 'database_override_mismatch' };
    }
  }

  if (productionOptInSeen) {
    if (env.QUIZ_SPARK_PRODUCTION !== '1') {
      return { mode: 'blocked', reason: 'production_opt_in_incomplete' };
    }
    if (env.VERCEL_ENV !== 'production') {
      return { mode: 'blocked', reason: 'vercel_env_not_production' };
    }
    if (env.VERCEL_GIT_COMMIT_REF !== SPARK_PRODUCTION_BRANCH_REF) {
      return { mode: 'blocked', reason: 'branch_mismatch' };
    }
    if (env.SPARK_GCP_PROJECT_NUMBER !== SPARK_PRODUCTION_PROJECT_NUMBER) {
      return { mode: 'blocked', reason: 'production_project_number_mismatch' };
    }
    return {
      mode: 'active',
      environment: 'production',
      poolId: SPARK_PRODUCTION_WIF_POOL_ID,
      projectId: SPARK_PROJECT_ID,
      databaseId: SPARK_DATABASE_ID,
      projectNumber: SPARK_PRODUCTION_PROJECT_NUMBER,
      audience: buildSparkWifAudience(SPARK_PRODUCTION_PROJECT_NUMBER, SPARK_PRODUCTION_WIF_POOL_ID)
    };
  }

  if (env.QUIZ_SPARK_PREVIEW !== '1') {
    return { mode: 'blocked', reason: 'opt_in_incomplete' };
  }
  if (env.VERCEL_ENV !== 'preview') {
    return { mode: 'blocked', reason: 'vercel_env_not_preview' };
  }
  if (env.VERCEL_GIT_COMMIT_REF !== SPARK_BRANCH_REF) {
    return { mode: 'blocked', reason: 'branch_mismatch' };
  }

  const projectNumber =
    typeof env.SPARK_GCP_PROJECT_NUMBER === 'string'
      ? env.SPARK_GCP_PROJECT_NUMBER
      : '';
  if (!NUMERIC_PROJECT_NUMBER_PATTERN.test(projectNumber)) {
    return { mode: 'blocked', reason: 'invalid_project_number' };
  }

  return {
    mode: 'active',
    environment: 'preview',
    poolId: SPARK_WIF_POOL_ID,
    projectId: SPARK_PROJECT_ID,
    databaseId: SPARK_DATABASE_ID,
    projectNumber,
    audience: buildSparkWifAudience(projectNumber, SPARK_WIF_POOL_ID)
  };
}

async function defaultGetVercelOidcToken(): Promise<string> {
  const { getVercelOidcToken } = await import('@vercel/oidc');
  return getVercelOidcToken();
}

async function defaultCreateIdentityPoolClient(
  options: IdentityPoolClientOptions
): Promise<SparkExternalAuthClientLike> {
  const { IdentityPoolClient } = await import('google-auth-library');
  return new IdentityPoolClient(options);
}

async function defaultCreateFirestoreClient(settings: {
  projectId: string;
  databaseId: string;
  authClient: SparkExternalAuthClientLike;
}): Promise<SparkFirestoreLike> {
  const { Firestore } = await import('@google-cloud/firestore');
  return new Firestore({
    projectId: settings.projectId,
    databaseId: settings.databaseId,
    authClient: settings.authClient
  });
}

function defaultCreateExamStoreForDb(db: SparkFirestoreLike): ExamStoreAdapter {
  return createAdminExamStoreForDb(db as unknown as AdminFirestore);
}

async function runBoundedReadinessProbe(
  db: SparkFirestoreLike,
  timeoutMs: number
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const readPromise = Promise.resolve().then(() =>
    db.collection('platformSettings').doc('global').get()
  );

  try {
    await Promise.race([
      readPromise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error('Readiness probe timed out.'));
        }, timeoutMs);
      })
    ]);
    return true;
  } catch {
    // Prevent unhandled rejection if the underlying read rejects after timeout.
    readPromise.catch(() => {});
    return false;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export function createSparkExamStoreController(
  deps: SparkExamStoreDependencies = {}
): SparkExamStoreController {
  const getOidcTokenFn = deps.getVercelOidcToken ?? defaultGetVercelOidcToken;
  const createAuthClientFn =
    deps.createIdentityPoolClient ?? defaultCreateIdentityPoolClient;
  const createFirestoreFn =
    deps.createFirestoreClient ?? defaultCreateFirestoreClient;
  const createExamStoreForDbFn =
    deps.createExamStoreForDb ?? defaultCreateExamStoreForDb;
  const nowFn = deps.now ?? (() => Date.now());
  const probeTimeoutMs = deps.probeTimeoutMs ?? SPARK_READINESS_PROBE_TIMEOUT_MS;
  const successTtlMs = deps.successTtlMs ?? SPARK_READINESS_SUCCESS_TTL_MS;
  const failureTtlMs = deps.failureTtlMs ?? SPARK_READINESS_FAILURE_TTL_MS;
  const onProbeFailureFn =
    deps.onProbeFailure ??
    (() => {
      console.warn('[sparkExamStore] Readiness probe safely failed closed.');
    });

  let cachedIdentityKey: string | null = null;
  let cachedDb: SparkFirestoreLike | null = null;
  let cachedStore: ExamStoreAdapter | null = null;
  let probeState: {
    ready: boolean;
    checkedAtMs: number;
    identityKey: string;
  } | null = null;
  let inFlightProbe: {
    promise: Promise<boolean>;
    identityKey: string;
  } | null = null;

  function resolveMode(): SparkPreviewModeResult {
    return resolveSparkPreviewMode({
      env: deps.env,
      loadConfig: deps.loadConfig
    });
  }

  function resetCacheForTesting(): void {
    cachedIdentityKey = null;
    cachedDb = null;
    cachedStore = null;
    probeState = null;
    inFlightProbe = null;
  }

  async function ensureFirestoreClient(
    mode: Extract<SparkPreviewModeResult, { mode: 'active' }>,
    identityKey: string
  ): Promise<SparkFirestoreLike> {
    if (cachedDb && cachedIdentityKey === identityKey) {
      return cachedDb;
    }

    const authClient = await createAuthClientFn({
      type: 'external_account',
      audience: mode.audience,
      subject_token_type: SPARK_SUBJECT_TOKEN_TYPE,
      token_url: SPARK_TOKEN_URL,
      service_account_impersonation_url: SPARK_IMPERSONATION_URL,
      scopes: [SPARK_FIRESTORE_SCOPE],
      universe_domain: SPARK_UNIVERSE_DOMAIN,
      subject_token_supplier: {
        getSubjectToken: async () => {
          const token = await getOidcTokenFn();
          if (typeof token !== 'string' || token.trim().length === 0) {
            throw new Error('OIDC subject token unavailable.');
          }
          return token;
        }
      }
    });

    const db = await createFirestoreFn({
      projectId: mode.projectId,
      databaseId: mode.databaseId,
      authClient
    });

    cachedIdentityKey = identityKey;
    cachedDb = db;
    cachedStore = null;
    return db;
  }

  async function verifyReadiness(): Promise<boolean> {
    const mode = resolveMode();
    if (mode.mode !== 'active') {
      return false;
    }

    const identityKey = `${mode.environment}|${mode.poolId}|${mode.projectId}|${mode.databaseId}|${mode.projectNumber}`;
    if (probeState && probeState.identityKey === identityKey) {
      const ttl = probeState.ready ? successTtlMs : failureTtlMs;
      if (nowFn() - probeState.checkedAtMs < ttl) {
        return probeState.ready;
      }
    }

    if (inFlightProbe && inFlightProbe.identityKey === identityKey) {
      return inFlightProbe.promise;
    }

    const probePromise = (async (): Promise<boolean> => {
      try {
        const db = await ensureFirestoreClient(mode, identityKey);
        const ok = await runBoundedReadinessProbe(db, probeTimeoutMs);
        if (!ok) {
          cachedStore = null;
          probeState = { ready: false, checkedAtMs: nowFn(), identityKey };
          onProbeFailureFn();
          return false;
        }
        cachedStore = createExamStoreForDbFn(db);
        probeState = { ready: true, checkedAtMs: nowFn(), identityKey };
        return true;
      } catch {
        cachedStore = null;
        probeState = { ready: false, checkedAtMs: nowFn(), identityKey };
        onProbeFailureFn();
        return false;
      }
    })();

    inFlightProbe = { promise: probePromise, identityKey };
    try {
      return await probePromise;
    } finally {
      if (inFlightProbe && inFlightProbe.promise === probePromise) {
        inFlightProbe = null;
      }
    }
  }

  async function createVerifiedExamStore(): Promise<ExamStoreAdapter | null> {
    const mode = resolveMode();
    if (mode.mode !== 'active') {
      return null;
    }

    const identityKey = `${mode.environment}|${mode.poolId}|${mode.projectId}|${mode.databaseId}|${mode.projectNumber}`;
    const ready = await verifyReadiness();
    if (!ready || cachedIdentityKey !== identityKey || !cachedStore) {
      return null;
    }
    return cachedStore;
  }

  return {
    resolveMode,
    verifyReadiness,
    createVerifiedExamStore,
    resetCacheForTesting
  };
}

const defaultSparkExamStoreController = createSparkExamStoreController();

export function verifySparkExamStoreReadiness(): Promise<boolean> {
  return defaultSparkExamStoreController.verifyReadiness();
}

export function createVerifiedSparkExamStore(): Promise<ExamStoreAdapter | null> {
  return defaultSparkExamStoreController.createVerifiedExamStore();
}
