import test from 'node:test';
import assert from 'node:assert/strict';
import type { RoleStoreAdapter, VerifiedCallerToken } from './firebaseAdmin.ts';
import { executeGenerateQuestions, isGeminiQuestionGenerationEnabled } from './geminiQuestionService.ts';
import { RoleServiceHttpError } from './roleService.ts';
import type { UserAccount } from '../src/types/quiz.ts';

const callerToken: VerifiedCallerToken = {
  uid: 'admin-1',
  email: 'admin@example.com',
  emailVerified: true,
  name: 'Test Admin',
  claims: {}
};

function createAdminStore(): RoleStoreAdapter {
  const user = {
    uid: callerToken.uid,
    id: callerToken.uid,
    name: 'Test Admin',
    displayName: 'Test Admin',
    email: callerToken.email || '',
    role: 'admin',
    accountStatus: 'Active'
  } as UserAccount;

  return {
    mode: 'admin_sdk',
    customClaimsSupported: true,
    async getUser(uid) {
      return uid === user.uid ? user : null;
    },
    async listAllUsers() {
      return [user];
    },
    async getTeacherProfile() {
      return null;
    },
    async setCustomClaims() {
      return true;
    },
    async commitChanges() {}
  };
}

test('Gemini enable flag defaults off and accepts only a true value', () => {
  assert.equal(isGeminiQuestionGenerationEnabled(undefined), false);
  assert.equal(isGeminiQuestionGenerationEnabled('false'), false);
  assert.equal(isGeminiQuestionGenerationEnabled('yes'), false);
  assert.equal(isGeminiQuestionGenerationEnabled(' true '), true);
});

test('Gemini generation does not call the provider when the server flag is false', async () => {
  const originalFlag = process.env.GEMINI_QUESTION_GENERATION_ENABLED;
  process.env.GEMINI_QUESTION_GENERATION_ENABLED = 'false';
  let generationCalled = false;

  try {
    await assert.rejects(
      executeGenerateQuestions({
        callerToken,
        store: createAdminStore(),
        body: { subject: 'History', topic: 'Ancient India', count: 1 },
        generateFn: async () => {
          generationCalled = true;
          return '{"questions":[]}';
        }
      }),
      (error: unknown) => error instanceof RoleServiceHttpError && error.status === 503
    );
    assert.equal(generationCalled, false);
  } finally {
    if (originalFlag === undefined) {
      delete process.env.GEMINI_QUESTION_GENERATION_ENABLED;
    } else {
      process.env.GEMINI_QUESTION_GENERATION_ENABLED = originalFlag;
    }
  }
});
