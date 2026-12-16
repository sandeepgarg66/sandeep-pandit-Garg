import crypto from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  _resetAdminSdkStateForTests,
  createAdminExamStore,
  createRoleStoreForCaller,
  getAdminCredentialSource,
  getAdminFirestoreDb,
  isAdminSdkConfigured,
  isPermissionOrAuthProbeFailure,
  isTrustedGoogleServerRuntime,
  isVercelRuntime,
  loadAdminAuthModule,
  loadFirebaseConfig,
  verifyAdminSdkReadiness
} from './firebaseAdmin.ts';

function withTempEnv(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<void> | void
): Promise<void> {
  const previous: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) {
    previous[key] = process.env[key];
    const val = overrides[key];
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }
  _resetAdminSdkStateForTests();

  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const key of Object.keys(overrides)) {
        if (previous[key] === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = previous[key];
        }
      }
      _resetAdminSdkStateForTests();
    });
}

test('loadFirebaseConfig reads exact intended projectId and named firestoreDatabaseId', () => {
  const cfg = loadFirebaseConfig();
  assert.equal(cfg.projectId, 'strange-world-2lkcn');
  assert.equal(
    cfg.firestoreDatabaseId,
    'ai-studio-sandeeppanditgar-abad322c-f12b-43dc-8a17-314a7962941a'
  );
});

test('runtime gating enables managed ADC only on trusted Google runtimes and never on Vercel', () => {
  assert.equal(isVercelRuntime({ VERCEL: '1' }), true);
  assert.equal(isVercelRuntime({ VERCEL_ENV: 'production' }), true);
  assert.equal(isVercelRuntime({ K_SERVICE: 'ais-dev-preview' }), false);

  assert.equal(isTrustedGoogleServerRuntime({ K_SERVICE: 'ais-dev-preview' }), true);
  assert.equal(isTrustedGoogleServerRuntime({ CLOUD_RUN_JOB: 'nightly-job' }), true);
  assert.equal(isTrustedGoogleServerRuntime({ FUNCTION_TARGET: 'api' }), true);
  assert.equal(isTrustedGoogleServerRuntime({ GAE_ENV: 'standard' }), true);
  assert.equal(
    isTrustedGoogleServerRuntime({ GOOGLE_APPLICATION_CREDENTIALS: '/var/secrets/sa.json' }),
    true
  );

  // Vercel always suppresses ADC even if another runtime hint is present
  assert.equal(
    isTrustedGoogleServerRuntime({ K_SERVICE: 'ais-dev', VERCEL: '1' }),
    false
  );
  assert.equal(
    isTrustedGoogleServerRuntime({ GOOGLE_APPLICATION_CREDENTIALS: '/x.json', VERCEL_ENV: 'preview' }),
    false
  );
  assert.equal(isTrustedGoogleServerRuntime({}), false);
});

test('managed ADC fails closed when Firestore IAM probe returns PERMISSION_DENIED and marks ready only after genuine probe success', async () => {
  await withTempEnv(
    {
      FIREBASE_SERVICE_ACCOUNT_JSON: undefined,
      GOOGLE_APPLICATION_CREDENTIALS: undefined,
      VERCEL: undefined,
      VERCEL_ENV: undefined,
      VERCEL_URL: undefined,
      K_SERVICE: 'ais-dev-test-service'
    },
    async () => {
      assert.equal(getAdminCredentialSource(), 'adc');
      // Never mark ready merely because K_SERVICE / applicationDefault() exists
      assert.equal(isAdminSdkConfigured(), false);
      assert.equal(getAdminFirestoreDb(), null);
      assert.equal(createAdminExamStore(), null);
      assert.equal(createRoleStoreForCaller('dummy-token').mode, 'verified_token_rest');

      // Genuine probe failing with PERMISSION_DENIED keeps readiness strictly false
      const deniedReady = await verifyAdminSdkReadiness({
        forceRefresh: true,
        probeDb: async () => {
          const err = new Error('7 PERMISSION_DENIED: Missing or insufficient permissions.');
          (err as Error & { code: number }).code = 7;
          throw err;
        }
      });
      assert.equal(deniedReady, false);
      assert.equal(isAdminSdkConfigured(), false);
      assert.equal(createAdminExamStore(), null);
      assert.equal(createRoleStoreForCaller('dummy-token').mode, 'verified_token_rest');

      // Genuine probe succeeding against the intended project & named DB marks SDK ready
      let probedDbProjectId = '';
      let probedDbId = '';
      const grantedReady = await verifyAdminSdkReadiness({
        forceRefresh: true,
        probeDb: async db => {
          const dbInternal = db as unknown as {
            _settings?: { projectId?: string; databaseId?: string };
            _projectId?: string;
            databaseId?: string;
          };
          probedDbProjectId = dbInternal._settings?.projectId || dbInternal._projectId || '';
          probedDbId = dbInternal.databaseId || dbInternal._settings?.databaseId || '';
          return true;
        }
      });
      assert.equal(grantedReady, true);
      assert.equal(probedDbProjectId, 'strange-world-2lkcn');
      assert.equal(
        probedDbId,
        'ai-studio-sandeeppanditgar-abad322c-f12b-43dc-8a17-314a7962941a'
      );
      assert.equal(isAdminSdkConfigured(), true);
      assert.ok(getAdminFirestoreDb());
      assert.equal(createAdminExamStore()?.mode, 'admin_sdk');
      assert.equal(createRoleStoreForCaller('dummy-token').mode, 'admin_sdk');
    }
  );
});

test('Vercel runtime ignores ADC when explicit FIREBASE_SERVICE_ACCOUNT_JSON is absent, and honors explicit cert when provided', async () => {
  await withTempEnv(
    {
      FIREBASE_SERVICE_ACCOUNT_JSON: undefined,
      GOOGLE_APPLICATION_CREDENTIALS: '/nonexistent.json',
      VERCEL: '1',
      K_SERVICE: 'ignored-on-vercel'
    },
    async () => {
      assert.equal(getAdminCredentialSource(), 'none');
      assert.equal(await verifyAdminSdkReadiness({ forceRefresh: true }), false);
      assert.equal(isAdminSdkConfigured(), false);
      assert.equal(createAdminExamStore(), null);
    }
  );

  // Ephemeral in-memory test-only RSA keypair (zero real credentials) to verify explicit cert path
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const syntheticSa = JSON.stringify({
    type: 'service_account',
    project_id: 'strange-world-2lkcn',
    private_key_id: 'test-key-id',
    private_key: privateKey,
    client_email: 'test-runner@strange-world-2lkcn.iam.gserviceaccount.com',
    client_id: '1234567890',
    token_uri: 'https://oauth2.googleapis.com/token'
  });

  await withTempEnv(
    {
      FIREBASE_SERVICE_ACCOUNT_JSON: syntheticSa,
      VERCEL: '1'
    },
    async () => {
      assert.equal(getAdminCredentialSource(), 'service_account');
      assert.equal(isAdminSdkConfigured(), true);
      assert.equal(await verifyAdminSdkReadiness({ forceRefresh: true }), true);
      assert.equal(createAdminExamStore()?.mode, 'admin_sdk');
    }
  );
});

test('isPermissionOrAuthProbeFailure detects gRPC/Auth IAM denial errors without masking invalid token errors', () => {
  assert.equal(isPermissionOrAuthProbeFailure({ code: 7, message: '7 PERMISSION_DENIED' }), true);
  assert.equal(isPermissionOrAuthProbeFailure({ code: 'auth/insufficient-permission' }), true);
  assert.equal(isPermissionOrAuthProbeFailure({ message: 'Could not load the default credentials' }), true);
  assert.equal(isPermissionOrAuthProbeFailure({ code: 'auth/id-token-expired', message: 'expired' }), false);
  assert.equal(isPermissionOrAuthProbeFailure({ code: 'auth/argument-error', message: 'bad token' }), false);
});

test('loadAdminAuthModule dynamically resolves real firebase-admin/auth without private credentials or data', async () => {
  const authMod = await loadAdminAuthModule();
  assert.equal(typeof authMod.getAuth, 'function');
  assert.equal(typeof authMod.BaseAuth, 'function');
});

