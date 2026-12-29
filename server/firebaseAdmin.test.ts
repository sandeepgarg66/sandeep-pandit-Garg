import crypto from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { deleteApp, getApps, initializeApp } from 'firebase-admin/app';
import {
  _resetAdminSdkStateForTests,
  createAdminExamStore,
  createRoleStoreForCaller,
  fetchGoogleSecureTokenCerts,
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
      // Configuration alone must NEVER report operational readiness before the named-DB probe succeeds.
      assert.equal(getAdminCredentialSource(), 'service_account');
      assert.equal(isAdminSdkConfigured(), false);
      assert.equal(getAdminFirestoreDb(), null);
      assert.equal(createAdminExamStore(), null);
      assert.equal(createRoleStoreForCaller('dummy-token').mode, 'verified_token_rest');

      // Offline denied probe keeps service_account strictly unready
      const denied = await verifyAdminSdkReadiness({
        forceRefresh: true,
        probeDb: async () => {
          const err = new Error('7 PERMISSION_DENIED: synthetic denial');
          (err as Error & { code: number }).code = 7;
          throw err;
        }
      });
      assert.equal(denied, false);
      assert.equal(isAdminSdkConfigured(), false);
      assert.equal(getAdminFirestoreDb(), null);
      assert.equal(createAdminExamStore(), null);
      assert.equal(createRoleStoreForCaller('dummy-token').mode, 'verified_token_rest');

      // Offline success probe verifies exact projectId and named firestoreDatabaseId
      let probedProjectId = '';
      let probedDatabaseId = '';
      const granted = await verifyAdminSdkReadiness({
        forceRefresh: true,
        probeDb: async db => {
          const dbInternal = db as unknown as {
            _settings?: { projectId?: string; databaseId?: string };
            _projectId?: string;
            databaseId?: string;
          };
          probedProjectId = dbInternal._settings?.projectId || dbInternal._projectId || '';
          probedDatabaseId = dbInternal.databaseId || dbInternal._settings?.databaseId || '';
          return true;
        }
      });
      assert.equal(granted, true);
      assert.equal(probedProjectId, 'strange-world-2lkcn');
      assert.equal(
        probedDatabaseId,
        'ai-studio-sandeeppanditgar-abad322c-f12b-43dc-8a17-314a7962941a'
      );
      assert.equal(isAdminSdkConfigured(), true);
      assert.ok(getAdminFirestoreDb());
      assert.equal(createAdminExamStore()?.mode, 'admin_sdk');
      assert.equal(createRoleStoreForCaller('dummy-token').mode, 'admin_sdk');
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

test('never reuses unrelated getApps()[0] or mismatched project apps/credentials', async () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const makeSa = (projectId: string) =>
    JSON.stringify({
      type: 'service_account',
      project_id: projectId,
      private_key_id: 'test-key-id',
      private_key: privateKey,
      client_email: `test@${projectId}.iam.gserviceaccount.com`,
      client_id: '1234567890',
      token_uri: 'https://oauth2.googleapis.com/token'
    });

  // 1. Unrelated app at getApps()[0] must be ignored; managed app targets exact configured project & DB
  const unrelatedApp = initializeApp({ projectId: 'demo-unrelated-emulator' }, 'unrelated-emulator-app');
  try {
    await withTempEnv(
      {
        FIREBASE_SERVICE_ACCOUNT_JSON: makeSa('strange-world-2lkcn'),
        VERCEL: '1'
      },
      async () => {
        assert.equal(getAdminCredentialSource(), 'service_account');
        assert.equal(isAdminSdkConfigured(), false);

        const managedApp = getApps().find(a => a.name === 'sanskar-managed-admin');
        assert.ok(managedApp);
        assert.notEqual(managedApp, unrelatedApp);
        assert.equal(managedApp.options.projectId, 'strange-world-2lkcn');

        let probedProjectId = '';
        let probedDatabaseId = '';
        const ok = await verifyAdminSdkReadiness({
          forceRefresh: true,
          probeDb: async db => {
            const dbInternal = db as unknown as {
              _settings?: { projectId?: string; databaseId?: string };
              _projectId?: string;
              databaseId?: string;
            };
            probedProjectId = dbInternal._settings?.projectId || dbInternal._projectId || '';
            probedDatabaseId = dbInternal.databaseId || dbInternal._settings?.databaseId || '';
            return true;
          }
        });
        assert.equal(ok, true);
        assert.equal(probedProjectId, 'strange-world-2lkcn');
        assert.equal(
          probedDatabaseId,
          'ai-studio-sandeeppanditgar-abad322c-f12b-43dc-8a17-314a7962941a'
        );
      }
    );
  } finally {
    await deleteApp(unrelatedApp).catch(() => {});
  }

  // 2. Service account with mismatched project_id must fail closed
  await withTempEnv(
    {
      FIREBASE_SERVICE_ACCOUNT_JSON: makeSa('wrong-project-id'),
      VERCEL: '1'
    },
    async () => {
      assert.equal(getAdminCredentialSource(), 'none');
      assert.equal(isAdminSdkConfigured(), false);
      assert.equal(await verifyAdminSdkReadiness({ forceRefresh: true }), false);
      assert.equal(getAdminFirestoreDb(), null);
      assert.equal(createAdminExamStore(), null);
    }
  );

  // 3. Existing managed app targeting a wrong projectId must NOT be reused
  const conflictingManagedApp = initializeApp(
    { projectId: 'wrong-managed-project' },
    'sanskar-managed-admin'
  );
  try {
    await withTempEnv(
      {
        FIREBASE_SERVICE_ACCOUNT_JSON: makeSa('strange-world-2lkcn'),
        VERCEL: '1'
      },
      async () => {
        assert.equal(getAdminCredentialSource(), 'none');
        assert.equal(isAdminSdkConfigured(), false);
        assert.equal(await verifyAdminSdkReadiness({ forceRefresh: true }), false);
        assert.equal(createAdminExamStore(), null);
      }
    );
  } finally {
    await deleteApp(conflictingManagedApp).catch(() => {});
  }
});

test('readiness probe caches success and failure, deduplicates concurrent calls, honors forceRefresh, and isolates stale in-flight probes', async () => {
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
    client_email: 'cache-test@strange-world-2lkcn.iam.gserviceaccount.com',
    client_id: '1234567890',
    token_uri: 'https://oauth2.googleapis.com/token'
  });

  await withTempEnv(
    {
      FIREBASE_SERVICE_ACCOUNT_JSON: syntheticSa,
      VERCEL: '1'
    },
    async () => {
      // Concurrent calls deduplicate into a single probe invocation
      let calls = 0;
      const slowGrant = async () => {
        calls += 1;
        await new Promise(resolve => setTimeout(resolve, 15));
        return true;
      };
      const [r1, r2] = await Promise.all([
        verifyAdminSdkReadiness({ probeDb: slowGrant }),
        verifyAdminSdkReadiness({ probeDb: slowGrant })
      ]);
      assert.equal(r1, true);
      assert.equal(r2, true);
      assert.equal(calls, 1);
      assert.equal(isAdminSdkConfigured(), true);

      // Subsequent call hits positive cache (no extra probe)
      const r3 = await verifyAdminSdkReadiness({
        probeDb: async () => {
          calls += 1;
          return false;
        }
      });
      assert.equal(r3, true);
      assert.equal(calls, 1);

      // forceRefresh invalidates positive cache and denies on failing probe (including false return)
      const refreshedFalse = await verifyAdminSdkReadiness({
        forceRefresh: true,
        probeDb: async () => {
          calls += 1;
          return false;
        }
      });
      assert.equal(refreshedFalse, false);
      assert.equal(calls, 2);
      assert.equal(isAdminSdkConfigured(), false);
      assert.equal(getAdminFirestoreDb(), null);
      assert.equal(createAdminExamStore(), null);

      // Subsequent call hits negative cache (no extra probe within failure TTL)
      const cachedFalse = await verifyAdminSdkReadiness({
        probeDb: async () => {
          calls += 1;
          return true;
        }
      });
      assert.equal(cachedFalse, false);
      assert.equal(calls, 2);

      // Stale in-flight probe started before forceRefresh must NOT overwrite newer result
      let releaseStaleProbe: ((val: boolean) => void) | null = null;
      const stalePromise = verifyAdminSdkReadiness({
        forceRefresh: true,
        probeDb: () =>
          new Promise<boolean>(resolve => {
            releaseStaleProbe = resolve;
          })
      });
      // Immediately trigger a newer forceRefresh that denies
      const newerPromise = verifyAdminSdkReadiness({
        forceRefresh: true,
        probeDb: async () => false
      });
      assert.equal(await newerPromise, false);
      assert.equal(isAdminSdkConfigured(), false);

      // Now let the older stale probe resolve true — cache MUST remain false
      releaseStaleProbe!(true);
      await stalePromise;
      assert.equal(isAdminSdkConfigured(), false);
      assert.equal(createRoleStoreForCaller('dummy-token').mode, 'verified_token_rest');
    }
  );
});

test('does not log raw credential contents or secret probe error strings', async () => {
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(a => String(a)).join(' '));
  };
  try {
    await withTempEnv(
      {
        FIREBASE_SERVICE_ACCOUNT_JSON: '{invalid_json_SECRET_CANARY_XYZ',
        VERCEL: '1'
      },
      async () => {
        assert.equal(getAdminCredentialSource(), 'none');
        assert.equal(isAdminSdkConfigured(), false);
      }
    );

    await withTempEnv(
      {
        FIREBASE_SERVICE_ACCOUNT_JSON: undefined,
        K_SERVICE: 'ais-dev-test-service',
        VERCEL: undefined,
        VERCEL_ENV: undefined,
        VERCEL_URL: undefined
      },
      async () => {
        const ok = await verifyAdminSdkReadiness({
          forceRefresh: true,
          probeDb: async () => {
            throw new Error('SECRET_PROBE_CANARY_ABC');
          }
        });
        assert.equal(ok, false);
      }
    );
  } finally {
    console.warn = origWarn;
  }

  const combined = warnings.join('\n');
  assert.equal(combined.includes('SECRET_CANARY_XYZ'), false);
  assert.equal(combined.includes('SECRET_PROBE_CANARY_ABC'), false);
});

test('managed ADC IAM denial logs once at info level without error keywords and resets after recovery', async () => {
  const infos: string[] = [];
  const warns: string[] = [];
  const origInfo = console.info;
  const origWarn = console.warn;
  console.info = (...args: unknown[]) => {
    infos.push(args.map(a => String(a)).join(' '));
  };
  console.warn = (...args: unknown[]) => {
    warns.push(args.map(a => String(a)).join(' '));
  };
  try {
    await withTempEnv(
      {
        FIREBASE_SERVICE_ACCOUNT_JSON: undefined,
        K_SERVICE: 'ais-dev-test-service',
        VERCEL: undefined,
        VERCEL_ENV: undefined,
        VERCEL_URL: undefined
      },
      async () => {
        const deny = async () => {
          const err = new Error('7 PERMISSION_DENIED: Missing or insufficient permissions.');
          (err as Error & { code: number }).code = 7;
          throw err;
        };

        assert.equal(await verifyAdminSdkReadiness({ forceRefresh: true, probeDb: deny }), false);
        assert.equal(await verifyAdminSdkReadiness({ forceRefresh: true, probeDb: deny }), false);
        assert.equal(isAdminSdkConfigured(), false);
        assert.equal(infos.length, 1);
        assert.equal(warns.length, 0);
        assert.doesNotMatch(infos[0], /permission_denied|failed/i);

        // Once access succeeds, notice state resets so a future denial logs again
        assert.equal(
          await verifyAdminSdkReadiness({ forceRefresh: true, probeDb: async () => true }),
          true
        );
        assert.equal(await verifyAdminSdkReadiness({ forceRefresh: true, probeDb: deny }), false);
        assert.equal(infos.length, 2);
      }
    );
  } finally {
    console.info = origInfo;
    console.warn = origWarn;
  }
});

test('Phase 50: fetchGoogleSecureTokenCerts coalesces concurrent cold fetches and recovers after timeout', async () => {
  _resetAdminSdkStateForTests();
  let fetchCalls = 0;

  const slowFetch = (async () => {
    fetchCalls += 1;
    await new Promise(resolve => setTimeout(resolve, 25));
    return new Response(JSON.stringify({ kid1: 'PEM_CERT_1' }), {
      status: 200,
      headers: { 'cache-control': 'public, max-age=3600', 'content-type': 'application/json' }
    });
  }) as typeof fetch;

  const [c1, c2, c3] = await Promise.all([
    fetchGoogleSecureTokenCerts({ fetchImpl: slowFetch, timeoutMs: 500 }),
    fetchGoogleSecureTokenCerts({ fetchImpl: slowFetch, timeoutMs: 500 }),
    fetchGoogleSecureTokenCerts({ fetchImpl: slowFetch, timeoutMs: 500 })
  ]);
  assert.equal(fetchCalls, 1);
  assert.deepEqual(c1, { kid1: 'PEM_CERT_1' });
  assert.deepEqual(c2, { kid1: 'PEM_CERT_1' });
  assert.deepEqual(c3, { kid1: 'PEM_CERT_1' });

  // Cached hit avoids another network request
  const c4 = await fetchGoogleSecureTokenCerts({ fetchImpl: slowFetch, timeoutMs: 500 });
  assert.equal(fetchCalls, 1);
  assert.deepEqual(c4, { kid1: 'PEM_CERT_1' });

  // Hung fetch aborts cleanly on timeout and clears in-flight state for subsequent recovery
  _resetAdminSdkStateForTests();
  const hungFetch = ((_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    })) as typeof fetch;

  await assert.rejects(() => fetchGoogleSecureTokenCerts({ fetchImpl: hungFetch, timeoutMs: 25 }));
  const recovered = await fetchGoogleSecureTokenCerts({ fetchImpl: slowFetch, timeoutMs: 500 });
  assert.deepEqual(recovered, { kid1: 'PEM_CERT_1' });
  assert.equal(fetchCalls, 2);
});



