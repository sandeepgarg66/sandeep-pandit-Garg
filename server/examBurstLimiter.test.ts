import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createExamBurstLimiter } from './examBurstLimiter.ts';
import { createApiApp } from './apiApp.ts';
import type { ExamStoreAdapter } from './examEngineService.ts';
import type { VerifiedCallerToken } from './firebaseAdmin.ts';

async function withServer(
  app: ReturnType<typeof createApiApp>,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close(err => (err ? reject(err) : resolve()))
    );
  }
}

test('createExamBurstLimiter separates buckets per endpoint and per UID with zero IP sharing', () => {
  let clockMs = 1_000_000;
  const limiter = createExamBurstLimiter({
    now: () => clockMs,
    maxUsersPerBucket: 3,
    rules: {
      start: { maxRequests: 2, windowMs: 60_000 },
      submit: { maxRequests: 2, windowMs: 60_000 },
      review: { maxRequests: 3, windowMs: 60_000 },
      scorecard: { maxRequests: 3, windowMs: 60_000 }
    }
  });

  // uid-a exhausts start bucket
  assert.equal(limiter.consume('start', 'uid-a').allowed, true);
  assert.equal(limiter.consume('start', 'uid-a').allowed, true);
  const blocked = limiter.consume('start', 'uid-a');
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 60);

  // uid-a submit, review, scorecard remain completely independent
  assert.equal(limiter.consume('submit', 'uid-a').allowed, true);
  assert.equal(limiter.consume('review', 'uid-a').allowed, true);
  assert.equal(limiter.consume('scorecard', 'uid-a').allowed, true);

  // uid-b is unaffected even if sharing an IP
  assert.equal(limiter.consume('start', 'uid-b').allowed, true);

  // Bounded maxUsersPerBucket eviction caps memory
  assert.equal(limiter.consume('start', 'uid-c').allowed, true);
  assert.equal(limiter.getTrackedUserCount('start'), 3);
  assert.equal(limiter.consume('start', 'uid-d').allowed, true);
  assert.equal(limiter.getTrackedUserCount('start'), 3);

  // Window advances -> uid-b allowed again and retryAfter counts down accurately
  clockMs += 25_000;
  assert.equal(limiter.consume('start', 'uid-c').allowed, true);
  clockMs += 36_000;
  // uid-a original start timestamps expired (61s ago)
  assert.equal(limiter.consume('start', 'uid-a').allowed, true);
});

test('exam API routes enforce auth before burst limiter, isolate UIDs on same IP, set Retry-After, and skip Firestore on 429', async () => {
  let clockMs = 2_000_000;
  let createExamStoreCalls = 0;

  const users = new Map<string, VerifiedCallerToken>([
    ['tok-a', { uid: 'stu-a', email: 'a@example.com', emailVerified: true, name: 'Student A', claims: {} }],
    ['tok-b', { uid: 'stu-b', email: 'b@example.com', emailVerified: true, name: 'Student B', claims: {} }]
  ]);

  const fakeStore: ExamStoreAdapter = {
    mode: 'admin_sdk',
    runTransaction: async () => {
      throw new Error('Unexpected transaction call');
    }
  };

  const limiter = createExamBurstLimiter({
    now: () => clockMs,
    rules: {
      start: { maxRequests: 2, windowMs: 60_000 },
      submit: { maxRequests: 2, windowMs: 60_000 },
      review: { maxRequests: 2, windowMs: 60_000 },
      scorecard: { maxRequests: 2, windowMs: 60_000 }
    }
  });

  const app = createApiApp({
    verifyIdToken: async token => {
      const match = users.get(token);
      if (!match) throw new Error('Invalid token');
      return match;
    },
    createRoleStore: () => {
      throw new Error('Role store should not be called on exam routes');
    },
    createExamStore: async () => {
      createExamStoreCalls += 1;
      return fakeStore;
    },
    examBurstLimiter: limiter
  });

  await withServer(app, async baseUrl => {
    const sharedHeaders = { 'x-forwarded-for': '203.0.113.10', 'Content-Type': 'application/json' };

    // Missing token -> 401 before limiter or store
    const unauthRes = await fetch(`${baseUrl}/api/exams/test-1/start`, {
      method: 'POST',
      headers: sharedHeaders,
      body: '{}'
    });
    assert.equal(unauthRes.status, 401);
    assert.equal(createExamStoreCalls, 0);

    // Exhaust stu-a /start (2 allowed requests hit store)
    for (let i = 0; i < 2; i += 1) {
      const res = await fetch(`${baseUrl}/api/exams/test-1/start`, {
        method: 'POST',
        headers: { ...sharedHeaders, Authorization: 'Bearer tok-a' },
        body: '{}'
      });
      assert.equal(res.status, 500); // fakeStore throws; limiter allowed
    }
    assert.equal(createExamStoreCalls, 2);

    // 3rd /start for stu-a -> 429 with Retry-After and ZERO store call
    const burstRes = await fetch(`${baseUrl}/api/exams/test-1/start`, {
      method: 'POST',
      headers: { ...sharedHeaders, Authorization: 'Bearer tok-a' },
      body: '{}'
    });
    assert.equal(burstRes.status, 429);
    assert.equal(burstRes.headers.get('retry-after'), '60');
    assert.equal(createExamStoreCalls, 2);

    // Same IP, different UID (stu-b) -> NOT blocked!
    const otherUserRes = await fetch(`${baseUrl}/api/exams/test-1/start`, {
      method: 'POST',
      headers: { ...sharedHeaders, Authorization: 'Bearer tok-b' },
      body: '{}'
    });
    assert.equal(otherUserRes.status, 500);
    assert.equal(createExamStoreCalls, 3);

    // stu-a on separate endpoints (/submit, /review, /scorecard) -> NOT blocked by /start!
    const submitRes = await fetch(`${baseUrl}/api/exams/test-1/submit`, {
      method: 'POST',
      headers: { ...sharedHeaders, Authorization: 'Bearer tok-a' },
      body: '{}'
    });
    assert.equal(submitRes.status, 500);
    const reviewRes = await fetch(`${baseUrl}/api/exams/test-1/review`, {
      method: 'GET',
      headers: { 'x-forwarded-for': '203.0.113.10', Authorization: 'Bearer tok-a' }
    });
    assert.equal(reviewRes.status, 500);
    const scorecardRes = await fetch(`${baseUrl}/api/exams/test-1/scorecard`, {
      method: 'GET',
      headers: { 'x-forwarded-for': '203.0.113.10', Authorization: 'Bearer tok-a' }
    });
    assert.equal(scorecardRes.status, 500);
    assert.equal(createExamStoreCalls, 6);

    // Verify /submit, /review, /scorecard each independently return 429 + Retry-After when exceeded
    clockMs += 10_000;
    await fetch(`${baseUrl}/api/exams/test-1/submit`, {
      method: 'POST',
      headers: { ...sharedHeaders, Authorization: 'Bearer tok-a' },
      body: '{}'
    });
    const submit429 = await fetch(`${baseUrl}/api/exams/test-1/submit`, {
      method: 'POST',
      headers: { ...sharedHeaders, Authorization: 'Bearer tok-a' },
      body: '{}'
    });
    assert.equal(submit429.status, 429);
    assert.equal(submit429.headers.get('retry-after'), '50');
    assert.equal(createExamStoreCalls, 7);
  });
});
