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
  prepareSparkPreview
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
    QUIZ_SPARK_PREVIEW: '1',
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
    { QUIZ_SPARK_PREVIEW: undefined },
    { QUIZ_SPARK_PREVIEW: '0' },
    { QUIZ_SPARK_PREVIEW: 'true' },
    { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' },
    { FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' },
    { FIREBASE_EMULATOR_HUB: '127.0.0.1:4400' },
    { FIREBASE_STORAGE_EMULATOR_HOST: '127.0.0.1:9199' },
    { GCLOUD_PROJECT: 'strange-world-2lkcn' },
    { GOOGLE_CLOUD_PROJECT: 'sanskar-x-narutoquiz-c7c13' },
    { FIREBASE_PROJECT_ID: 'wrong-project' },
    { FIRESTORE_DATABASE_ID: 'named-db' },
    { FIREBASE_DATABASE_ID: 'named-db' },
    { SPARK_WEB_CONFIG_JSON: undefined },
    { SPARK_WEB_CONFIG_JSON: '   ' }
  ];

  for (const override of cases) {
    assert.throws(() => prepareSparkPreview({ targetDir: dir, env: makeValidEnv(makeValidWebConfig(), override) }));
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

test('CLI fails closed without leaking env values when invoked without preview opt-in or with args', () => {
  const runNoOptIn = spawnSync(process.execPath, [SCRIPT_PATH], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      VERCEL: '1',
      VERCEL_ENV: 'production',
      VERCEL_GIT_COMMIT_REF: 'main',
      QUIZ_SPARK_PREVIEW: '0',
      SPARK_WEB_CONFIG_JSON: SENTINEL_SECRET
    }
  });
  assert.notEqual(runNoOptIn.status, 0);
  assert.equal((runNoOptIn.stdout + runNoOptIn.stderr).includes(SENTINEL_SECRET), false);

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
