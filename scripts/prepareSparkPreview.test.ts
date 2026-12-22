import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CONFIG_FILE_NAME,
  EXPECTED_AUTH_DOMAIN,
  EXPECTED_BRANCH_REF,
  EXPECTED_DATABASE_ID,
  EXPECTED_PROJECT_ID,
  EXPECTED_VERCEL_PROJECT_ID,
  assertNotInsideGitWorktree,
  prepareSparkPreview,
  prepareSparkPreviewIfRequested
} from './prepareSparkPreview.mjs';

const SCRIPT_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'prepareSparkPreview.mjs');

const SYNTHETIC_SENDER_ID = '123456789012';
const SYNTHETIC_APP_ID = `1:${SYNTHETIC_SENDER_ID}:web:0123456789abcdef012345`;
const SYNTHETIC_API_KEY = ['AIza', '0'.repeat(35)].join('');
const SENTINEL_SECRET = 'CANARY_SECRET_TOKEN_SHOULD_NEVER_APPEAR_987654';

function makeValidWebConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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

function makeValidEnv(
  config: unknown = makeValidWebConfig(),
  envOverrides: Record<string, string | undefined> = {}
): Record<string, string | undefined> {
  return {
    VERCEL: '1',
    VERCEL_ENV: 'preview',
    VERCEL_GIT_COMMIT_REF: EXPECTED_BRANCH_REF,
    VERCEL_PROJECT_ID: EXPECTED_VERCEL_PROJECT_ID,
    QUIZ_SPARK_PREVIEW: '1',
    SPARK_GCP_PROJECT_NUMBER: SYNTHETIC_SENDER_ID,
    SPARK_WEB_CONFIG_JSON: typeof config === 'string' ? config : JSON.stringify(config),
    ...envOverrides
  };
}

function makeBaselineFixtureConfig() {
  return JSON.stringify(
    {
      projectId: 'strange-world-2lkcn',
      appId: '1:999999999999:web:abcdef0123456789abcdef',
      apiKey: ['AIza', '1'.repeat(35)].join(''),
      authDomain: 'strange-world-2lkcn.firebaseapp.com',
      firestoreDatabaseId: 'ai-studio-sandeeppanditgar-abad322c-f12b-43dc-8a17-314a7962941a',
      storageBucket: 'strange-world-2lkcn.firebasestorage.app',
      messagingSenderId: '999999999999',
      measurementId: '',
      oAuthClientId: '',
      recaptchaSiteKey: ''
    },
    null,
    2
  );
}

function createTempDir(t: test.TestContext, prefix = 'spark-preview-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function assertNoTempFiles(dir: string) {
  const leftovers = fs
    .readdirSync(dir)
    .filter(name => name.startsWith('.firebase-applet-config.spark.'));
  assert.deepEqual(leftovers, []);
}

test('creates sanitized config with (default) database when none exists', t => {
  const dir = createTempDir(t);
  const result = prepareSparkPreview({ targetDir: dir, env: makeValidEnv() });

  assert.equal(result.projectId, EXPECTED_PROJECT_ID);
  assert.equal(result.firestoreDatabaseId, EXPECTED_DATABASE_ID);

  const written = JSON.parse(fs.readFileSync(path.join(dir, CONFIG_FILE_NAME), 'utf8'));
  assert.deepEqual(written, {
    projectId: EXPECTED_PROJECT_ID,
    appId: SYNTHETIC_APP_ID,
    apiKey: SYNTHETIC_API_KEY,
    authDomain: EXPECTED_AUTH_DOMAIN,
    firestoreDatabaseId: '(default)',
    messagingSenderId: SYNTHETIC_SENDER_ID,
    storageBucket: `${EXPECTED_PROJECT_ID}.firebasestorage.app`
  });
  assertNoTempFiles(dir);
});

test('accepts appspot.com storageBucket and allows omitting storageBucket', t => {
  const dirA = createTempDir(t);
  prepareSparkPreview({
    targetDir: dirA,
    env: makeValidEnv(makeValidWebConfig({ storageBucket: `${EXPECTED_PROJECT_ID}.appspot.com` }))
  });
  const writtenA = JSON.parse(fs.readFileSync(path.join(dirA, CONFIG_FILE_NAME), 'utf8'));
  assert.equal(writtenA.storageBucket, `${EXPECTED_PROJECT_ID}.appspot.com`);

  const dirB = createTempDir(t);
  const withoutBucket = makeValidWebConfig();
  delete withoutBucket.storageBucket;
  prepareSparkPreview({ targetDir: dirB, env: makeValidEnv(withoutBucket) });
  const writtenB = JSON.parse(fs.readFileSync(path.join(dirB, CONFIG_FILE_NAME), 'utf8'));
  assert.equal(Object.prototype.hasOwnProperty.call(writtenB, 'storageBucket'), false);
  assert.equal(writtenB.firestoreDatabaseId, '(default)');
});

test('replaces known baseline Starter config and is idempotent on prepared Spark config', t => {
  const dir = createTempDir(t);
  const configPath = path.join(dir, CONFIG_FILE_NAME);
  fs.writeFileSync(configPath, makeBaselineFixtureConfig(), 'utf8');

  prepareSparkPreview({ targetDir: dir, env: makeValidEnv() });
  const firstOutput = fs.readFileSync(configPath, 'utf8');
  const firstParsed = JSON.parse(firstOutput);
  assert.equal(firstParsed.projectId, EXPECTED_PROJECT_ID);
  assert.equal(firstParsed.firestoreDatabaseId, '(default)');
  assert.equal(Object.prototype.hasOwnProperty.call(firstParsed, 'oAuthClientId'), false);

  prepareSparkPreview({ targetDir: dir, env: makeValidEnv() });
  assert.equal(fs.readFileSync(configPath, 'utf8'), firstOutput);
  assertNoTempFiles(dir);
});

test('rejects missing or non-preview environment gates and leaves original untouched', t => {
  const dir = createTempDir(t);
  const configPath = path.join(dir, CONFIG_FILE_NAME);
  const baseline = makeBaselineFixtureConfig();
  fs.writeFileSync(configPath, baseline, 'utf8');

  const cases: Array<Record<string, string | undefined>> = [
    { VERCEL: undefined },
    { VERCEL: '0' },
    { VERCEL: 'true' },
    { VERCEL: '1 ' },
    { VERCEL_ENV: undefined },
    { VERCEL_ENV: 'production' },
    { VERCEL_ENV: 'development' },
    { VERCEL_GIT_COMMIT_REF: undefined },
    { VERCEL_GIT_COMMIT_REF: 'main' },
    { VERCEL_GIT_COMMIT_REF: 'codex/spark-exam-preview-2' },
    { VERCEL_PROJECT_ID: undefined },
    { VERCEL_PROJECT_ID: 'prj_wrong_project_id' },
    { VERCEL_PROJECT_ID: ` ${EXPECTED_VERCEL_PROJECT_ID}` },
    { QUIZ_SPARK_PREVIEW: undefined },
    { QUIZ_SPARK_PREVIEW: '0' },
    { QUIZ_SPARK_PREVIEW: 'true' },
    { SPARK_GCP_PROJECT_NUMBER: undefined },
    { SPARK_GCP_PROJECT_NUMBER: '999999999999' },
    { SPARK_GCP_PROJECT_NUMBER: 'non-numeric' },
    { SPARK_GCP_PROJECT_NUMBER: `0${SYNTHETIC_SENDER_ID}` },
    { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' },
    { FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' },
    { FIREBASE_EMULATOR_HUB: '127.0.0.1:4400' },
    { FIREBASE_STORAGE_EMULATOR_HOST: '127.0.0.1:9199' },
    { GOOGLE_APPLICATION_CREDENTIALS: '/tmp/key.json' },
    { FIREBASE_SERVICE_ACCOUNT_JSON: '{}' },
    { FIREBASE_PRIVATE_KEY: SENTINEL_SECRET },
    { GOOGLE_IMPERSONATE_SERVICE_ACCOUNT: 'other@example.com' },
    { FIREBASE_CONFIG: '{}' },
    { FIRESTORE_API_ENDPOINT: 'https://evil.example' },
    { STS_ENDPOINT: 'https://evil.example' },
    { IAM_CREDENTIALS_ENDPOINT: 'https://evil.example' },
    { GOOGLE_CLOUD_UNIVERSE_DOMAIN: 'example.com' },
    { GCLOUD_PROJECT: 'strange-world-2lkcn' },
    { GOOGLE_CLOUD_PROJECT: 'sanskar-x-narutoquiz-c7c13' },
    { FIREBASE_PROJECT_ID: 'wrong-project' },
    { FIRESTORE_DATABASE_ID: 'named-db' },
    { FIREBASE_DATABASE_ID: 'named-db' },
    { SPARK_WEB_CONFIG_JSON: undefined },
    { SPARK_WEB_CONFIG_JSON: '   ' }
  ];

  for (const override of cases) {
    assert.throws(
      () => prepareSparkPreview({ targetDir: dir, env: makeValidEnv(makeValidWebConfig(), override) }),
      err => {
        const message = err instanceof Error ? err.message : String(err);
        assert.equal(message.includes(SENTINEL_SECRET), false);
        return true;
      }
    );
    assert.equal(fs.readFileSync(configPath, 'utf8'), baseline);
    assertNoTempFiles(dir);
  }
});

test('rejects invalid, secret-bearing, mismatched, duplicate-key, and unexpected web configs', t => {
  const dir = createTempDir(t);
  const configPath = path.join(dir, CONFIG_FILE_NAME);
  const baseline = makeBaselineFixtureConfig();
  fs.writeFileSync(configPath, baseline, 'utf8');

  const invalidRawConfigs: string[] = [
    `{"projectId":"${SENTINEL_SECRET}"`,
    '[]',
    'null',
    '"string"',
    '{}',
    // Duplicate key and unicode-escaped duplicate key
    JSON.stringify(makeValidWebConfig()).replace(
      '}',
      `,"projectId":"${EXPECTED_PROJECT_ID}"}`
    ),
    `{"projectId":"wrong","\\u0070rojectId":"${EXPECTED_PROJECT_ID}","authDomain":"${EXPECTED_AUTH_DOMAIN}","apiKey":"${SYNTHETIC_API_KEY}","messagingSenderId":"${SYNTHETIC_SENDER_ID}","appId":"${SYNTHETIC_APP_ID}"}`,
    // Prototype pollution keys
    `{"__proto__":"${SENTINEL_SECRET}","projectId":"${EXPECTED_PROJECT_ID}","authDomain":"${EXPECTED_AUTH_DOMAIN}","apiKey":"${SYNTHETIC_API_KEY}","messagingSenderId":"${SYNTHETIC_SENDER_ID}","appId":"${SYNTHETIC_APP_ID}"}`,
    // Oversized payload
    JSON.stringify(makeValidWebConfig({ extra: 'x'.repeat(20_000) })),
    // Wrong project IDs including lookalike -c7c13
    JSON.stringify(makeValidWebConfig({ projectId: 'sanskar-x-narutoquiz-c7c13' })),
    JSON.stringify(makeValidWebConfig({ projectId: 'strange-world-2lkcn' })),
    JSON.stringify(makeValidWebConfig({ projectId: ` ${EXPECTED_PROJECT_ID}` })),
    // Wrong authDomain
    JSON.stringify(makeValidWebConfig({ authDomain: 'sanskar-x-narutoquiz-c7c13.firebaseapp.com' })),
    JSON.stringify(makeValidWebConfig({ authDomain: 'sanskar-x-narutoquiz.web.app' })),
    JSON.stringify(makeValidWebConfig({ authDomain: `https://${EXPECTED_AUTH_DOMAIN}` })),
    // Invalid API keys
    JSON.stringify(makeValidWebConfig({ apiKey: SENTINEL_SECRET })),
    JSON.stringify(makeValidWebConfig({ apiKey: 'AIzaShort' })),
    JSON.stringify(makeValidWebConfig({ apiKey: '' })),
    // Invalid sender ID and appId mismatches
    JSON.stringify(makeValidWebConfig({ messagingSenderId: 'abc123456789' })),
    JSON.stringify(makeValidWebConfig({ messagingSenderId: '12345' })),
    JSON.stringify(makeValidWebConfig({ appId: `1:999999999999:web:0123456789abcdef012345` })),
    JSON.stringify(makeValidWebConfig({ appId: `1:${SYNTHETIC_SENDER_ID}:android:0123456789abcdef012345` })),
    JSON.stringify(makeValidWebConfig({ appId: `1:${SYNTHETIC_SENDER_ID}:ios:0123456789abcdef012345` })),
    // Invalid storageBucket
    JSON.stringify(makeValidWebConfig({ storageBucket: '' })),
    JSON.stringify(makeValidWebConfig({ storageBucket: 'sanskar-x-narutoquiz-c7c13.firebasestorage.app' })),
    JSON.stringify(makeValidWebConfig({ storageBucket: `gs://${EXPECTED_PROJECT_ID}.firebasestorage.app` })),
    // Unexpected public fields, named DB, emulator settings, credentials, private keys
    JSON.stringify(makeValidWebConfig({ measurementId: 'G-TEST12345' })),
    JSON.stringify(makeValidWebConfig({ oAuthClientId: '123.apps.googleusercontent.com' })),
    JSON.stringify(makeValidWebConfig({ databaseURL: 'https://sanskar-x-narutoquiz.firebaseio.com' })),
    JSON.stringify(makeValidWebConfig({ firestoreDatabaseId: 'custom-named-db' })),
    JSON.stringify(makeValidWebConfig({ firestoreDatabaseId: '(default)' })),
    JSON.stringify(makeValidWebConfig({ databaseId: '(default)' })),
    JSON.stringify(makeValidWebConfig({ type: 'service_account' })),
    JSON.stringify(makeValidWebConfig({ private_key: SENTINEL_SECRET })),
    JSON.stringify(makeValidWebConfig({ client_email: 'svc@sanskar-x-narutoquiz.iam.gserviceaccount.com' })),
    JSON.stringify(makeValidWebConfig({ emulator: 'true' })),
    JSON.stringify(makeValidWebConfig({ firestoreEmulatorHost: '127.0.0.1:8080' })),
    // Non-string values / nested objects
    JSON.stringify(makeValidWebConfig({ storageBucket: null })),
    JSON.stringify(makeValidWebConfig({ messagingSenderId: 123456789012 })),
    JSON.stringify(makeValidWebConfig({ extra: { nested: SENTINEL_SECRET } })),
    // Missing required fields
    JSON.stringify({ ...makeValidWebConfig(), apiKey: undefined }),
    JSON.stringify({ ...makeValidWebConfig(), appId: undefined }),
    JSON.stringify({ ...makeValidWebConfig(), messagingSenderId: undefined }),
    JSON.stringify({ ...makeValidWebConfig(), authDomain: undefined }),
    JSON.stringify({ ...makeValidWebConfig(), projectId: undefined })
  ];

  for (const rawConfig of invalidRawConfigs) {
    assert.throws(
      () => prepareSparkPreview({ targetDir: dir, env: makeValidEnv(rawConfig) }),
      err => {
        const message = err instanceof Error ? err.message : String(err);
        assert.equal(message.includes(SENTINEL_SECRET), false);
        assert.equal(message.includes(SYNTHETIC_API_KEY), false);
        return true;
      }
    );
    assert.equal(fs.readFileSync(configPath, 'utf8'), baseline);
    assertNoTempFiles(dir);
  }
});

test('refuses to run inside a git repo, linked git worktree, or symlinked .git', t => {
  // .git directory directly in target
  const repoDir = createTempDir(t);
  fs.mkdirSync(path.join(repoDir, '.git'));
  assert.throws(
    () => prepareSparkPreview({ targetDir: repoDir, env: makeValidEnv() }),
    /git worktree/i
  );
  assert.equal(fs.existsSync(path.join(repoDir, CONFIG_FILE_NAME)), false);

  // .git directory in ancestor
  const parentRepo = createTempDir(t);
  fs.mkdirSync(path.join(parentRepo, '.git'));
  const childDir = path.join(parentRepo, 'nested', 'checkout');
  fs.mkdirSync(childDir, { recursive: true });
  assert.throws(
    () => prepareSparkPreview({ targetDir: childDir, env: makeValidEnv() }),
    /git worktree/i
  );
  assert.equal(fs.existsSync(path.join(childDir, CONFIG_FILE_NAME)), false);

  // linked worktree .git file
  const worktreeDir = createTempDir(t);
  fs.writeFileSync(path.join(worktreeDir, '.git'), 'gitdir: /tmp/example-git-dir\n', 'utf8');
  assert.throws(
    () => prepareSparkPreview({ targetDir: worktreeDir, env: makeValidEnv() }),
    /git worktree/i
  );

  // symlinked .git (use directory junction on Windows to avoid requiring elevated symlink privileges)
  const outsideTarget = createTempDir(t);
  const symGitDir = createTempDir(t);
  fs.symlinkSync(
    outsideTarget,
    path.join(symGitDir, '.git'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  assert.throws(
    () => prepareSparkPreview({ targetDir: symGitDir, env: makeValidEnv() }),
    /git worktree/i
  );
});

test('refuses to overwrite unknown existing configs', t => {
  const unknownPayloads = [
    JSON.stringify({
      projectId: 'other-user-project',
      authDomain: 'other-user-project.firebaseapp.com',
      firestoreDatabaseId: '(default)'
    }),
    JSON.stringify({
      projectId: EXPECTED_PROJECT_ID,
      authDomain: EXPECTED_AUTH_DOMAIN,
      firestoreDatabaseId: 'custom-named-db'
    }),
    JSON.stringify({
      ...makeValidWebConfig(),
      firestoreDatabaseId: '(default)',
      private_key: SENTINEL_SECRET
    }),
    '{not-valid-json'
  ];

  for (const payload of unknownPayloads) {
    const dir = createTempDir(t);
    const configPath = path.join(dir, CONFIG_FILE_NAME);
    fs.writeFileSync(configPath, payload, 'utf8');

    assert.throws(
      () => prepareSparkPreview({ targetDir: dir, env: makeValidEnv() }),
      err => {
        const message = err instanceof Error ? err.message : String(err);
        assert.equal(message.includes(SENTINEL_SECRET), false);
        return /unrecognized/i.test(message);
      }
    );
    assert.equal(fs.readFileSync(configPath, 'utf8'), payload);
    assertNoTempFiles(dir);
  }
});

test('blocks symlinked target dir, symlinked config, hard-linked config, and directory config', t => {
  const outsideDir = createTempDir(t);
  const outsideFile = path.join(outsideDir, 'protected.json');
  const protectedContent = '{"projectId":"protected"}\n';
  fs.writeFileSync(outsideFile, protectedContent, 'utf8');

  // Symlinked target directory (use directory junction on Windows)
  const linkParent = createTempDir(t);
  const linkedTarget = path.join(linkParent, 'linked-checkout');
  fs.symlinkSync(
    outsideDir,
    linkedTarget,
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  assert.throws(
    () => prepareSparkPreview({ targetDir: linkedTarget, env: makeValidEnv() }),
    /symlinked target/i
  );

  // Symlinked config file (junctions are directory-only on Windows, so handle unavailable file-symlink EPERM explicitly)
  const symConfigDir = createTempDir(t);
  let fileSymlinkCreated = false;
  try {
    fs.symlinkSync(outsideFile, path.join(symConfigDir, CONFIG_FILE_NAME), 'file');
    fileSymlinkCreated = true;
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined;
    if (process.platform === 'win32' && code === 'EPERM') {
      t.diagnostic(
        'Skipped file-symlink assertion on Windows: unprivileged file symlink creation returned EPERM.'
      );
    } else {
      throw err;
    }
  }
  if (fileSymlinkCreated) {
    assert.throws(
      () => prepareSparkPreview({ targetDir: symConfigDir, env: makeValidEnv() }),
      /symlinked/i
    );
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), protectedContent);
  }

  // Hard-linked config file
  const hardLinkDir = createTempDir(t);
  fs.linkSync(outsideFile, path.join(hardLinkDir, CONFIG_FILE_NAME));
  assert.throws(
    () => prepareSparkPreview({ targetDir: hardLinkDir, env: makeValidEnv() }),
    /hard-linked/i
  );
  assert.equal(fs.readFileSync(outsideFile, 'utf8'), protectedContent);

  // Directory named firebase-applet-config.json
  const dirConfigRoot = createTempDir(t);
  fs.mkdirSync(path.join(dirConfigRoot, CONFIG_FILE_NAME));
  assert.throws(
    () => prepareSparkPreview({ targetDir: dirConfigRoot, env: makeValidEnv() }),
    /non-file/i
  );
});

test('CLI --build is a strict no-op without Spark signals, fails closed on partial signals, and no-args CLI stays fail-closed', t => {
  // Normal build with zero Spark signals: programmatic helper and CLI --build succeed without writing
  const dir = createTempDir(t);
  const configPath = path.join(dir, CONFIG_FILE_NAME);
  const baseline = makeBaselineFixtureConfig();
  fs.writeFileSync(configPath, baseline, 'utf8');

  const noopResult = prepareSparkPreviewIfRequested({
    targetDir: dir,
    env: { VERCEL: '1', VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'main' }
  });
  assert.deepEqual(noopResult, { mode: 'noop' });
  assert.equal(fs.readFileSync(configPath, 'utf8'), baseline);

  const cliBuildNoop = spawnSync(process.execPath, [SCRIPT_PATH, '--build'], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      VERCEL: '1',
      VERCEL_ENV: 'production',
      VERCEL_GIT_COMMIT_REF: 'main'
    }
  });
  assert.equal(cliBuildNoop.status, 0);
  assert.equal(cliBuildNoop.stdout, '');

  // Any single non-empty Spark signal requires full validated opt-in
  const partialSignalEnvs: Array<Record<string, string | undefined>> = [
    { QUIZ_SPARK_PREVIEW: '1' },
    { QUIZ_SPARK_PREVIEW: '0' },
    { QUIZ_SPARK_PREVIEW: ' ' },
    { SPARK_WEB_CONFIG_JSON: SENTINEL_SECRET },
    { SPARK_GCP_PROJECT_NUMBER: SYNTHETIC_SENDER_ID }
  ];
  for (const partialEnv of partialSignalEnvs) {
    assert.throws(() =>
      prepareSparkPreviewIfRequested({
        targetDir: dir,
        env: { VERCEL: '1', VERCEL_ENV: 'preview', ...partialEnv }
      })
    );
    assert.equal(fs.readFileSync(configPath, 'utf8'), baseline);

    const cliBuildPartial = spawnSync(process.execPath, [SCRIPT_PATH, '--build'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...partialEnv }
    });
    assert.notEqual(cliBuildPartial.status, 0);
    assert.equal((cliBuildPartial.stdout + cliBuildPartial.stderr).includes(SENTINEL_SECRET), false);
  }

  // No-args CLI never acts as a no-op even when zero Spark signals are set
  const runNoArgsEmpty = spawnSync(process.execPath, [SCRIPT_PATH], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH }
  });
  assert.notEqual(runNoArgsEmpty.status, 0);

  // Unknown flags / path arguments are always rejected without leaking secrets
  const runWithArg = spawnSync(process.execPath, [SCRIPT_PATH, '/tmp/should-be-rejected'], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      ...makeValidEnv(makeValidWebConfig({ apiKey: SENTINEL_SECRET }))
    }
  });
  assert.notEqual(runWithArg.status, 0);
  assert.equal((runWithArg.stdout + runWithArg.stderr).includes(SENTINEL_SECRET), false);
});

test('dry-run git worktree guard allows ONLY validated Linux /vercel/pathN root with plain .git dir and no repo ancestors', () => {
  const validEnv = makeValidEnv();
  const makeFakeLstat = (entries: Record<string, { dir?: boolean; symlink?: boolean }>) => {
    return (filePath: string) => {
      const entry = entries[filePath];
      if (!entry) {
        const err = Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        throw err;
      }
      return {
        isDirectory: () => Boolean(entry.dir),
        isSymbolicLink: () => Boolean(entry.symlink)
      };
    };
  };

  // Allowed: exact /vercel/path0 on Linux with matching realpath, valid gates, plain .git dir at root, no ancestors
  assert.doesNotThrow(() =>
    assertNotInsideGitWorktree({
      resolvedTarget: '/vercel/path0',
      realTargetDir: '/vercel/path0',
      env: validEnv,
      platform: 'linux',
      lstatSync: makeFakeLstat({ '/vercel/path0/.git': { dir: true } })
    })
  );

  // Allowed: numeric suffix /vercel/path12 with no .git at all
  assert.doesNotThrow(() =>
    assertNotInsideGitWorktree({
      resolvedTarget: '/vercel/path12',
      realTargetDir: '/vercel/path12',
      env: validEnv,
      platform: 'linux',
      lstatSync: makeFakeLstat({ '/vercel/path12/.git': { dir: true } })
    })
  );

  // Rejected cases
  const rejectedCases: Array<{
    name: string;
    resolvedTarget: string;
    realTargetDir: string;
    env: Record<string, string | undefined>;
    platform: NodeJS.Platform;
    entries: Record<string, { dir?: boolean; symlink?: boolean }>;
  }> = [
    {
      name: 'non-linux platform',
      resolvedTarget: '/vercel/path0',
      realTargetDir: '/vercel/path0',
      env: validEnv,
      platform: 'darwin',
      entries: { '/vercel/path0/.git': { dir: true } }
    },
    {
      name: 'mismatched realpath',
      resolvedTarget: '/vercel/path0',
      realTargetDir: '/tmp/real-path0',
      env: validEnv,
      platform: 'linux',
      entries: { '/tmp/real-path0/.git': { dir: true } }
    },
    {
      name: 'subdirectory inside /vercel/path0',
      resolvedTarget: '/vercel/path0/sub',
      realTargetDir: '/vercel/path0/sub',
      env: validEnv,
      platform: 'linux',
      entries: { '/vercel/path0/sub/.git': { dir: true } }
    },
    {
      name: 'non-numeric /vercel/path name',
      resolvedTarget: '/vercel/path0-copy',
      realTargetDir: '/vercel/path0-copy',
      env: validEnv,
      platform: 'linux',
      entries: { '/vercel/path0-copy/.git': { dir: true } }
    },
    {
      name: '.git file (linked worktree) at /vercel/path0',
      resolvedTarget: '/vercel/path0',
      realTargetDir: '/vercel/path0',
      env: validEnv,
      platform: 'linux',
      entries: { '/vercel/path0/.git': { dir: false } }
    },
    {
      name: 'symlinked .git at /vercel/path0',
      resolvedTarget: '/vercel/path0',
      realTargetDir: '/vercel/path0',
      env: validEnv,
      platform: 'linux',
      entries: { '/vercel/path0/.git': { dir: true, symlink: true } }
    },
    {
      name: 'ancestor /vercel/.git exists',
      resolvedTarget: '/vercel/path0',
      realTargetDir: '/vercel/path0',
      env: validEnv,
      platform: 'linux',
      entries: { '/vercel/path0/.git': { dir: true }, '/vercel/.git': { dir: true } }
    },
    {
      name: 'ancestor /.git exists',
      resolvedTarget: '/vercel/path0',
      realTargetDir: '/vercel/path0',
      env: validEnv,
      platform: 'linux',
      entries: { '/.git': { dir: true } }
    },
    {
      name: 'missing VERCEL_PROJECT_ID gate',
      resolvedTarget: '/vercel/path0',
      realTargetDir: '/vercel/path0',
      env: makeValidEnv(makeValidWebConfig(), { VERCEL_PROJECT_ID: undefined }),
      platform: 'linux',
      entries: { '/vercel/path0/.git': { dir: true } }
    }
  ];

  for (const tc of rejectedCases) {
    assert.throws(
      () =>
        assertNotInsideGitWorktree({
          resolvedTarget: tc.resolvedTarget,
          realTargetDir: tc.realTargetDir,
          env: tc.env,
          platform: tc.platform,
          lstatSync: makeFakeLstat(tc.entries)
        }),
      /git worktree/i,
      `Expected git worktree rejection for: ${tc.name}`
    );
  }
});
