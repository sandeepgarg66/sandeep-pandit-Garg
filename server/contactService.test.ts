import test from 'node:test';
import assert from 'node:assert/strict';
import { executeSubmitContactMessage } from './contactService.ts';

test('executeSubmitContactMessage rejects invalid form data with 400 status', async () => {
  await assert.rejects(
    () =>
      executeSubmitContactMessage({
        body: {
          fullName: 'X',
          email: 'bad-email',
          subject: 'Hi',
          message: 'Too short'
        }
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal((err as { status?: number }).status, 400);
      return true;
    }
  );
});

test('executeSubmitContactMessage persists validated message via Admin SDK callback', async () => {
  let savedRecord: Record<string, unknown> | null = null;
  const result = await executeSubmitContactMessage({
    body: {
      fullName: 'Aarav Verma',
      email: 'aarav@example.com',
      subject: 'Question Review Request',
      message: 'Please review question number 12 in the Indian Polity mock test.'
    },
    persistViaAdminSdk: async record => {
      savedRecord = { ...record };
    }
  });

  assert.equal(result.success, true);
  assert.equal(result.deliveryChannel, 'firestore_admin');
  assert.ok(result.ticketId.startsWith('contact-'));
  assert.ok(savedRecord);
  assert.equal((savedRecord as Record<string, unknown>).fullName, 'Aarav Verma');
  assert.equal((savedRecord as Record<string, unknown>).status, 'New');
});

test('executeSubmitContactMessage rejects invalid webhook protocols cleanly with 502', async () => {
  await assert.rejects(
    () =>
      executeSubmitContactMessage({
        body: {
          fullName: 'Aarav Verma',
          email: 'aarav@example.com',
          subject: 'Webhook Protocol Test',
          message: 'Testing non-http webhook URL validation behavior.'
        },
        webhookUrl: 'ftp://example.com/hook'
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal((err as { status?: number }).status, 502);
      return true;
    }
  );
});

test('executeSubmitContactMessage returns 503 without exposing env var names when unauthenticated fallback has no backend channel', async () => {
  await assert.rejects(
    () =>
      executeSubmitContactMessage({
        body: {
          fullName: 'Aarav Verma',
          email: 'aarav@example.com',
          subject: 'No Backend Channel Test',
          message: 'Testing clean 503 when Admin SDK and webhook are absent.'
        }
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal((err as { status?: number }).status, 503);
      assert.equal(/FIREBASE_SERVICE_ACCOUNT_JSON|CONTACT_WEBHOOK_URL/.test(err.message), false);
      return true;
    }
  );
});
