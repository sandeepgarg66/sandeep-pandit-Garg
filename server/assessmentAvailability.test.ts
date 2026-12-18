import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiApp, type ApiAppDependencies } from './apiApp.ts';
import type { RoleStoreAdapter, VerifiedCallerToken } from './firebaseAdmin.ts';

/**
 * PHASE 22: ASSESSMENT AVAILABILITY & MISSING ADMIN SDK 503 REGRESSION TESTS
 * 
 * Verifies that when Google Cloud Starter Tier or production deployment runs without
 * administrative service account credentials:
 *   1. /api/health reports ok: true with adminSdkConfigured: false cleanly.
 *   2. Official exam endpoints (/start, /submit, /review, /scorecard) fail closed with HTTP 503
 *      and a safe, bilingual/clear user message without crashing the server or throwing uncaught exceptions.
 *   3. No internal secrets, credentials, or file paths leak to the client.
 *   4. Unauthenticated callers receive HTTP 401 before hitting exam store checks.
 *   5. Input validation, router limits, and 404 handlers remain active and unaffected.
 */

const MOCK_STUDENT_TOKEN = 'mock-valid-student-token';
const MOCK_STUDENT_UID = 'student-starter-tier-1';

function createMockDependencies(): {
  deps: ApiAppDependencies;
  getExamStoreCalls: () => number;
} {
  let examStoreCalls = 0;
  const mockRoleStore: RoleStoreAdapter = {
    mode: 'verified_token_rest',
    customClaimsSupported: false,
    async getUser(uid: string) {
      return {
        uid,
        id: uid,
        name: 'Candidate One',
        displayName: 'Candidate One',
        email: 'student1@example.com',
        role: 'student',
        accountStatus: 'Active',
        teacherApprovalStatus: 'None',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      };
    },
    async listAllUsers() {
      return [];
    },
    async getTeacherProfile() {
      return null;
    },
    async setCustomClaims() {
      return false;
    },
    async commitChanges() {
      throw new Error('Unexpected role store mutation during exam availability test.');
    }
  };

  return {
    getExamStoreCalls: () => examStoreCalls,
    deps: {
      isAdminSdkConfigured: async () => false,
      createExamStore: () => {
        examStoreCalls++;
        return null;
      },
      verifyIdToken: async (idToken: string): Promise<VerifiedCallerToken> => {
        if (idToken === MOCK_STUDENT_TOKEN) {
          return {
            uid: MOCK_STUDENT_UID,
            email: 'student1@example.com',
            emailVerified: true,
            name: 'Candidate One',
            claims: { role: 'student' }
          };
        }
        throw new Error('Unauthorized: Invalid or expired sign-in token.');
      },
      createRoleStore: () => mockRoleStore
    }
  };
}

async function withAvailabilityTestServer(
  deps: ApiAppDependencies,
  fn: (baseUrl: string) => Promise<void>
) {
  const app = createApiApp(deps);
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

test('GET /api/health accurately reports adminSdkConfigured: false when service account credentials are absent', async () => {
  const { deps } = createMockDependencies();
  await withAvailabilityTestServer(deps, async baseUrl => {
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
    assert.equal(body.adminSdkConfigured, false, 'Health check must report adminSdkConfigured: false');
    assert.ok(typeof body.service === 'string' && body.service.length > 0);
    assert.ok(typeof body.projectId === 'string' && body.projectId.length > 0);
    assert.ok(typeof body.firestoreDatabaseId === 'string' && body.firestoreDatabaseId.length > 0);
  });
});

test('Official exam endpoints fail closed with HTTP 503 and safe message when admin SDK is unconfigured', async () => {
  const { deps, getExamStoreCalls } = createMockDependencies();
  await withAvailabilityTestServer(deps, async baseUrl => {
    const testId = 'official-mock-test-1';
    const authHeaders = {
      Authorization: `Bearer ${MOCK_STUDENT_TOKEN}`,
      'Content-Type': 'application/json'
    };

    // 1. POST /api/exams/:testId/start -> 503
    const startRes = await fetch(`${baseUrl}/api/exams/${testId}/start`, {
      method: 'POST',
      headers: authHeaders
    });
    assert.equal(startRes.status, 503, 'Exam start must return 503 when admin exam store is null');
    const startJson = (await startRes.json()) as { error?: string };
    assert.match(
      startJson.error || '',
      /Official examination service is temporarily unavailable/i,
      'Must return user-friendly availability message'
    );
    assert.doesNotMatch(startJson.error || '', /firebase|credential|secret|stack|eval/i);

    // 2. POST /api/exams/:testId/submit -> 503
    const submitRes = await fetch(`${baseUrl}/api/exams/${testId}/submit`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ answers: {}, questionStates: {}, startedAt: new Date().toISOString() })
    });
    assert.equal(submitRes.status, 503, 'Exam submit must return 503 when admin exam store is null');
    const submitJson = (await submitRes.json()) as { error?: string };
    assert.match(submitJson.error || '', /temporarily unavailable/i);
    assert.doesNotMatch(submitJson.error || '', /firebase|credential|secret|stack|eval/i);

    // 3. GET /api/exams/:testId/review -> 503
    const reviewRes = await fetch(`${baseUrl}/api/exams/${testId}/review`, {
      method: 'GET',
      headers: authHeaders
    });
    assert.equal(reviewRes.status, 503, 'Exam review must return 503 when admin exam store is null');
    const reviewJson = (await reviewRes.json()) as { error?: string };
    assert.match(reviewJson.error || '', /temporarily unavailable/i);
    assert.doesNotMatch(reviewJson.error || '', /firebase|credential|secret|stack|eval/i);

    // 4. GET /api/exams/:testId/scorecard -> 503
    const scoreRes = await fetch(`${baseUrl}/api/exams/${testId}/scorecard`, {
      method: 'GET',
      headers: authHeaders
    });
    assert.equal(scoreRes.status, 503, 'Exam scorecard must return 503 when admin exam store is null');
    const scoreJson = (await scoreRes.json()) as { error?: string };
    assert.match(scoreJson.error || '', /temporarily unavailable/i);
    assert.doesNotMatch(scoreJson.error || '', /firebase|credential|secret|stack|eval/i);

    assert.equal(getExamStoreCalls(), 4);
  });
});

test('Official exam endpoints reject unauthenticated and invalid-token requests with HTTP 401 before hitting exam store checks', async () => {
  const { deps, getExamStoreCalls } = createMockDependencies();
  await withAvailabilityTestServer(deps, async baseUrl => {
    const testId = 'official-mock-test-1';

    const unauthRes = await fetch(`${baseUrl}/api/exams/${testId}/start`, {
      method: 'POST'
    });
    assert.equal(unauthRes.status, 401, 'Unauthenticated call must be rejected with 401');
    const unauthJson = (await unauthRes.json()) as { error?: string };
    assert.match(unauthJson.error || '', /Missing Bearer Firebase ID token/i);

    const invalidRes = await fetch(`${baseUrl}/api/exams/${testId}/start`, {
      method: 'POST',
      headers: { Authorization: 'Bearer invalid-token' }
    });
    assert.equal(invalidRes.status, 401, 'Invalid token call must be rejected with 401');
    const invalidJson = (await invalidRes.json()) as { error?: string };
    assert.match(invalidJson.error || '', /Your sign-in session has expired/i);

    assert.equal(getExamStoreCalls(), 0);
  });
});

test('Request parsing, form validation, and routing remain active and unaffected when admin SDK is unconfigured', async () => {
  const { deps } = createMockDependencies();
  await withAvailabilityTestServer(deps, async baseUrl => {
    // 1. Array request body is rejected with 400
    const badJsonRes = await fetch(`${baseUrl}/api/contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(['invalid-array'])
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonBody = (await badJsonRes.json()) as { error?: string };
    assert.match(badJsonBody.error || '', /JSON object/i);

    // 2. Empty / invalid contact form is rejected with 400 validation error
    const invalidFormRes = await fetch(`${baseUrl}/api/contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: '' })
    });
    assert.equal(invalidFormRes.status, 400);
    const invalidFormBody = (await invalidFormRes.json()) as { error?: string };
    assert.ok(invalidFormBody.error && invalidFormBody.error.length > 0);

    // 3. Unregistered API route returns 404
    const notFoundRes = await fetch(`${baseUrl}/api/non-existent-endpoint`);
    assert.equal(notFoundRes.status, 404);
  });
});
