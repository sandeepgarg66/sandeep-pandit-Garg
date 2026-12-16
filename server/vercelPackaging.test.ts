import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildServerBundle } from '../scripts/buildServer.mjs';

const execFileAsync = promisify(execFile);
const ROOT_DIR = path.resolve(import.meta.dirname, '..');

const EXCLUDED_BUILD_ONLY_PACKAGES = new Set([
  'tsx',
  'typescript',
  'vite',
  'esbuild',
  'eslint',
  'tailwindcss',
  'drizzle-kit',
  '@esbuild',
  '@vitejs',
  '@tailwindcss',
  '@firebase/eslint-plugin-security-rules',
  '@firebase/rules-unit-testing'
]);

function createIsolatedRuntimeNodeModules(targetNodeModulesDir: string): void {
  const sourceNodeModules = path.join(ROOT_DIR, 'node_modules');
  fs.mkdirSync(targetNodeModulesDir, { recursive: true });

  for (const entry of fs.readdirSync(sourceNodeModules, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;

    if (entry.name.startsWith('@')) {
      const scopeSrc = path.join(sourceNodeModules, entry.name);
      const scopeDst = path.join(targetNodeModulesDir, entry.name);
      fs.mkdirSync(scopeDst, { recursive: true });
      for (const scopedEntry of fs.readdirSync(scopeSrc, { withFileTypes: true })) {
        const pkgName = `${entry.name}/${scopedEntry.name}`;
        if (EXCLUDED_BUILD_ONLY_PACKAGES.has(entry.name) || EXCLUDED_BUILD_ONLY_PACKAGES.has(pkgName)) {
          continue;
        }
        fs.symlinkSync(path.join(scopeSrc, scopedEntry.name), path.join(scopeDst, scopedEntry.name));
      }
      continue;
    }

    if (EXCLUDED_BUILD_ONLY_PACKAGES.has(entry.name)) {
      continue;
    }
    fs.symlinkSync(path.join(sourceNodeModules, entry.name), path.join(targetNodeModulesDir, entry.name));
  }
}

test('Compiled Vercel ESM handlers run in an isolated deployment directory without tsx or TypeScript sources', async () => {
  await buildServerBundle();

  const bundlePath = path.join(ROOT_DIR, 'dist-server', 'apiApp.mjs');
  const bundleContent = fs.readFileSync(bundlePath, 'utf-8');
  assert.ok(!/from\s+["']\.\.?\/.*\.ts["']/.test(bundleContent), 'Bundle must not keep local .ts imports');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'narutoquiz-vercel-pkg-'));
  const isolatedTaskDir = path.join(tmpRoot, 'var-task');
  const emptyCwdDir = path.join(tmpRoot, 'empty-cwd');

  try {
    fs.mkdirSync(path.join(isolatedTaskDir, 'api'), { recursive: true });
    fs.mkdirSync(path.join(isolatedTaskDir, 'dist-server'), { recursive: true });
    fs.mkdirSync(emptyCwdDir, { recursive: true });

    fs.writeFileSync(
      path.join(isolatedTaskDir, 'package.json'),
      JSON.stringify({ name: 'vercel-isolated-test', private: true, type: 'module' }, null, 2)
    );
    fs.copyFileSync(
      path.join(ROOT_DIR, 'api', 'index.js'),
      path.join(isolatedTaskDir, 'api', 'index.js')
    );
    fs.copyFileSync(
      path.join(ROOT_DIR, 'api', '[...all].js'),
      path.join(isolatedTaskDir, 'api', '[...all].js')
    );
    fs.copyFileSync(bundlePath, path.join(isolatedTaskDir, 'dist-server', 'apiApp.mjs'));
    fs.copyFileSync(
      path.join(ROOT_DIR, 'firebase-applet-config.json'),
      path.join(isolatedTaskDir, 'firebase-applet-config.json')
    );
    createIsolatedRuntimeNodeModules(path.join(isolatedTaskDir, 'node_modules'));

    const runnerScript = path.join(tmpRoot, 'verify.mjs');
    fs.writeFileSync(
      runnerScript,
      `
import assert from 'node:assert/strict';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const catchAllMod = await import(pathToFileURL(${JSON.stringify(
        path.join(isolatedTaskDir, 'api', '[...all].js')
      )}).href);
const rootMod = await import(pathToFileURL(${JSON.stringify(
        path.join(isolatedTaskDir, 'api', 'index.js')
      )}).href);

const runChecks = async (handler, label) => {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = \`http://127.0.0.1:\${port}\`;

  try {
    const healthRes = await fetch(\`\${baseUrl}/api/health\`);
    assert.equal(healthRes.status, 200, \`\${label}: /api/health must return 200\`);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.adminSdkConfigured, false);
    assert.equal(healthJson.projectId, 'strange-world-2lkcn');
    assert.equal(
      healthJson.firestoreDatabaseId,
      'ai-studio-sandeeppanditgar-abad322c-f12b-43dc-8a17-314a7962941a'
    );

    const startRes = await fetch(\`\${baseUrl}/api/exams/test-123/start\`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    assert.equal(startRes.status, 401, \`\${label}: unauthorized /start must return 401\`);
    const startJson = await startRes.json();
    assert.match(String(startJson.error || ''), /unauthorized|token/i);

    const submitRes = await fetch(\`\${baseUrl}/api/exams/test-123/submit\`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers: {} })
    });
    assert.equal(submitRes.status, 401, \`\${label}: unauthorized /submit must return 401\`);

    const reviewRes = await fetch(\`\${baseUrl}/api/exams/test-123/review\`);
    assert.equal(reviewRes.status, 401, \`\${label}: unauthorized /review must return 401\`);

    const apiRootRes = await fetch(\`\${baseUrl}/api\`);
    assert.equal(apiRootRes.status, 404, \`\${label}: unmatched /api root must return JSON 404\`);
    const apiRootJson = await apiRootRes.json();
    assert.equal(apiRootJson.error, 'API route not found.');
  } finally {
    await new Promise((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
  }
};

await runChecks(catchAllMod.default, 'api/[...all].js');
await runChecks(rootMod.default, 'api/index.js');
console.log(JSON.stringify({ verified: true }));
`
    );

    const cleanEnv = {
      PATH: process.env.PATH || '',
      VERCEL: '1',
      VERCEL_ENV: 'preview',
      NODE_ENV: 'production'
    };

    const { stdout } = await execFileAsync(process.execPath, [runnerScript], {
      cwd: emptyCwdDir,
      env: cleanEnv
    });
    const parsed = JSON.parse(stdout.trim()) as { verified?: boolean };
    assert.equal(parsed.verified, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('vercel.json configures tracked JS handlers cleanly without overlapping .ts handlers or SPA /api collisions', () => {
  const apiDirFiles = fs.readdirSync(path.join(ROOT_DIR, 'api'));
  assert.deepEqual(apiDirFiles.sort(), ['[...all].js', 'index.js']);

  const vercelConfig = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf-8')) as {
    functions?: Record<string, { includeFiles?: string }>;
    rewrites?: Array<{ source?: string; destination?: string }>;
  };

  assert.equal(vercelConfig.functions?.['api/[...all].js']?.includeFiles, 'firebase-applet-config.json');
  assert.equal(vercelConfig.functions?.['api/index.js']?.includeFiles, 'firebase-applet-config.json');
  assert.equal(vercelConfig.functions?.['api/[...all].ts'], undefined);
  assert.equal(vercelConfig.functions?.['api/index.ts'], undefined);

  const spaRewrite = vercelConfig.rewrites?.find(r => r.destination === '/index.html');
  assert.ok(spaRewrite?.source, 'Expected SPA rewrite to /index.html');
  const rewritePattern = new RegExp(`^${spaRewrite.source}$`);
  assert.equal(rewritePattern.test('/'), true);
  assert.equal(rewritePattern.test('/new-tests'), true);
  assert.equal(rewritePattern.test('/practice'), true);
  assert.equal(rewritePattern.test('/api'), false);
  assert.equal(rewritePattern.test('/api/'), false);
  assert.equal(rewritePattern.test('/api/health'), false);
  assert.equal(rewritePattern.test('/assets/index.js'), false);
});
