import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDeterministicAttemptIdPure } from '../src/lib/testAnswerKeys.ts';
import { createApiApp } from './apiApp.ts';

async function withTestServer(fn: (baseUrl: string) => Promise<void>) {
  const app = createApiApp();
  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(err => (err ? reject(err) : resolve()));
    });
  }
}

test('GET /api/health returns ok status and non-secret project/database metadata without requiring secrets', async () => {
  await withTestServer(async baseUrl => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      ok?: boolean;
      service?: string;
      adminSdkConfigured?: boolean;
      projectId?: string;
      firestoreDatabaseId?: string;
    };
    assert.equal(body.ok, true);
    assert.equal(typeof body.service, 'string');
    assert.equal(typeof body.adminSdkConfigured, 'boolean');
    assert.equal(body.projectId, 'strange-world-2lkcn');
    assert.equal(
      body.firestoreDatabaseId,
      'ai-studio-sandeeppanditgar-abad322c-f12b-43dc-8a17-314a7962941a'
    );
  });
});

test('Authentication rejects internal cert-fetch failures with browser-safe 401 wording', async () => {
  const app = createApiApp({
    verifyIdToken: async () => {
      throw new Error('Failed to fetch Google Firebase public keys (503)');
    },
    createRoleStore: () => {
      throw new Error('should not be reached');
    },
    createExamStore: () => null,
    isAdminSdkConfigured: async () => false
  });
  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/exams/test-1/start`, {
      method: 'POST',
      headers: { Authorization: 'Bearer some-token' }
    });
    assert.equal(res.status, 401);
    const json = (await res.json()) as { error?: string };
    assert.doesNotMatch(json.error || '', /public keys|googleapis|firebase/i);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
  }
});

test('POST /api/contact rejects invalid JSON array and malformed form payloads with 400', async () => {
  await withTestServer(async baseUrl => {
    const arrRes = await fetch(`${baseUrl}/api/contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(['not-an-object'])
    });
    assert.equal(arrRes.status, 400);
    const arrJson = (await arrRes.json()) as { error?: string };
    assert.match(arrJson.error || '', /JSON object/i);

    const invalidRes = await fetch(`${baseUrl}/api/contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'A', email: 'bad-email', subject: 'hi', message: 'short' })
    });
    assert.equal(invalidRes.status, 400);
    const invalidJson = (await invalidRes.json()) as { error?: string };
    assert.ok(invalidJson.error && invalidJson.error.length > 0);
  });
});

test('Authenticated educator and admin API routes fail closed with 401 when token is missing or malformed', async () => {
  await withTestServer(async baseUrl => {
    const protectedEndpoints: Array<{ method: 'GET' | 'POST'; path: string }> = [
      { method: 'POST', path: '/api/ai/generate-questions' },
      { method: 'POST', path: '/api/questions/parse-file' },
      { method: 'GET', path: '/api/admin/users/auth-metadata' },
      { method: 'POST', path: '/api/admin/users/change-role' },
      { method: 'POST', path: '/api/admin/users/change-status' },
      { method: 'POST', path: '/api/admin/users/review-teacher-request' },
      { method: 'POST', path: '/api/admin/users/delete-account' },
      { method: 'POST', path: '/api/exams/test-1/start' },
      { method: 'POST', path: '/api/exams/test-1/submit' },
      { method: 'GET', path: '/api/exams/test-1/review' },
      { method: 'GET', path: '/api/exams/test-1/scorecard' }
    ];

    for (const ep of protectedEndpoints) {
      const missingRes = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: { 'Content-Type': 'application/json' },
        ...(ep.method === 'POST' ? { body: JSON.stringify({}) } : {})
      });
      assert.equal(missingRes.status, 401, `Expected 401 without token for ${ep.path}`);

      const forgedRes = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer forged.invalid.token'
        },
        ...(ep.method === 'POST' ? { body: JSON.stringify({}) } : {})
      });
      assert.equal(forgedRes.status, 401, `Expected 401 for malformed token on ${ep.path}`);
    }
  });
});

test('Unknown /api/* routes return JSON 404 instead of HTML', async () => {
  await withTestServer(async baseUrl => {
    const res = await fetch(`${baseUrl}/api/non-existent-route`);
    assert.equal(res.status, 404);
    const json = (await res.json()) as { error?: string };
    assert.match(json.error || '', /not found/i);
  });
});

test('vercel.json uses explicit per-depth API handlers without catch-all overlap and includes firebase-applet-config.json', async () => {
  const vercelPath = path.resolve(process.cwd(), 'vercel.json');
  const parsed = JSON.parse(fs.readFileSync(vercelPath, 'utf-8')) as {
    functions?: Record<string, { includeFiles?: string }>;
    rewrites?: Array<{ source: string; destination: string }>;
  };

  assert.equal(parsed.functions?.['api/index.js']?.includeFiles, 'firebase-applet-config.json');
  assert.equal(parsed.functions?.['api/[first].js']?.includeFiles, 'firebase-applet-config.json');
  assert.equal(parsed.functions?.['api/[first]/[second].js']?.includeFiles, 'firebase-applet-config.json');
  assert.equal(
    parsed.functions?.['api/[first]/[second]/[third].js']?.includeFiles,
    'firebase-applet-config.json'
  );
  assert.equal(parsed.functions?.['api/[...all].js'], undefined);
  assert.equal(parsed.functions?.['api/[...all].ts'], undefined);
  assert.equal(parsed.functions?.['api/index.ts'], undefined);
  assert.ok(Array.isArray(parsed.rewrites) && parsed.rewrites.length >= 1);

  const apiRewrite = parsed.rewrites.find(r => r.source.includes('/api'));
  assert.equal(apiRewrite, undefined);

  const spaRewrite = parsed.rewrites.find(r => r.destination === '/index.html');
  assert.ok(spaRewrite);
  const spaMatcher = new RegExp(`^${spaRewrite.source}$`);
  assert.equal(spaMatcher.test('/practice'), true);
  assert.equal(spaMatcher.test('/student/performance'), true);
  assert.equal(spaMatcher.test('/api'), false);
  assert.equal(spaMatcher.test('/api/health'), false);
  assert.equal(spaMatcher.test('/api/exams/test-1/start'), false);
  assert.equal(spaMatcher.test('/api/admin/users/change-role'), false);

  const bundlePath = path.resolve(process.cwd(), 'dist-server', 'apiApp.mjs');
  if (!fs.existsSync(bundlePath)) {
    const { buildServerBundle } = await import('../scripts/buildServer.mjs');
    await buildServerBundle();
  }

  const { default: depth1App } = await import('../api/[first].js');
  const { default: depth2App } = await import('../api/[first]/[second].js');
  const { default: depth3App } = await import('../api/[first]/[second]/[third].js');

  for (const [label, handler, run] of [
    [
      'api/[first].js',
      depth1App,
      async (base: string) => {
        const healthRes = await fetch(`${base}/api/health`);
        assert.equal(healthRes.status, 200);
        const contactBadRes = await fetch(`${base}/api/contact`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        });
        assert.equal(contactBadRes.status, 400);
      }
    ],
    [
      'api/[first]/[second].js',
      depth2App,
      async (base: string) => {
        const aiRes = await fetch(`${base}/api/ai/generate-questions`, { method: 'POST' });
        assert.equal(aiRes.status, 401);
        const parseRes = await fetch(`${base}/api/questions/parse-file`, { method: 'POST' });
        assert.equal(parseRes.status, 401);
      }
    ],
    [
      'api/[first]/[second]/[third].js',
      depth3App,
      async (base: string) => {
        const examStartRes = await fetch(`${base}/api/exams/test-200/start`, { method: 'POST' });
        assert.equal(examStartRes.status, 401);
        const examSubmitRes = await fetch(`${base}/api/exams/test-200/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        });
        assert.equal(examSubmitRes.status, 401);
        const examReviewRes = await fetch(`${base}/api/exams/test-200/review`);
        assert.equal(examReviewRes.status, 401);
        const examScorecardRes = await fetch(`${base}/api/exams/test-200/scorecard`);
        assert.equal(examScorecardRes.status, 401);
        const adminMetaRes = await fetch(`${base}/api/admin/users/auth-metadata`);
        assert.equal(adminMetaRes.status, 401);
      }
    ]
  ] as const) {
    const server = await new Promise<ReturnType<typeof handler.listen>>(resolve => {
      const s = handler.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as AddressInfo;
      await run(`http://127.0.0.1:${addr.port}`);
    } catch (err) {
      throw new Error(`${label} failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
    }
  }
});

test('GET /api/exams/:testId/scorecard enforces ownership and suspension via HTTP API', async () => {
  const examId = 'ended-exam-1';
  let ownerSuspended = false;
  const app = createApiApp({
    verifyIdToken: async idToken => {
      if (idToken === 'owner-token') return { uid: 'owner-1', email: 'owner@example.com' } as never;
      if (idToken === 'other-token') return { uid: 'other-2', email: 'other@example.com' } as never;
      throw new Error('bad token');
    },
    createRoleStore: () => ({} as never),
    isAdminSdkConfigured: async () => true,
    createExamStore: () => ({
      mode: 'admin_sdk',
      runTransaction: async fn =>
        fn({
          getUser: async uid =>
            uid === 'owner-1' && ownerSuspended
              ? ({ uid, accountStatus: 'Suspended', role: 'student' } as never)
              : ({ uid, accountStatus: 'Active', role: 'student' } as never),
          getTest: async () => null,
          getTestAnswerKeys: async () => null,
          getAttemptById: async attemptId =>
            attemptId === buildDeterministicAttemptIdPure(examId, 'owner-1')
              ? ({
                  id: attemptId,
                  testId: examId,
                  testTitle: 'Archived Exam',
                  category: 'Mock Test',
                  subject: 'Polity',
                  studentId: 'owner-1',
                  studentName: 'Owner',
                  answers: { q1: 'A' },
                  questionStates: { q1: 'answered' },
                  correctCount: 1,
                  wrongCount: 0,
                  unansweredCount: 0,
                  obtainedMarks: 2,
                  maxMarks: 2,
                  accuracy: 100,
                  timeTakenSeconds: 45,
                  startedAt: '2025-01-01T10:00:00.000Z',
                  submittedAt: '2025-01-01T10:00:45.000Z'
                } as never)
              : null,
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

  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${addr.port}`;

    const ownerRes = await fetch(`${base}/api/exams/${examId}/scorecard`, {
      headers: { Authorization: 'Bearer owner-token' }
    });
    assert.equal(ownerRes.status, 200);
    const ownerBody = (await ownerRes.json()) as { scorecard?: Record<string, unknown> };
    assert.equal(ownerBody.scorecard?.scoreOnly, true);
    assert.equal(ownerBody.scorecard?.obtainedMarks, 2);
    assert.equal(ownerBody.scorecard?.answers, undefined);

    const otherRes = await fetch(`${base}/api/exams/${examId}/scorecard`, {
      headers: { Authorization: 'Bearer other-token' }
    });
    assert.equal(otherRes.status, 403);

    ownerSuspended = true;
    const suspendedRes = await fetch(`${base}/api/exams/${examId}/scorecard`, {
      headers: { Authorization: 'Bearer owner-token' }
    });
    assert.equal(suspendedRes.status, 403);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
  }
});
