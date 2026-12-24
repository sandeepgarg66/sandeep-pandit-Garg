import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CONFIG_FILE_NAME,
  EXPECTED_AUTH_DOMAIN,
  EXPECTED_BRANCH_REF,
  EXPECTED_DATABASE_ID,
  EXPECTED_PRODUCTION_BRANCH_REF,
  EXPECTED_PRODUCTION_PROJECT_NUMBER,
  EXPECTED_PROJECT_ID,
  EXPECTED_VERCEL_PROJECT_ID,
  prepareSparkPreview,
  prepareSparkPreviewIfRequested,
  resolveSparkPreviewConfigIfRequested
} from './prepareSparkPreview.mjs';
import { buildServerBundle } from './buildServer.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREPARE_SCRIPT = path.join(REPO_ROOT, 'scripts', 'prepareSparkPreview.mjs');
const BASELINE_CONFIG_PATH = path.join(REPO_ROOT, CONFIG_FILE_NAME);

const LEGACY_PROJECT_ID = 'strange-world-2lkcn';
const LEGACY_DATABASE_ID = 'ai-studio-sandeeppanditgar-abad322c-f12b-43dc-8a17-314a7962941a';
const LEGACY_APP_ID = '1:695993671417:web:59089802fc9c538d208c28';
const LEGACY_API_KEY = ['AIza', 'SyDqx286vAjfT9irPPG20LK9ceQwd-RSPD8'].join('');
const SYNTHETIC_SENDER_ID = '123456789012';
const SYNTHETIC_APP_ID = `1:${SYNTHETIC_SENDER_ID}:web:0123456789abcdef012345`;
const SYNTHETIC_API_KEY = ['AIza', '2'.repeat(35)].join('');
const CANARY_SECRET = 'CANARY_SERVER_SECRET_NEVER_IN_BUNDLE_36C_987654';

function makeValidWebConfig(overrides: Record<string, unknown> = {}) {
  return {
    projectId: EXPECTED_PROJECT_ID,
    authDomain: EXPECTED_AUTH_DOMAIN,
    apiKey: SYNTHETIC_API_KEY,
    messagingSenderId: SYNTHETIC_SENDER_ID,
    appId: SYNTHETIC_APP_ID,
    storageBucket: `${EXPECTED_PROJECT_ID}.firebasestorage.app`,
    ...overrides
  };
}

function makeValidSparkEnv(
  envOverrides: Record<string, string | undefined> = {},
  configOverrides: Record<string, unknown> = {}
): Record<string, string | undefined> {
  return {
    VERCEL: '1',
    VERCEL_ENV: 'preview',
    VERCEL_GIT_COMMIT_REF: EXPECTED_BRANCH_REF,
    VERCEL_PROJECT_ID: EXPECTED_VERCEL_PROJECT_ID,
    QUIZ_SPARK_PREVIEW: '1',
    SPARK_GCP_PROJECT_NUMBER: SYNTHETIC_SENDER_ID,
    SPARK_WEB_CONFIG_JSON: JSON.stringify(makeValidWebConfig(configOverrides)),
    CANARY_PRIVATE_SERVER_TOKEN: CANARY_SECRET,
    ...envOverrides
  };
}

function createTempDir(t: test.TestContext, prefix = 'spark-in-mem-36c-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function readAllJsFiles(dir: string): string {
  const chunks: string[] = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && /\.(js|mjs|cjs)$/.test(entry.name)) {
        chunks.push(fs.readFileSync(fullPath, 'utf8'));
      }
    }
  }
  return chunks.join('\n');
}

function requestHealth(app: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app as http.RequestListener);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close();
        reject(new Error('Failed to bind ephemeral port.'));
        return;
      }
      const req = http.get(
        { hostname: '127.0.0.1', port: addr.port, path: '/api/health' },
        res => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', chunk => {
            raw += chunk;
          });
          res.on('end', () => {
            server.close(() => {
              try {
                resolve({
                  status: res.statusCode ?? 0,
                  body: JSON.parse(raw) as Record<string, unknown>
                });
              } catch (err) {
                reject(err);
              }
            });
          });
        }
      );
      req.on('error', err => {
        server.close(() => reject(err));
      });
    });
  });
}

test('resolveSparkPreviewConfigIfRequested is noop without signals, fails closed on partial/invalid gates, and returns only sanitized public fields', () => {
  assert.deepEqual(resolveSparkPreviewConfigIfRequested({}), { mode: 'noop', target: null, config: null });

  const valid = resolveSparkPreviewConfigIfRequested(makeValidSparkEnv());
  assert.equal(valid.mode, 'spark');
  assert.equal(valid.target, 'preview');
  assert.ok(Object.isFrozen(valid.config));
  assert.deepEqual(valid.config, {
    projectId: EXPECTED_PROJECT_ID,
    appId: SYNTHETIC_APP_ID,
    apiKey: SYNTHETIC_API_KEY,
    authDomain: EXPECTED_AUTH_DOMAIN,
    firestoreDatabaseId: EXPECTED_DATABASE_ID,
    messagingSenderId: SYNTHETIC_SENDER_ID,
    storageBucket: `${EXPECTED_PROJECT_ID}.firebasestorage.app`
  });
  assert.equal(JSON.stringify(valid.config).includes(CANARY_SECRET), false);

  const rejectedEnvs: Array<Record<string, string | undefined>> = [
    { QUIZ_SPARK_PREVIEW: '1' },
    { SPARK_GCP_PROJECT_NUMBER: SYNTHETIC_SENDER_ID },
    { SPARK_WEB_CONFIG_JSON: JSON.stringify(makeValidWebConfig()) },
    makeValidSparkEnv({ VERCEL: '0' }),
    makeValidSparkEnv({ VERCEL_ENV: 'production' }),
    makeValidSparkEnv({ VERCEL_GIT_COMMIT_REF: 'main' }),
    makeValidSparkEnv({ VERCEL_PROJECT_ID: 'prj_wrong' }),
    makeValidSparkEnv({ SPARK_GCP_PROJECT_NUMBER: '999999999999' }),
    makeValidSparkEnv({ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }),
    makeValidSparkEnv({ GOOGLE_APPLICATION_CREDENTIALS: '/tmp/sa.json' }),
    makeValidSparkEnv({ FIRESTORE_API_ENDPOINT: 'https://evil.example.com' }),
    makeValidSparkEnv({}, { extraSecretField: CANARY_SECRET })
  ];
  for (const env of rejectedEnvs) {
    assert.throws(() => resolveSparkPreviewConfigIfRequested(env));
  }
});

test('CLI --validate succeeds without writes while prepareSparkPreview keeps rejecting git worktrees', t => {
  const beforeConfig = fs.readFileSync(BASELINE_CONFIG_PATH, 'utf8');
  const tmpGitRepo = createTempDir(t, 'spark-git-worktree-guard-');
  fs.mkdirSync(path.join(tmpGitRepo, '.git'));

  // --validate with valid Spark preview env succeeds without writing anything
  const validValidate = spawnSync(process.execPath, [PREPARE_SCRIPT, '--validate'], {
    cwd: REPO_ROOT,
    env: makeValidSparkEnv() as NodeJS.ProcessEnv,
    encoding: 'utf8'
  });
  assert.equal(validValidate.status, 0, validValidate.stderr);
  assert.match(validValidate.stdout, /Validated isolated Spark preview config in memory/);
  assert.equal(validValidate.stdout.includes(CANARY_SECRET), false);
  assert.equal(validValidate.stdout.includes(SYNTHETIC_API_KEY), false);

  // --validate with partial signal fails closed
  const partialValidate = spawnSync(process.execPath, [PREPARE_SCRIPT, '--validate'], {
    cwd: REPO_ROOT,
    env: { QUIZ_SPARK_PREVIEW: '1' } as NodeJS.ProcessEnv,
    encoding: 'utf8'
  });
  assert.notEqual(partialValidate.status, 0);

  // Existing git worktree guard on direct offline prepareSparkPreview MUST remain intact
  assert.throws(
    () => prepareSparkPreview({ targetDir: tmpGitRepo, env: makeValidSparkEnv() }),
    /git worktree/i
  );
  assert.equal(fs.existsSync(path.join(tmpGitRepo, CONFIG_FILE_NAME)), false);
  assert.equal(fs.readFileSync(BASELINE_CONFIG_PATH, 'utf8'), beforeConfig);
});

test('buildServerBundle supplies in-memory Spark config to apiApp.mjs (loadFirebaseConfig + bootstrapOwner) without touching disk config', async t => {
  const beforeConfig = fs.readFileSync(BASELINE_CONFIG_PATH, 'utf8');
  const tmpDir = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp-spark-bundle-'));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // Partial signal MUST fail closed
  await assert.rejects(() =>
    buildServerBundle({
      env: { QUIZ_SPARK_PREVIEW: '1' },
      outDir: path.join(tmpDir, 'partial'),
      outFile: path.join(tmpDir, 'partial', 'apiApp.mjs')
    })
  );

  // Spark preview bundle
  const sparkOutFile = path.join(tmpDir, 'spark', 'apiApp.mjs');
  const sparkResult = await buildServerBundle({
    env: makeValidSparkEnv(),
    outDir: path.dirname(sparkOutFile),
    outFile: sparkOutFile
  });
  assert.equal(sparkResult.mode, 'spark');

  const sparkBundleText = fs.readFileSync(sparkOutFile, 'utf8');
  assert.equal(sparkBundleText.includes(EXPECTED_PROJECT_ID), true);
  assert.equal(sparkBundleText.includes(SYNTHETIC_APP_ID), true);
  assert.equal(sparkBundleText.includes(LEGACY_DATABASE_ID), false);
  assert.equal(sparkBundleText.includes(LEGACY_APP_ID), false);
  assert.equal(sparkBundleText.includes(LEGACY_API_KEY), false);
  assert.equal(sparkBundleText.includes(CANARY_SECRET), false);

  // Verify bundled /api/health returns Spark projectId + (default) even while disk config is still legacy
  const sparkMod = await import(pathToFileURL(sparkOutFile).href);
  const sparkApp = sparkMod.createApiApp({
    isAdminSdkConfigured: async () => false
  });
  const health = await requestHealth(sparkApp);
  assert.equal(health.status, 200);
  assert.equal(health.body.projectId, EXPECTED_PROJECT_ID);
  assert.equal(health.body.firestoreDatabaseId, EXPECTED_DATABASE_ID);

  // Verify bundled Spark apiApp.mjs enforces Spark bootstrapOwner policy on /api/admin/users/auth-metadata
  const sparkAuthApp = sparkMod.createApiApp({
    isAdminSdkConfigured: async () => false,
    verifyIdToken: async (token: string) => {
      if (token === 'spark-google') {
        return {
          uid: 'spark-owner',
          email: 'flutterflow6375@gmail.com',
          emailVerified: true,
          signInProvider: 'google.com',
          name: 'Spark Owner',
          claims: { firebase: { sign_in_provider: 'google.com' } }
        };
      }
      if (token === 'spark-password') {
        return {
          uid: 'spark-owner',
          email: 'flutterflow6375@gmail.com',
          emailVerified: true,
          signInProvider: 'password',
          name: 'Spark Owner',
          claims: { firebase: { sign_in_provider: 'password' } }
        };
      }
      if (token === 'legacy-google') {
        return {
          uid: 'legacy-owner',
          email: 'sandeepgarg6375494692@gmail.com',
          emailVerified: true,
          signInProvider: 'google.com',
          name: 'Legacy Owner',
          claims: { firebase: { sign_in_provider: 'google.com' } }
        };
      }
      throw new Error('Invalid token');
    },
    createRoleStore: () => ({
      mode: 'admin_sdk',
      customClaimsSupported: false,
      async getUser() {
        return null;
      },
      async listAllUsers() {
        return [];
      },
      async getTeacherProfile() {
        return null;
      },
      async listAuthMetadata() {
        return {};
      },
      async setCustomClaims() {
        return false;
      },
      async commitChanges() {},
      async deleteAccountData() {
        return true;
      }
    })
  });
  assert.equal(await fetchOrReject(sparkAuthApp, '/api/admin/users/auth-metadata', { token: 'legacy-google' }), 403);
  assert.equal(await fetchOrReject(sparkAuthApp, '/api/admin/users/auth-metadata', { token: 'spark-password' }), 403);
  assert.equal(await fetchOrReject(sparkAuthApp, '/api/admin/users/auth-metadata', { token: 'spark-google' }), 200);

  // Baseline bundle preserves legacy config from disk
  const baseOutFile = path.join(tmpDir, 'base', 'apiApp.mjs');
  const baseResult = await buildServerBundle({
    env: {},
    outDir: path.dirname(baseOutFile),
    outFile: baseOutFile
  });
  assert.equal(baseResult.mode, 'noop');
  const baseMod = await import(pathToFileURL(baseOutFile).href);
  const baseApp = baseMod.createApiApp({
    isAdminSdkConfigured: async () => false
  });
  const baseHealth = await requestHealth(baseApp);
  assert.equal(baseHealth.status, 200);
  assert.equal(baseHealth.body.projectId, LEGACY_PROJECT_ID);
  assert.equal(baseHealth.body.firestoreDatabaseId, LEGACY_DATABASE_ID);

  assert.equal(fs.readFileSync(BASELINE_CONFIG_PATH, 'utf8'), beforeConfig);
});

function fetchOrReject(
  app: unknown,
  routePath: string,
  options: { token?: string }
): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app as http.RequestListener);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close();
        reject(new Error('Failed to bind ephemeral port.'));
        return;
      }
      const req = http.get(
        {
          hostname: '127.0.0.1',
          port: addr.port,
          path: routePath,
          headers: options.token ? { Authorization: `Bearer ${options.token}` } : {}
        },
        res => {
          res.resume();
          res.on('end', () => {
            server.close(() => resolve(res.statusCode ?? 0));
          });
        }
      );
      req.on('error', err => server.close(() => reject(err)));
    });
  });
}

test('Vite client build receives sanitized Spark config in memory with no secrets and no disk edits', t => {
  const beforeConfig = fs.readFileSync(BASELINE_CONFIG_PATH, 'utf8');
  const tmpOutDir = createTempDir(t, 'spark-vite-dist-');
  const viteBin = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');

  const partialBuild = spawnSync(
    process.execPath,
    [viteBin, 'build', '--outDir', path.join(tmpOutDir, 'partial'), '--logLevel', 'error'],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, QUIZ_SPARK_PREVIEW: '1' } as NodeJS.ProcessEnv,
      encoding: 'utf8'
    }
  );
  assert.notEqual(partialBuild.status, 0);

  const sparkOutDir = path.join(tmpOutDir, 'spark');
  const sparkBuild = spawnSync(
    process.execPath,
    [viteBin, 'build', '--outDir', sparkOutDir, '--logLevel', 'error'],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        ...(makeValidSparkEnv() as Record<string, string>)
      } as NodeJS.ProcessEnv,
      encoding: 'utf8'
    }
  );
  assert.equal(sparkBuild.status, 0, sparkBuild.stderr);

  const clientJs = readAllJsFiles(sparkOutDir);
  assert.equal(clientJs.includes(EXPECTED_PROJECT_ID), true);
  assert.equal(clientJs.includes(SYNTHETIC_APP_ID), true);
  assert.equal(clientJs.includes(SYNTHETIC_API_KEY), true);
  assert.equal(clientJs.includes(SYNTHETIC_SENDER_ID), true);
  assert.equal(clientJs.includes(LEGACY_DATABASE_ID), false);
  assert.equal(clientJs.includes(LEGACY_APP_ID), false);
  assert.equal(clientJs.includes(LEGACY_API_KEY), false);
  assert.equal(clientJs.includes(CANARY_SECRET), false);

  assert.equal(fs.readFileSync(BASELINE_CONFIG_PATH, 'utf8'), beforeConfig);
});

test('all Vercel API route handlers import the bundled dist-server/apiApp.mjs and package.json uses --validate', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
    scripts?: { build?: string };
  };
  assert.equal(
    pkg.scripts?.build,
    'node scripts/prepareSparkPreview.mjs --validate && tsc && vite build && node scripts/buildServer.mjs'
  );

  const routes = [
    { file: 'api/index.js', expectedImport: '../dist-server/apiApp.mjs' },
    { file: 'api/[first].js', expectedImport: '../dist-server/apiApp.mjs' },
    { file: 'api/[first]/[second].js', expectedImport: '../../dist-server/apiApp.mjs' },
    { file: 'api/[first]/[second]/[third].js', expectedImport: '../../../dist-server/apiApp.mjs' }
  ];
  for (const route of routes) {
    const content = fs.readFileSync(path.join(REPO_ROOT, route.file), 'utf8');
    assert.match(
      content,
      new RegExp(`import\\s*\\{\\s*createApiApp\\s*\\}\\s*from\\s*['"]${route.expectedImport.replace(/\./g, '\\.')}['"]`)
    );
  }
});

function makeValidSparkProductionEnv(
  envOverrides: Record<string, string | undefined> = {},
  configOverrides: Record<string, unknown> = {}
): Record<string, string | undefined> {
  const prodAppId = `1:${EXPECTED_PRODUCTION_PROJECT_NUMBER}:web:abcdef0123456789abcdef`;
  return {
    VERCEL: '1',
    VERCEL_ENV: 'production',
    VERCEL_GIT_COMMIT_REF: EXPECTED_PRODUCTION_BRANCH_REF,
    VERCEL_PROJECT_ID: EXPECTED_VERCEL_PROJECT_ID,
    QUIZ_SPARK_PRODUCTION: '1',
    SPARK_GCP_PROJECT_NUMBER: EXPECTED_PRODUCTION_PROJECT_NUMBER,
    SPARK_WEB_CONFIG_JSON: JSON.stringify(
      makeValidWebConfig({
        messagingSenderId: EXPECTED_PRODUCTION_PROJECT_NUMBER,
        appId: prodAppId,
        ...configOverrides
      })
    ),
    CANARY_PRIVATE_SERVER_TOKEN: CANARY_SECRET,
    ...envOverrides
  };
}

test('Spark production mode validates strictly in memory, blocks mixed/invalid flags, and is unconditionally refused in file-writing paths', t => {
  const beforeConfig = fs.readFileSync(BASELINE_CONFIG_PATH, 'utf8');
  const tmpDir = createTempDir(t, 'spark-prod-refuse-write-');
  const prodAppId = `1:${EXPECTED_PRODUCTION_PROJECT_NUMBER}:web:abcdef0123456789abcdef`;

  const prodOutcome = resolveSparkPreviewConfigIfRequested(makeValidSparkProductionEnv());
  assert.equal(prodOutcome.mode, 'spark');
  assert.equal(prodOutcome.target, 'production');
  assert.deepEqual(prodOutcome.config, {
    projectId: EXPECTED_PROJECT_ID,
    appId: prodAppId,
    apiKey: SYNTHETIC_API_KEY,
    authDomain: EXPECTED_AUTH_DOMAIN,
    firestoreDatabaseId: EXPECTED_DATABASE_ID,
    messagingSenderId: EXPECTED_PRODUCTION_PROJECT_NUMBER,
    storageBucket: `${EXPECTED_PROJECT_ID}.firebasestorage.app`
  });

  // CLI --validate succeeds for exact production env without writing
  const validCli = spawnSync(process.execPath, [PREPARE_SCRIPT, '--validate'], {
    cwd: REPO_ROOT,
    env: makeValidSparkProductionEnv() as NodeJS.ProcessEnv,
    encoding: 'utf8'
  });
  assert.equal(validCli.status, 0, validCli.stderr);
  assert.match(validCli.stdout, /Validated isolated Spark production config in memory/);
  assert.equal(validCli.stdout.includes(CANARY_SECRET), false);
  assert.equal(validCli.stdout.includes(SYNTHETIC_API_KEY), false);

  // Reject mixed flags, wrong project number, wrong branch, wrong env, wrong projectId, mismatched senderId, overrides
  const rejectedProdEnvs: Array<Record<string, string | undefined>> = [
    { QUIZ_SPARK_PRODUCTION: '1' },
    makeValidSparkProductionEnv({ QUIZ_SPARK_PREVIEW: '1' }),
    makeValidSparkProductionEnv({ QUIZ_SPARK_PREVIEW: '0' }),
    makeValidSparkProductionEnv({ QUIZ_SPARK_PREVIEW: ' ' }),
    makeValidSparkEnv({ QUIZ_SPARK_PRODUCTION: '0' }),
    makeValidSparkProductionEnv({ QUIZ_SPARK_PRODUCTION: '0' }),
    makeValidSparkProductionEnv({ VERCEL: '0' }),
    makeValidSparkProductionEnv({ VERCEL_ENV: 'preview' }),
    makeValidSparkProductionEnv({ VERCEL_GIT_COMMIT_REF: EXPECTED_BRANCH_REF }),
    makeValidSparkProductionEnv({ VERCEL_PROJECT_ID: 'prj_wrong' }),
    makeValidSparkProductionEnv({ SPARK_GCP_PROJECT_NUMBER: SYNTHETIC_SENDER_ID }),
    makeValidSparkProductionEnv({}, { projectId: LEGACY_PROJECT_ID }),
    makeValidSparkProductionEnv({}, { authDomain: `${LEGACY_PROJECT_ID}.firebaseapp.com` }),
    makeValidSparkProductionEnv({}, { messagingSenderId: SYNTHETIC_SENDER_ID, appId: SYNTHETIC_APP_ID }),
    makeValidSparkProductionEnv({ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }),
    makeValidSparkProductionEnv({ GOOGLE_APPLICATION_CREDENTIALS: '/tmp/sa.json' }),
    makeValidSparkProductionEnv({ FIRESTORE_API_ENDPOINT: 'https://evil.example' })
  ];
  for (const env of rejectedProdEnvs) {
    assert.throws(() => resolveSparkPreviewConfigIfRequested(env));
  }

  // File-writing paths MUST unconditionally refuse production mode even in a clean non-git temp dir
  assert.throws(
    () => prepareSparkPreview({ targetDir: tmpDir, env: makeValidSparkProductionEnv() }),
    /production mode is not permitted/i
  );
  assert.throws(
    () => prepareSparkPreviewIfRequested({ targetDir: tmpDir, env: makeValidSparkProductionEnv() }),
    /production mode is not permitted/i
  );
  assert.throws(
    () => prepareSparkPreviewIfRequested({ targetDir: tmpDir, env: { QUIZ_SPARK_PRODUCTION: '0' } }),
    /production mode is not permitted/i
  );
  assert.equal(fs.existsSync(path.join(tmpDir, CONFIG_FILE_NAME)), false);

  // CLI --build MUST refuse production mode
  const buildProdCli = spawnSync(process.execPath, [PREPARE_SCRIPT, '--build'], {
    cwd: REPO_ROOT,
    env: makeValidSparkProductionEnv() as NodeJS.ProcessEnv,
    encoding: 'utf8'
  });
  assert.notEqual(buildProdCli.status, 0);
  assert.match(buildProdCli.stderr, /production mode is not permitted/i);

  assert.equal(fs.readFileSync(BASELINE_CONFIG_PATH, 'utf8'), beforeConfig);
});

test('Spark production server and Vite client builds inject production config in memory with no secrets and no legacy fallback', async t => {
  const beforeConfig = fs.readFileSync(BASELINE_CONFIG_PATH, 'utf8');
  const tmpOutDir = createTempDir(t, 'spark-prod-vite-');
  const tmpServerDir = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp-spark-prod-bundle-'));
  t.after(() => {
    fs.rmSync(tmpServerDir, { recursive: true, force: true });
  });
  const prodAppId = `1:${EXPECTED_PRODUCTION_PROJECT_NUMBER}:web:abcdef0123456789abcdef`;

  // 1. Server bundle for production
  const prodOutFile = path.join(tmpServerDir, 'apiApp.mjs');
  const prodResult = await buildServerBundle({
    env: makeValidSparkProductionEnv(),
    outDir: tmpServerDir,
    outFile: prodOutFile
  });
  assert.equal(prodResult.mode, 'spark');
  assert.equal(prodResult.target, 'production');

  const prodBundleText = fs.readFileSync(prodOutFile, 'utf8');
  assert.equal(prodBundleText.includes(EXPECTED_PROJECT_ID), true);
  assert.equal(prodBundleText.includes(prodAppId), true);
  assert.equal(prodBundleText.includes(LEGACY_DATABASE_ID), false);
  assert.equal(prodBundleText.includes(LEGACY_APP_ID), false);
  assert.equal(prodBundleText.includes(LEGACY_API_KEY), false);
  assert.equal(prodBundleText.includes(CANARY_SECRET), false);

  // Verify bundled /api/health returns Spark projectId + (default) even while disk config is still legacy
  const prodMod = await import(pathToFileURL(prodOutFile).href);
  const prodApp = prodMod.createApiApp({ isAdminSdkConfigured: async () => false });
  const health = await requestHealth(prodApp);
  assert.equal(health.status, 200);
  assert.equal(health.body.projectId, EXPECTED_PROJECT_ID);
  assert.equal(health.body.firestoreDatabaseId, EXPECTED_DATABASE_ID);

  // Verify bundled server rejects mixed flags and wrong project number in buildServerBundle
  await assert.rejects(() =>
    buildServerBundle({
      env: makeValidSparkProductionEnv({ QUIZ_SPARK_PREVIEW: '1' }),
      outDir: path.join(tmpServerDir, 'mixed'),
      outFile: path.join(tmpServerDir, 'mixed', 'apiApp.mjs')
    })
  );
  await assert.rejects(() =>
    buildServerBundle({
      env: makeValidSparkProductionEnv({ SPARK_GCP_PROJECT_NUMBER: SYNTHETIC_SENDER_ID }),
      outDir: path.join(tmpServerDir, 'wrong-num'),
      outFile: path.join(tmpServerDir, 'wrong-num', 'apiApp.mjs')
    })
  );

  // 2. Vite client bundle for production
  const viteBin = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const prodViteOutDir = path.join(tmpOutDir, 'prod-client');
  const prodViteBuild = spawnSync(
    process.execPath,
    [viteBin, 'build', '--outDir', prodViteOutDir, '--logLevel', 'error'],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        ...(makeValidSparkProductionEnv() as Record<string, string>)
      } as NodeJS.ProcessEnv,
      encoding: 'utf8'
    }
  );
  assert.equal(prodViteBuild.status, 0, prodViteBuild.stderr);

  const clientJs = readAllJsFiles(prodViteOutDir);
  assert.equal(clientJs.includes(EXPECTED_PROJECT_ID), true);
  assert.equal(clientJs.includes(prodAppId), true);
  assert.equal(clientJs.includes(SYNTHETIC_API_KEY), true);
  assert.equal(clientJs.includes(EXPECTED_PRODUCTION_PROJECT_NUMBER), true);
  assert.equal(clientJs.includes(LEGACY_DATABASE_ID), false);
  assert.equal(clientJs.includes(LEGACY_APP_ID), false);
  assert.equal(clientJs.includes(LEGACY_API_KEY), false);
  assert.equal(clientJs.includes(CANARY_SECRET), false);

  // Mixed flag fails Vite build closed
  const mixedViteBuild = spawnSync(
    process.execPath,
    [viteBin, 'build', '--outDir', path.join(tmpOutDir, 'mixed-client'), '--logLevel', 'error'],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        ...(makeValidSparkProductionEnv({ QUIZ_SPARK_PREVIEW: '1' }) as Record<string, string>)
      } as NodeJS.ProcessEnv,
      encoding: 'utf8'
    }
  );
  assert.notEqual(mixedViteBuild.status, 0);

  assert.equal(fs.readFileSync(BASELINE_CONFIG_PATH, 'utf8'), beforeConfig);
});
