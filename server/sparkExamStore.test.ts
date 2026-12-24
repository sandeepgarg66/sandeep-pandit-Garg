import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { IdentityPoolClientOptions } from 'google-auth-library';
import {
  SPARK_BRANCH_REF,
  SPARK_DATABASE_ID,
  SPARK_FIRESTORE_SCOPE,
  SPARK_IMPERSONATION_URL,
  SPARK_PRODUCTION_BRANCH_REF,
  SPARK_PRODUCTION_PROJECT_NUMBER,
  SPARK_PRODUCTION_WIF_POOL_ID,
  SPARK_PROJECT_ID,
  SPARK_SERVICE_ACCOUNT_EMAIL,
  SPARK_SUBJECT_TOKEN_TYPE,
  SPARK_TOKEN_URL,
  SPARK_UNIVERSE_DOMAIN,
  SPARK_VERCEL_PROJECT_ID,
  SPARK_WIF_POOL_ID,
  SPARK_WIF_PROVIDER_ID,
  createSparkExamStoreController,
  resolveSparkPreviewMode,
  type SparkFirestoreLike
} from './sparkExamStore.ts';
import type { ExamStoreAdapter } from './examEngineService.ts';
import { createApiApp } from './apiApp.ts';
import type { RoleStoreAdapter } from './firebaseAdmin.ts';

const VALID_PROJECT_NUMBER = '123456789012';
const SENTINEL_OIDC_TOKEN = 'synthetic-oidc-token-never-log-987654';

function makeSparkConfig(overrides: Partial<{ projectId: string; firestoreDatabaseId: string }> = {}) {
  return {
    projectId: SPARK_PROJECT_ID,
    firestoreDatabaseId: SPARK_DATABASE_ID,
    ...overrides
  };
}

function makeSparkEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    QUIZ_SPARK_PREVIEW: '1',
    VERCEL: '1',
    VERCEL_ENV: 'preview',
    VERCEL_GIT_COMMIT_REF: SPARK_BRANCH_REF,
    VERCEL_PROJECT_ID: SPARK_VERCEL_PROJECT_ID,
    SPARK_GCP_PROJECT_NUMBER: VALID_PROJECT_NUMBER,
    ...overrides
  };
}

function makeFakeExamStore(tag = 'spark-store'): ExamStoreAdapter & { tag: string } {
  return {
    mode: 'admin_sdk',
    tag,
    runTransaction: async fn => {
      throw new Error(`Unexpected transaction call in unit test (${tag}): ${typeof fn}`);
    }
  };
}

function makeFakeRoleStore(): RoleStoreAdapter {
  return {
    mode: 'verified_token_rest',
    customClaimsSupported: false,
    getUser: async () => null,
    listAllUsers: async () => [],
    getTeacherProfile: async () => null,
    setCustomClaims: async () => false,
    commitChanges: async () => {},
    deleteAccountData: async () => false,
    listAuthMetadata: async () => ({})
  };
}

async function withServer(
  handler: http.RequestListener,
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await run(baseUrl);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

test('resolveSparkPreviewMode stays disabled for normal non-Spark builds', () => {
  const result = resolveSparkPreviewMode({
    env: { VERCEL: '1', VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'main' },
    loadConfig: () => ({
      projectId: 'strange-world-2lkcn',
      firestoreDatabaseId: 'ai-studio-sandeeppanditgar-abad322c-f12b-43dc-8a17-314a7962941a'
    })
  });
  assert.deepEqual(result, { mode: 'disabled' });

  // Non-Spark config error without opt-in remains disabled so default error flow is unchanged
  const disabledOnErr = resolveSparkPreviewMode({
    env: {},
    loadConfig: () => {
      throw new Error('missing config');
    }
  });
  assert.deepEqual(disabledOnErr, { mode: 'disabled' });
});

test('resolveSparkPreviewMode activates only when all Spark preview gates match exactly', () => {
  const result = resolveSparkPreviewMode({
    env: makeSparkEnv(),
    loadConfig: () => makeSparkConfig()
  });

  assert.equal(result.mode, 'active');
  if (result.mode === 'active') {
    assert.equal(result.projectId, SPARK_PROJECT_ID);
    assert.equal(result.databaseId, SPARK_DATABASE_ID);
    assert.equal(result.projectNumber, VALID_PROJECT_NUMBER);
    assert.equal(
      result.audience,
      `//iam.googleapis.com/projects/${VALID_PROJECT_NUMBER}/locations/global/workloadIdentityPools/${SPARK_WIF_POOL_ID}/providers/${SPARK_WIF_PROVIDER_ID}`
    );
  }
});

test('resolveSparkPreviewMode fails closed on incomplete gates, mismatches, emulators, credentials, and endpoint overrides', () => {
  const blockedCases: Array<{
    name: string;
    env: Record<string, string | undefined>;
    config?: () => { projectId: string; firestoreDatabaseId: string };
  }> = [
    { name: 'opt-in missing with Spark project', env: makeSparkEnv({ QUIZ_SPARK_PREVIEW: undefined }) },
    { name: 'opt-in falsey string', env: makeSparkEnv({ QUIZ_SPARK_PREVIEW: '0' }) },
    { name: 'opt-in on non-Spark project', env: makeSparkEnv(), config: () => makeSparkConfig({ projectId: 'strange-world-2lkcn' }) },
    { name: 'lookalike project -c7c13', env: makeSparkEnv(), config: () => makeSparkConfig({ projectId: 'sanskar-x-narutoquiz-c7c13' }) },
    { name: 'named database rejected', env: makeSparkEnv(), config: () => makeSparkConfig({ firestoreDatabaseId: 'named-db' }) },
    { name: 'config load error with opt-in', env: makeSparkEnv(), config: () => { throw new Error('missing'); } },
    { name: 'missing VERCEL=1', env: makeSparkEnv({ VERCEL: undefined }) },
    { name: 'production VERCEL_ENV', env: makeSparkEnv({ VERCEL_ENV: 'production' }) },
    { name: 'development VERCEL_ENV', env: makeSparkEnv({ VERCEL_ENV: 'development' }) },
    { name: 'wrong branch ref', env: makeSparkEnv({ VERCEL_GIT_COMMIT_REF: 'main' }) },
    { name: 'missing VERCEL_PROJECT_ID', env: makeSparkEnv({ VERCEL_PROJECT_ID: undefined }) },
    { name: 'mismatched VERCEL_PROJECT_ID', env: makeSparkEnv({ VERCEL_PROJECT_ID: 'prj_wrong_project' }) },
    { name: 'missing SPARK_GCP_PROJECT_NUMBER', env: makeSparkEnv({ SPARK_GCP_PROJECT_NUMBER: undefined }) },
    { name: 'non-numeric SPARK_GCP_PROJECT_NUMBER', env: makeSparkEnv({ SPARK_GCP_PROJECT_NUMBER: 'sanskar-x-narutoquiz' }) },
    { name: 'leading zero SPARK_GCP_PROJECT_NUMBER', env: makeSparkEnv({ SPARK_GCP_PROJECT_NUMBER: '0123456789' }) },
    { name: 'short SPARK_GCP_PROJECT_NUMBER', env: makeSparkEnv({ SPARK_GCP_PROJECT_NUMBER: '12345' }) },
    { name: 'FIRESTORE_EMULATOR_HOST', env: makeSparkEnv({ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }) },
    { name: 'FIREBASE_AUTH_EMULATOR_HOST', env: makeSparkEnv({ FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' }) },
    { name: 'FIREBASE_EMULATOR_HUB', env: makeSparkEnv({ FIREBASE_EMULATOR_HUB: '127.0.0.1:4400' }) },
    { name: 'GOOGLE_APPLICATION_CREDENTIALS', env: makeSparkEnv({ GOOGLE_APPLICATION_CREDENTIALS: '/tmp/key.json' }) },
    { name: 'FIREBASE_SERVICE_ACCOUNT_JSON', env: makeSparkEnv({ FIREBASE_SERVICE_ACCOUNT_JSON: '{}' }) },
    { name: 'FIREBASE_PRIVATE_KEY', env: makeSparkEnv({ FIREBASE_PRIVATE_KEY: 'key' }) },
    { name: 'GOOGLE_IMPERSONATE_SERVICE_ACCOUNT', env: makeSparkEnv({ GOOGLE_IMPERSONATE_SERVICE_ACCOUNT: 'other@example.com' }) },
    { name: 'FIREBASE_CONFIG', env: makeSparkEnv({ FIREBASE_CONFIG: '{}' }) },
    { name: 'FIRESTORE_API_ENDPOINT', env: makeSparkEnv({ FIRESTORE_API_ENDPOINT: 'https://evil.example' }) },
    { name: 'GOOGLE_API_ENDPOINT', env: makeSparkEnv({ GOOGLE_API_ENDPOINT: 'https://evil.example' }) },
    { name: 'STS_ENDPOINT', env: makeSparkEnv({ STS_ENDPOINT: 'https://evil.example' }) },
    { name: 'IAM_CREDENTIALS_ENDPOINT', env: makeSparkEnv({ IAM_CREDENTIALS_ENDPOINT: 'https://evil.example' }) },
    { name: 'GOOGLE_CLOUD_UNIVERSE_DOMAIN override', env: makeSparkEnv({ GOOGLE_CLOUD_UNIVERSE_DOMAIN: 'example.com' }) },
    { name: 'GCLOUD_PROJECT mismatch', env: makeSparkEnv({ GCLOUD_PROJECT: 'strange-world-2lkcn' }) },
    { name: 'GOOGLE_CLOUD_PROJECT mismatch', env: makeSparkEnv({ GOOGLE_CLOUD_PROJECT: 'sanskar-x-narutoquiz-c7c13' }) },
    { name: 'FIRESTORE_DATABASE_ID override', env: makeSparkEnv({ FIRESTORE_DATABASE_ID: 'named-db' }) }
  ];

  for (const tc of blockedCases) {
    const result = resolveSparkPreviewMode({
      env: tc.env,
      loadConfig: tc.config ?? (() => makeSparkConfig())
    });
    assert.equal(result.mode, 'blocked', `Expected blocked for case: ${tc.name}`);
  }
});

test('successful probe configures IdentityPoolClient + Firestore with fixed endpoints, least-privilege scope, and per-refresh OIDC supplier', async () => {
  let capturedAuthOptions: IdentityPoolClientOptions | null = null;
  let capturedFirestoreSettings: {
    projectId: string;
    databaseId: string;
    authClient: unknown;
  } | null = null;
  let oidcCalls = 0;
  let probeReads = 0;
  const fakeAuthClient = { universeDomain: SPARK_UNIVERSE_DOMAIN };
  const fakeDb: SparkFirestoreLike = {
    collection: (colPath: string) => {
      assert.equal(colPath, 'platformSettings');
      return {
        doc: (docId: string) => {
          assert.equal(docId, 'global');
          return {
            get: async () => {
              probeReads += 1;
              // Simulate invoking the supplier on each token refresh (e.g. twice)
              assert.ok(capturedAuthOptions?.subject_token_supplier);
              const t1 = await capturedAuthOptions.subject_token_supplier.getSubjectToken({
                audience: capturedAuthOptions.audience,
                subjectTokenType: capturedAuthOptions.subject_token_type,
                transporter: {} as never
              });
              const t2 = await capturedAuthOptions.subject_token_supplier.getSubjectToken({
                audience: capturedAuthOptions.audience,
                subjectTokenType: capturedAuthOptions.subject_token_type,
                transporter: {} as never
              });
              assert.equal(t1, `${SENTINEL_OIDC_TOKEN}-1`);
              assert.equal(t2, `${SENTINEL_OIDC_TOKEN}-2`);
              return { exists: false };
            }
          };
        }
      };
    }
  };
  const fakeStore = makeFakeExamStore('spark-verified');

  const controller = createSparkExamStoreController({
    env: makeSparkEnv(),
    loadConfig: () => makeSparkConfig(),
    getVercelOidcToken: async () => {
      oidcCalls += 1;
      return `${SENTINEL_OIDC_TOKEN}-${oidcCalls}`;
    },
    createIdentityPoolClient: options => {
      capturedAuthOptions = options;
      return fakeAuthClient;
    },
    createFirestoreClient: settings => {
      capturedFirestoreSettings = settings;
      return fakeDb;
    },
    createExamStoreForDb: db => {
      assert.equal(db, fakeDb);
      return fakeStore;
    }
  });

  const ready = await controller.verifyReadiness();
  assert.equal(ready, true);
  assert.equal(probeReads, 1);
  assert.equal(oidcCalls, 2);

  assert.ok(capturedAuthOptions);
  const opts = capturedAuthOptions as IdentityPoolClientOptions;
  assert.equal(opts.type, 'external_account');
  assert.equal(opts.audience, `//iam.googleapis.com/projects/${VALID_PROJECT_NUMBER}/locations/global/workloadIdentityPools/quiz-vercel/providers/vercel`);
  assert.equal(opts.subject_token_type, SPARK_SUBJECT_TOKEN_TYPE);
  assert.equal(opts.token_url, SPARK_TOKEN_URL);
  assert.equal(opts.service_account_impersonation_url, SPARK_IMPERSONATION_URL);
  assert.ok(SPARK_IMPERSONATION_URL.includes(SPARK_SERVICE_ACCOUNT_EMAIL));
  assert.deepEqual(opts.scopes, [SPARK_FIRESTORE_SCOPE]);
  assert.equal(opts.universe_domain, SPARK_UNIVERSE_DOMAIN);

  assert.ok(capturedFirestoreSettings);
  assert.deepEqual(capturedFirestoreSettings, {
    projectId: SPARK_PROJECT_ID,
    databaseId: SPARK_DATABASE_ID,
    authClient: fakeAuthClient
  });

  const store = await controller.createVerifiedExamStore();
  assert.equal(store, fakeStore);
  // Cached within TTL: no second readiness probe executed
  assert.equal(probeReads, 1);
});

test('deduplicates concurrent readiness probes and caches failure without leaking secrets', async () => {
  let probeReads = 0;
  let failureNotifications = 0;
  let currentNow = 10_000;
  let shouldFail = true;

  const controller = createSparkExamStoreController({
    env: makeSparkEnv(),
    loadConfig: () => makeSparkConfig(),
    now: () => currentNow,
    probeTimeoutMs: 500,
    successTtlMs: 60_000,
    failureTtlMs: 15_000,
    onProbeFailure: () => {
      failureNotifications += 1;
    },
    getVercelOidcToken: async () => SENTINEL_OIDC_TOKEN,
    createIdentityPoolClient: () => ({ universeDomain: SPARK_UNIVERSE_DOMAIN }),
    createFirestoreClient: () => ({
      collection: () => ({
        doc: () => ({
          get: async () => {
            probeReads += 1;
            await new Promise(resolve => setTimeout(resolve, 25));
            if (shouldFail) {
              throw new Error(`permission_denied token=${SENTINEL_OIDC_TOKEN}`);
            }
            return { exists: true };
          }
        })
      })
    }),
    createExamStoreForDb: () => makeFakeExamStore('recovered')
  });

  const [r1, r2, r3] = await Promise.all([
    controller.verifyReadiness(),
    controller.verifyReadiness(),
    controller.verifyReadiness()
  ]);
  assert.deepEqual([r1, r2, r3], [false, false, false]);
  assert.equal(probeReads, 1);
  assert.equal(failureNotifications, 1);
  assert.equal(await controller.createVerifiedExamStore(), null);

  // Still inside failure TTL -> no new probe
  currentNow += 5_000;
  assert.equal(await controller.verifyReadiness(), false);
  assert.equal(probeReads, 1);

  // After failure TTL expires -> probes again and succeeds
  shouldFail = false;
  currentNow += 15_000;
  assert.equal(await controller.verifyReadiness(), true);
  assert.equal(probeReads, 2);
  assert.ok(await controller.createVerifiedExamStore());
});

test('times out hung readiness probe cleanly and fails closed', async () => {
  let failureNotifications = 0;
  const controller = createSparkExamStoreController({
    env: makeSparkEnv(),
    loadConfig: () => makeSparkConfig(),
    probeTimeoutMs: 25,
    onProbeFailure: () => {
      failureNotifications += 1;
    },
    getVercelOidcToken: async () => SENTINEL_OIDC_TOKEN,
    createIdentityPoolClient: () => ({ universeDomain: SPARK_UNIVERSE_DOMAIN }),
    createFirestoreClient: () => ({
      collection: () => ({
        doc: () => ({
          get: () => new Promise(() => {})
        })
      })
    }),
    createExamStoreForDb: () => makeFakeExamStore('never')
  });

  const ready = await controller.verifyReadiness();
  assert.equal(ready, false);
  assert.equal(failureNotifications, 1);
  assert.equal(await controller.createVerifiedExamStore(), null);
});

test('HTTP /api/health and /api/exams/:testId/start share readiness gating and fail closed cleanly', async () => {
  let probeReads = 0;
  let probeShouldFail = true;

  const controller = createSparkExamStoreController({
    env: makeSparkEnv(),
    loadConfig: () => makeSparkConfig(),
    successTtlMs: 60_000,
    failureTtlMs: 15_000,
    onProbeFailure: () => {},
    getVercelOidcToken: async () => SENTINEL_OIDC_TOKEN,
    createIdentityPoolClient: () => ({ universeDomain: SPARK_UNIVERSE_DOMAIN }),
    createFirestoreClient: () => ({
      collection: () => ({
        doc: () => ({
          get: async () => {
            probeReads += 1;
            if (probeShouldFail) {
              throw new Error(`secret-backend-error:${SENTINEL_OIDC_TOKEN}`);
            }
            return { exists: true };
          }
        })
      })
    }),
    createExamStoreForDb: () => ({
      mode: 'admin_sdk',
      runTransaction: async fn =>
        fn({
          getUser: async () => null,
          getTest: async () => null,
          getTestAnswerKeys: async () => null,
          getAttemptById: async () => null,
          findExistingAttemptForStudent: async () => null,
          getExamSession: async () => null,
          getPlatformSettings: async () => null,
          getStudentProfileRaw: async () => null,
          getLeaderboardEntryRaw: async () => null,
          setExamSession: () => {},
          createAttempt: () => {},
          setStudentProfile: () => {},
          setLeaderboardEntry: () => {}
        })
    })
  });

  const app = createApiApp({
    verifyIdToken: async () => ({
      uid: 'student-1',
      email: 'student@example.com',
      emailVerified: true,
      name: 'Student One',
      claims: {}
    }),
    createRoleStore: async () => makeFakeRoleStore(),
    isAdminSdkConfigured: () => controller.verifyReadiness(),
    createExamStore: () => controller.createVerifiedExamStore()
  });

  await withServer(app, async baseUrl => {
    // Failed probe: /api/health reports adminSdkConfigured=false without leaking secrets
    const healthFail = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthFail.status, 200);
    const healthFailText = await healthFail.text();
    assert.equal(healthFailText.includes(SENTINEL_OIDC_TOKEN), false);
    const healthFailJson = JSON.parse(healthFailText);
    assert.equal(healthFailJson.ok, true);
    assert.equal(healthFailJson.adminSdkConfigured, false);

    // /api/exams/:testId/start fails closed with 503 when examStore is null
    const startFail = await fetch(`${baseUrl}/api/exams/test-1/start`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer verified-student-token',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({})
    });
    assert.equal(startFail.status, 503);
    const startFailText = await startFail.text();
    assert.equal(startFailText.includes(SENTINEL_OIDC_TOKEN), false);
    assert.equal(probeReads, 1);

    // Once probe recovers (cache reset to simulate TTL elapsed), health turns ready and exam route reaches store
    controller.resetCacheForTesting();
    probeShouldFail = false;

    const healthOk = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthOk.status, 200);
    const healthOkJson = await healthOk.json();
    assert.equal(healthOkJson.adminSdkConfigured, true);

    const startReachesStore = await fetch(`${baseUrl}/api/exams/missing-test/start`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer verified-student-token',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({})
    });
    // Missing test inside transactional store yields 404 (proves exam store was wired & invoked, not 503!)
    assert.equal(startReachesStore.status, 404);
    assert.equal(probeReads, 2);
  });
});

test('apiApp fails closed without falling back to default Admin SDK when Spark opt-in is incomplete', async () => {
  const prevOptIn = process.env.QUIZ_SPARK_PREVIEW;
  const prevVercel = process.env.VERCEL;
  process.env.QUIZ_SPARK_PREVIEW = '1';
  process.env.VERCEL = '0';

  try {
    const app = createApiApp({
      verifyIdToken: async () => ({
        uid: 'student-1',
        email: 'student@example.com',
        emailVerified: true,
        name: 'Student One',
        claims: {}
      }),
      createRoleStore: async () => makeFakeRoleStore()
    });

    await withServer(app, async baseUrl => {
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = await healthRes.json();
      assert.equal(healthJson.adminSdkConfigured, false);

      const startRes = await fetch(`${baseUrl}/api/exams/test-1/start`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer verified-student-token',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({})
      });
      assert.equal(startRes.status, 503);
    });
  } finally {
    if (prevOptIn === undefined) delete process.env.QUIZ_SPARK_PREVIEW;
    else process.env.QUIZ_SPARK_PREVIEW = prevOptIn;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});

function makeSparkProductionEnv(
  overrides: Record<string, string | undefined> = {}
): Record<string, string | undefined> {
  return {
    QUIZ_SPARK_PRODUCTION: '1',
    VERCEL: '1',
    VERCEL_ENV: 'production',
    VERCEL_GIT_COMMIT_REF: SPARK_PRODUCTION_BRANCH_REF,
    VERCEL_PROJECT_ID: SPARK_VERCEL_PROJECT_ID,
    SPARK_GCP_PROJECT_NUMBER: SPARK_PRODUCTION_PROJECT_NUMBER,
    ...overrides
  };
}

test('resolveSparkPreviewMode activates isolated Spark production mode with quiz-prod WIF pool and exact project number', () => {
  const result = resolveSparkPreviewMode({
    env: makeSparkProductionEnv(),
    loadConfig: () => makeSparkConfig()
  });

  assert.equal(result.mode, 'active');
  if (result.mode === 'active') {
    assert.equal(result.environment, 'production');
    assert.equal(result.poolId, SPARK_PRODUCTION_WIF_POOL_ID);
    assert.equal(result.projectId, SPARK_PROJECT_ID);
    assert.equal(result.databaseId, SPARK_DATABASE_ID);
    assert.equal(result.projectNumber, SPARK_PRODUCTION_PROJECT_NUMBER);
    assert.equal(
      result.audience,
      `//iam.googleapis.com/projects/${SPARK_PRODUCTION_PROJECT_NUMBER}/locations/global/workloadIdentityPools/quiz-prod/providers/vercel`
    );
  }
});

test('resolveSparkPreviewMode rejects mixed flags, mismatched production project number, wrong branch/env, and overrides', () => {
  const cases: Array<{ name: string; env: Record<string, string | undefined>; config?: () => { projectId: string; firestoreDatabaseId: string } }> = [
    { name: 'mixed preview=1 and production=1', env: makeSparkProductionEnv({ QUIZ_SPARK_PREVIEW: '1' }) },
    { name: 'mixed preview=0 and production=1', env: makeSparkProductionEnv({ QUIZ_SPARK_PREVIEW: '0' }) },
    { name: 'mixed preview whitespace and production=1', env: makeSparkProductionEnv({ QUIZ_SPARK_PREVIEW: ' ' }) },
    { name: 'mixed preview=1 and production=0', env: makeSparkEnv({ QUIZ_SPARK_PRODUCTION: '0' }) },
    { name: 'production flag=0', env: makeSparkProductionEnv({ QUIZ_SPARK_PRODUCTION: '0' }) },
    { name: 'production on preview env', env: makeSparkProductionEnv({ VERCEL_ENV: 'preview' }) },
    { name: 'production on preview branch', env: makeSparkProductionEnv({ VERCEL_GIT_COMMIT_REF: SPARK_BRANCH_REF }) },
    { name: 'preview on production env', env: makeSparkEnv({ VERCEL_ENV: 'production' }) },
    { name: 'preview on main branch', env: makeSparkEnv({ VERCEL_GIT_COMMIT_REF: SPARK_PRODUCTION_BRANCH_REF }) },
    { name: 'production wrong project number', env: makeSparkProductionEnv({ SPARK_GCP_PROJECT_NUMBER: VALID_PROJECT_NUMBER }) },
    { name: 'production wrong vercel project id', env: makeSparkProductionEnv({ VERCEL_PROJECT_ID: 'prj_wrong' }) },
    { name: 'production VERCEL=0', env: makeSparkProductionEnv({ VERCEL: '0' }) },
    { name: 'production on legacy project config', env: makeSparkProductionEnv(), config: () => makeSparkConfig({ projectId: 'strange-world-2lkcn' }) },
    { name: 'production on named database config', env: makeSparkProductionEnv(), config: () => makeSparkConfig({ firestoreDatabaseId: 'other-db' }) },
    { name: 'production emulator override', env: makeSparkProductionEnv({ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }) },
    { name: 'production service account override', env: makeSparkProductionEnv({ FIREBASE_SERVICE_ACCOUNT_JSON: '{}' }) },
    { name: 'production endpoint override', env: makeSparkProductionEnv({ FIRESTORE_API_ENDPOINT: 'https://evil.example' }) },
    { name: 'production universe domain override', env: makeSparkProductionEnv({ GOOGLE_CLOUD_UNIVERSE_DOMAIN: 'evil.example' }) },
    { name: 'production with missing config throws blocked', env: makeSparkProductionEnv(), config: () => { throw new Error('missing'); } },
    { name: 'Spark config with no flags fails closed', env: { VERCEL: '1', VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'main', VERCEL_PROJECT_ID: SPARK_VERCEL_PROJECT_ID, SPARK_GCP_PROJECT_NUMBER: SPARK_PRODUCTION_PROJECT_NUMBER } }
  ];

  for (const c of cases) {
    const res = resolveSparkPreviewMode({
      env: c.env,
      loadConfig: c.config ?? (() => makeSparkConfig())
    });
    assert.equal(res.mode, 'blocked', `expected blocked for ${c.name}, got ${JSON.stringify(res)}`);
  }
});

test('Spark production controller uses quiz-prod pool, vercel provider, quiz-exams SA, datastore scope only, and isolates cache from preview', async () => {
  let activeEnv = makeSparkProductionEnv();
  const authOptionsSeen: IdentityPoolClientOptions[] = [];
  let tokenReads = 0;

  const controller = createSparkExamStoreController({
    env: new Proxy({} as Record<string, string | undefined>, {
      get(_t, prop) {
        return typeof prop === 'string' ? activeEnv[prop] : undefined;
      },
      ownKeys() {
        return Object.keys(activeEnv);
      },
      getOwnPropertyDescriptor(_t, prop) {
        return typeof prop === 'string' && prop in activeEnv
          ? { enumerable: true, configurable: true, value: activeEnv[prop] }
          : undefined;
      }
    }),
    loadConfig: () => makeSparkConfig(),
    getVercelOidcToken: async () => {
      tokenReads += 1;
      return `${SENTINEL_OIDC_TOKEN}-${tokenReads}`;
    },
    createIdentityPoolClient: options => {
      authOptionsSeen.push(options);
      return { universeDomain: SPARK_UNIVERSE_DOMAIN };
    },
    createFirestoreClient: () => ({
      collection: () => ({
        doc: () => ({
          get: async () => ({ exists: true })
        })
      })
    }),
    createExamStoreForDb: () => makeFakeExamStore('prod-or-preview')
  });

  assert.equal(await controller.verifyReadiness(), true);
  assert.equal(authOptionsSeen.length, 1);
  const prodOpts = authOptionsSeen[0];
  assert.equal(prodOpts.type, 'external_account');
  assert.equal(
    prodOpts.audience,
    `//iam.googleapis.com/projects/${SPARK_PRODUCTION_PROJECT_NUMBER}/locations/global/workloadIdentityPools/quiz-prod/providers/vercel`
  );
  assert.equal(prodOpts.subject_token_type, SPARK_SUBJECT_TOKEN_TYPE);
  assert.equal(prodOpts.token_url, SPARK_TOKEN_URL);
  assert.equal(prodOpts.service_account_impersonation_url, SPARK_IMPERSONATION_URL);
  assert.match(prodOpts.service_account_impersonation_url ?? '', new RegExp(SPARK_SERVICE_ACCOUNT_EMAIL));
  assert.deepEqual(prodOpts.scopes, [SPARK_FIRESTORE_SCOPE]);
  assert.equal(prodOpts.universe_domain, SPARK_UNIVERSE_DOMAIN);

  const tok1 = await prodOpts.subject_token_supplier?.getSubjectToken({} as never);
  const tok2 = await prodOpts.subject_token_supplier?.getSubjectToken({} as never);
  assert.equal(tok1, `${SENTINEL_OIDC_TOKEN}-1`);
  assert.equal(tok2, `${SENTINEL_OIDC_TOKEN}-2`);

  // Switching env to preview MUST NOT reuse the cached production client
  activeEnv = makeSparkEnv({ SPARK_GCP_PROJECT_NUMBER: SPARK_PRODUCTION_PROJECT_NUMBER });
  assert.equal(await controller.verifyReadiness(), true);
  assert.equal(authOptionsSeen.length, 2);
  assert.equal(
    authOptionsSeen[1].audience,
    `//iam.googleapis.com/projects/${SPARK_PRODUCTION_PROJECT_NUMBER}/locations/global/workloadIdentityPools/quiz-vercel/providers/vercel`
  );
});

test('apiApp fails closed without falling back to default Admin SDK when Spark production opt-in is incomplete or mixed', async () => {
  const saved: Record<string, string | undefined> = {
    QUIZ_SPARK_PRODUCTION: process.env.QUIZ_SPARK_PRODUCTION,
    QUIZ_SPARK_PREVIEW: process.env.QUIZ_SPARK_PREVIEW,
    VERCEL: process.env.VERCEL
  };
  process.env.QUIZ_SPARK_PRODUCTION = '1';
  process.env.QUIZ_SPARK_PREVIEW = '1';
  process.env.VERCEL = '1';

  try {
    const app = createApiApp({
      verifyIdToken: async () => ({
        uid: 'student-1',
        email: 'student@example.com',
        emailVerified: true,
        name: 'Student One',
        claims: {}
      }),
      createRoleStore: async () => makeFakeRoleStore()
    });

    await withServer(app, async baseUrl => {
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = await healthRes.json();
      assert.equal(healthJson.adminSdkConfigured, false);

      const startRes = await fetch(`${baseUrl}/api/exams/test-1/start`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer verified-student-token',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({})
      });
      assert.equal(startRes.status, 503);
    });
  } finally {
    for (const [key, val] of Object.entries(saved)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  }
});
