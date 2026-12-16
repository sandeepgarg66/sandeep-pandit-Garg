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

test('Compiled Vercel ESM depth handlers run in isolated deployment dir, avoid jwks/jose on health, cover nested routes, and load auth cleanly', async () => {
  await buildServerBundle();

  const bundlePath = path.join(ROOT_DIR, 'dist-server', 'apiApp.mjs');
  const bundleContent = fs.readFileSync(bundlePath, 'utf-8');
  assert.ok(!/from\s+["']\.\.?\/.*\.ts["']/.test(bundleContent), 'Bundle must not keep local .ts imports');
  assert.equal(
    /import\s+[^'"]*["']firebase-admin\/auth["']/.test(bundleContent),
    false,
    'firebase-admin/auth must be lazily imported, never eager top-level static import'
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'narutoquiz-vercel-pkg-'));
  const isolatedTaskDir = path.join(tmpRoot, 'var-task');
  const emptyCwdDir = path.join(tmpRoot, 'empty-cwd');

  try {
    fs.mkdirSync(path.join(isolatedTaskDir, 'api', '[first]', '[second]'), { recursive: true });
    fs.mkdirSync(path.join(isolatedTaskDir, 'dist-server'), { recursive: true });
    fs.mkdirSync(emptyCwdDir, { recursive: true });

    fs.writeFileSync(
      path.join(isolatedTaskDir, 'package.json'),
      JSON.stringify(
        {
          name: 'vercel-isolated-test',
          private: true,
          type: 'module',
          engines: { node: '24.x' }
        },
        null,
        2
      )
    );

    const handlerRelPaths = [
      'api/index.js',
      'api/[first].js',
      'api/[first]/[second].js',
      'api/[first]/[second]/[third].js'
    ];
    for (const rel of handlerRelPaths) {
      fs.copyFileSync(path.join(ROOT_DIR, rel), path.join(isolatedTaskDir, rel));
    }
    fs.copyFileSync(bundlePath, path.join(isolatedTaskDir, 'dist-server', 'apiApp.mjs'));
    fs.copyFileSync(
      path.join(ROOT_DIR, 'firebase-applet-config.json'),
      path.join(isolatedTaskDir, 'firebase-applet-config.json')
    );
    createIsolatedRuntimeNodeModules(path.join(isolatedTaskDir, 'node_modules'));

    const runnerScript = path.join(isolatedTaskDir, 'verify.mjs');
    fs.writeFileSync(
      runnerScript,
      `
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

const req = createRequire(import.meta.url);

const rootMod = await import('./api/index.js');
const depth1Mod = await import('./api/[first].js');
const depth2Mod = await import('./api/[first]/[second].js');
const depth3Mod = await import('./api/[first]/[second]/[third].js');

const handlers = {
  depth0: rootMod.default,
  depth1: depth1Mod.default,
  depth2: depth2Mod.default,
  depth3: depth3Mod.default
};

const servers = {};
const urls = {};
try {
  for (const [k, h] of Object.entries(handlers)) {
    const srv = http.createServer(h);
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    servers[k] = srv;
    urls[k] = \`http://127.0.0.1:\${srv.address().port}\`;
  }

  // Depth 0: /api -> JSON 404
  const apiRootRes = await fetch(\`\${urls.depth0}/api\`);
  assert.equal(apiRootRes.status, 404);
  const apiRootJson = await apiRootRes.json();
  assert.equal(apiRootJson.error, 'API route not found.');

  // Depth 1: /api/health (even with Vercel dynamic query param) -> 200 and zero jwks-rsa/jose loaded
  const healthRes = await fetch(\`\${urls.depth1}/api/health?first=health\`);
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.adminSdkConfigured, false);
  assert.equal(healthJson.projectId, 'strange-world-2lkcn');
  assert.equal(
    healthJson.firestoreDatabaseId,
    'ai-studio-sandeeppanditgar-abad322c-f12b-43dc-8a17-314a7962941a'
  );

  const loadedBeforeAuth = Object.keys(req.cache).filter(k => /jwks-rsa|jose/.test(k));
  assert.deepEqual(loadedBeforeAuth, [], 'GET /api/health must not eagerly load jwks-rsa or jose');

  const contactBadRes = await fetch(\`\${urls.depth1}/api/contact?first=contact\`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  assert.equal(contactBadRes.status, 400);

  // Depth 2: /api/ai/generate-questions & /api/questions/parse-file -> 401
  const aiGenRes = await fetch(\`\${urls.depth2}/api/ai/generate-questions?first=ai&second=generate-questions\`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  assert.equal(aiGenRes.status, 401);

  const parseFileRes = await fetch(\`\${urls.depth2}/api/questions/parse-file?first=questions&second=parse-file\`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  assert.equal(parseFileRes.status, 401);

  // Depth 3: /api/exams/:testId/* & /api/admin/users/* -> 401
  const startRes = await fetch(\`\${urls.depth3}/api/exams/test-123/start?first=exams&second=test-123&third=start\`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  assert.equal(startRes.status, 401);

  const submitRes = await fetch(\`\${urls.depth3}/api/exams/test-123/submit?first=exams&second=test-123&third=submit\`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ answers: {} })
  });
  assert.equal(submitRes.status, 401);

  const reviewRes = await fetch(\`\${urls.depth3}/api/exams/test-123/review?first=exams&second=test-123&third=review\`);
  assert.equal(reviewRes.status, 401);

  const adminMetaRes = await fetch(\`\${urls.depth3}/api/admin/users/auth-metadata?first=admin&second=users&third=auth-metadata\`);
  assert.equal(adminMetaRes.status, 401);

  const adminRoleRes = await fetch(\`\${urls.depth3}/api/admin/users/change-role?first=admin&second=users&third=change-role\`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  assert.equal(adminRoleRes.status, 401);

  // Also test real firebase-admin/auth loading in isolated runtime without private credentials/data
  const bundleMod = await import('./dist-server/apiApp.mjs');
  assert.equal(typeof bundleMod.createApiApp, 'function');
  const authMod = await import('firebase-admin/auth');
  assert.equal(typeof authMod.getAuth, 'function');

  console.log(JSON.stringify({ verified: true, loadedBeforeAuthCount: loadedBeforeAuth.length }));
} finally {
  for (const srv of Object.values(servers)) {
    await new Promise((resolve, reject) => srv.close(err => (err ? reject(err) : resolve())));
  }
}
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
    const parsed = JSON.parse(stdout.trim()) as { verified?: boolean; loadedBeforeAuthCount?: number };
    assert.equal(parsed.verified, true);
    assert.equal(parsed.loadedBeforeAuthCount, 0);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('package.json engines and vercel.json match explicit non-overlapping per-depth API handlers and preserve /practice SPA rewrite', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8')) as {
    engines?: { node?: string };
  };
  assert.equal(pkg.engines?.node, '24.x');

  const collectJsFiles = (dir: string, prefix = ''): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        out.push(...collectJsFiles(path.join(dir, entry.name), rel));
      } else {
        out.push(rel);
      }
    }
    return out;
  };

  const apiFiles = collectJsFiles(path.join(ROOT_DIR, 'api')).sort();
  assert.deepEqual(apiFiles, [
    '[first].js',
    '[first]/[second].js',
    '[first]/[second]/[third].js',
    'index.js'
  ]);

  const vercelConfig = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf-8')) as {
    functions?: Record<string, { includeFiles?: string }>;
    rewrites?: Array<{ source?: string; destination?: string }>;
  };

  assert.equal(vercelConfig.functions?.['api/index.js']?.includeFiles, 'firebase-applet-config.json');
  assert.equal(vercelConfig.functions?.['api/[first].js']?.includeFiles, 'firebase-applet-config.json');
  assert.equal(
    vercelConfig.functions?.['api/[first]/[second].js']?.includeFiles,
    'firebase-applet-config.json'
  );
  assert.equal(
    vercelConfig.functions?.['api/[first]/[second]/[third].js']?.includeFiles,
    'firebase-applet-config.json'
  );
  assert.equal(vercelConfig.functions?.['api/[...all].js'], undefined);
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
  assert.equal(rewritePattern.test('/api/exams/test-123/review'), false);
  assert.equal(rewritePattern.test('/api/admin/users/auth-metadata'), false);
  assert.equal(rewritePattern.test('/assets/index.js'), false);
});
