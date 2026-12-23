import test from 'node:test';
import assert from 'node:assert/strict';
import type { ActiveExamTest } from '../types/quiz.ts';
import {
  SPARK_PROJECT_ID,
  buildExamSessionStorageKey,
  clearExamSession,
  initializeExamSession,
  isSparkProjectScope,
  persistExamSession,
  syncSessionWithServerMetadata,
  type ExamSessionProjectScope
} from './examService.ts';

const LEGACY_SCOPE: ExamSessionProjectScope = {
  projectId: 'strange-world-2lkcn',
  databaseId: 'legacy-named-db'
};

const SPARK_SCOPE: ExamSessionProjectScope = {
  projectId: SPARK_PROJECT_ID,
  databaseId: '(default)'
};

const SPARK_OTHER_DB_SCOPE: ExamSessionProjectScope = {
  projectId: SPARK_PROJECT_ID,
  databaseId: 'secondary-db'
};

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    }
  };
}

function makeTestFixture(id = 'exam-1'): ActiveExamTest {
  return {
    id,
    title: 'Isolation Test Paper',
    description: 'Offline isolation verification',
    category: 'Mock Test',
    subject: 'General Studies',
    topic: 'Polity',
    durationMinutes: 30,
    totalQuestions: 2,
    maxMarks: 4,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    createdBy: 'teacher-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    questions: [
      {
        id: 'q1',
        statement: 'Question 1',
        options: { A: '1', B: '2', C: '3', D: '4' },
        subject: 'Polity',
        topic: 'Rights',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'q2',
        statement: 'Question 2',
        options: { A: '1', B: '2', C: '3', D: '4' },
        subject: 'Polity',
        topic: 'Duties',
        difficulty: 'Medium',
        marks: 2
      }
    ]
  };
}

function withMemoryStorage(run: (storage: Storage) => void): void {
  const origStorage = (globalThis as { localStorage?: Storage }).localStorage;
  const mem = createMemoryStorage();
  (globalThis as { localStorage?: Storage }).localStorage = mem;
  try {
    run(mem);
  } finally {
    (globalThis as { localStorage?: Storage }).localStorage = origStorage;
  }
}

test('buildExamSessionStorageKey preserves legacy keys and creates disjoint Spark keys', () => {
  assert.equal(isSparkProjectScope(LEGACY_SCOPE), false);
  assert.equal(isSparkProjectScope(SPARK_SCOPE), true);
  assert.equal(isSparkProjectScope({ projectId: 'sanskar-x-narutoquiz-c7c13' }), false);

  const legacyKey = buildExamSessionStorageKey('exam-1', 'uid-1', LEGACY_SCOPE);
  const sparkKey = buildExamSessionStorageKey('exam-1', 'uid-1', SPARK_SCOPE);
  const otherDbKey = buildExamSessionStorageKey('exam-1', 'uid-1', SPARK_OTHER_DB_SCOPE);

  assert.equal(legacyKey, 'active_session_exam-1_uid-1');
  assert.ok(sparkKey.startsWith('active_session:sanskar-x-narutoquiz:'));
  assert.notEqual(sparkKey, legacyKey);
  assert.notEqual(sparkKey, otherDbKey);

  // Default active config in this repository is legacy, so default key stays untouched
  assert.equal(buildExamSessionStorageKey('exam-1', 'uid-1'), 'active_session_exam-1_uid-1');

  // Delimiter collision safety via encoding
  assert.notEqual(
    buildExamSessionStorageKey('a:b', 'c', SPARK_SCOPE),
    buildExamSessionStorageKey('a', 'b:c', SPARK_SCOPE)
  );
  assert.notEqual(
    buildExamSessionStorageKey('a', 'b', { projectId: SPARK_PROJECT_ID, databaseId: '(default)' }),
    buildExamSessionStorageKey('a', 'b', { projectId: SPARK_PROJECT_ID, databaseId: '(default):extra' })
  );
});

test('Spark isolates local drafts from legacy on the same origin with the exact same UID and testId (no fallback, no destructive clear)', () => {
  withMemoryStorage(storage => {
    const testFixture = makeTestFixture('shared-test-1');
    const startedAt = '2026-06-01T10:00:00.000Z';
    const deadlineMs = Date.now() + 30 * 60_000;
    const legacyKey = buildExamSessionStorageKey('shared-test-1', 'same-uid', LEGACY_SCOPE);
    const sparkKey = buildExamSessionStorageKey('shared-test-1', 'same-uid', SPARK_SCOPE);

    // Pre-existing legacy session on the same origin and same UID
    const legacyRaw = JSON.stringify({
      testId: 'shared-test-1',
      studentId: 'same-uid',
      startedAt,
      serverDeadlineMs: deadlineMs,
      answers: { q1: 'A', q2: 'C' },
      questionStates: { q1: 'answered', q2: 'answered' },
      currentQuestionIndex: 1,
      isSubmitted: false
    });
    storage.setItem(legacyKey, legacyRaw);

    // Spark demo init must NOT load legacy session
    const sparkInit = initializeExamSession(testFixture, 'same-uid', SPARK_SCOPE);
    assert.deepEqual(sparkInit.answers, {});
    assert.equal(sparkInit.currentQuestionIndex, 0);
    assert.equal(sparkInit.projectId, SPARK_PROJECT_ID);
    assert.equal(sparkInit.databaseId, '(default)');

    // Spark official sync must NOT fall back to legacy session even when startedAt & deadline match
    clearExamSession('shared-test-1', 'same-uid', SPARK_SCOPE);
    const sparkSynced = syncSessionWithServerMetadata(
      testFixture,
      'same-uid',
      {
        sessionId: 'shared-test-1_same-uid',
        testId: 'shared-test-1',
        studentId: 'same-uid',
        startedAt,
        serverDeadlineMs: deadlineMs
      },
      SPARK_SCOPE
    );
    assert.deepEqual(sparkSynced.answers, {});
    assert.equal(sparkSynced.currentQuestionIndex, 0);

    // Legacy record must be untouched after Spark init, sync, persist, and clear
    persistExamSession(
      'shared-test-1',
      'same-uid',
      {
        startedAt,
        serverDeadlineMs: deadlineMs,
        answers: { q1: 'D' },
        questionStates: { q1: 'answered', q2: 'not_visited' },
        currentQuestionIndex: 0
      },
      SPARK_SCOPE
    );
    assert.equal(storage.getItem(legacyKey), legacyRaw);

    const sparkReloaded = syncSessionWithServerMetadata(
      testFixture,
      'same-uid',
      {
        sessionId: 'shared-test-1_same-uid',
        testId: 'shared-test-1',
        studentId: 'same-uid',
        startedAt,
        serverDeadlineMs: deadlineMs
      },
      SPARK_SCOPE
    );
    assert.deepEqual(sparkReloaded.answers, { q1: 'D' });

    // Clearing Spark session must NOT delete legacy session
    clearExamSession('shared-test-1', 'same-uid', SPARK_SCOPE);
    assert.equal(storage.getItem(sparkKey), null);
    assert.equal(storage.getItem(legacyKey), legacyRaw);
  });
});

test('Spark separates database IDs and accounts across reload, logout simulation, and re-login', () => {
  withMemoryStorage(storage => {
    const testFixture = makeTestFixture('exam-reload');
    const startedAt = '2026-06-02T09:00:00.000Z';
    const deadlineMs = Date.now() + 25 * 60_000;

    // Account A saves a draft in Spark (default)
    persistExamSession(
      {
        testId: 'exam-reload',
        studentId: 'uid-a',
        startedAt,
        serverDeadlineMs: deadlineMs,
        answers: { q1: 'B', q2: 'E' },
        questionStates: { q1: 'answered', q2: 'answered_and_marked' },
        currentQuestionIndex: 1,
        isSubmitted: false
      },
      undefined,
      undefined,
      SPARK_SCOPE
    );

    // Account A logs in on a different database ID on the same project -> isolated
    const otherDbSync = syncSessionWithServerMetadata(
      testFixture,
      'uid-a',
      {
        sessionId: 'exam-reload_uid-a',
        testId: 'exam-reload',
        studentId: 'uid-a',
        startedAt,
        serverDeadlineMs: deadlineMs
      },
      SPARK_OTHER_DB_SCOPE
    );
    assert.deepEqual(otherDbSync.answers, {});

    // Account A logs out and Account B logs in on Spark (default) -> isolated
    const uidBSync = syncSessionWithServerMetadata(
      testFixture,
      'uid-b',
      {
        sessionId: 'exam-reload_uid-b',
        testId: 'exam-reload',
        studentId: 'uid-b',
        startedAt,
        serverDeadlineMs: deadlineMs
      },
      SPARK_SCOPE
    );
    assert.deepEqual(uidBSync.answers, {});

    // Account B saves own answers
    persistExamSession(
      'exam-reload',
      'uid-b',
      {
        startedAt,
        serverDeadlineMs: deadlineMs,
        answers: { q1: 'C' },
        questionStates: { q1: 'answered', q2: 'not_visited' },
        currentQuestionIndex: 0
      },
      SPARK_SCOPE
    );

    // Simulated reload: Account A re-syncs and gets only Account A's Spark answers
    const uidAReloaded = syncSessionWithServerMetadata(
      testFixture,
      'uid-a',
      {
        sessionId: 'exam-reload_uid-a',
        testId: 'exam-reload',
        studentId: 'uid-a',
        startedAt,
        serverDeadlineMs: deadlineMs
      },
      SPARK_SCOPE
    );
    assert.deepEqual(uidAReloaded.answers, { q1: 'B', q2: 'E' });
    assert.equal(uidAReloaded.currentQuestionIndex, 1);

    // Clearing Account A leaves Account B intact
    clearExamSession('exam-reload', 'uid-a', SPARK_SCOPE);
    const uidBStillIntact = syncSessionWithServerMetadata(
      testFixture,
      'uid-b',
      {
        sessionId: 'exam-reload_uid-b',
        testId: 'exam-reload',
        studentId: 'uid-b',
        startedAt,
        serverDeadlineMs: deadlineMs
      },
      SPARK_SCOPE
    );
    assert.deepEqual(uidBStillIntact.answers, { q1: 'C' });
    assert.ok(storage.getItem(buildExamSessionStorageKey('exam-reload', 'uid-b', SPARK_SCOPE)));
  });
});

test('Spark rejects untagged, wrong-project, wrong-database, wrong-testId, and wrong-UID payloads stored under its key', () => {
  withMemoryStorage(storage => {
    const testFixture = makeTestFixture('strict-test');
    const startedAt = '2026-06-03T08:00:00.000Z';
    const deadlineMs = Date.now() + 20 * 60_000;
    const sparkKey = buildExamSessionStorageKey('strict-test', 'uid-1', SPARK_SCOPE);

    const poisonedPayloads = [
      // Missing projectId & databaseId (legacy shape)
      {
        testId: 'strict-test',
        studentId: 'uid-1',
        startedAt,
        serverDeadlineMs: deadlineMs,
        answers: { q1: 'A' },
        questionStates: { q1: 'answered' },
        currentQuestionIndex: 1,
        isSubmitted: false
      },
      // Wrong projectId
      {
        projectId: 'strange-world-2lkcn',
        databaseId: '(default)',
        testId: 'strict-test',
        studentId: 'uid-1',
        startedAt,
        serverDeadlineMs: deadlineMs,
        answers: { q1: 'A' },
        questionStates: { q1: 'answered' },
        currentQuestionIndex: 1,
        isSubmitted: false
      },
      // Wrong databaseId
      {
        projectId: SPARK_PROJECT_ID,
        databaseId: 'other-db',
        testId: 'strict-test',
        studentId: 'uid-1',
        startedAt,
        serverDeadlineMs: deadlineMs,
        answers: { q1: 'A' },
        questionStates: { q1: 'answered' },
        currentQuestionIndex: 1,
        isSubmitted: false
      },
      // Wrong studentId
      {
        projectId: SPARK_PROJECT_ID,
        databaseId: '(default)',
        testId: 'strict-test',
        studentId: 'uid-other',
        startedAt,
        serverDeadlineMs: deadlineMs,
        answers: { q1: 'A' },
        questionStates: { q1: 'answered' },
        currentQuestionIndex: 1,
        isSubmitted: false
      },
      // Wrong testId
      {
        projectId: SPARK_PROJECT_ID,
        databaseId: '(default)',
        testId: 'other-test',
        studentId: 'uid-1',
        startedAt,
        serverDeadlineMs: deadlineMs,
        answers: { q1: 'A' },
        questionStates: { q1: 'answered' },
        currentQuestionIndex: 1,
        isSubmitted: false
      }
    ];

    for (const payload of poisonedPayloads) {
      storage.setItem(sparkKey, JSON.stringify(payload));
      const synced = syncSessionWithServerMetadata(
        testFixture,
        'uid-1',
        {
          sessionId: 'strict-test_uid-1',
          testId: 'strict-test',
          studentId: 'uid-1',
          startedAt,
          serverDeadlineMs: deadlineMs
        },
        SPARK_SCOPE
      );
      assert.deepEqual(synced.answers, {});
      assert.equal(synced.currentQuestionIndex, 0);

      // Partial persist must NOT merge poisoned legacy fields either
      storage.setItem(sparkKey, JSON.stringify(payload));
      persistExamSession('strict-test', 'uid-1', { currentQuestionIndex: 0 }, SPARK_SCOPE);
      const written = JSON.parse(storage.getItem(sparkKey) || '{}') as Record<string, unknown>;
      assert.deepEqual(written.answers, {});
      assert.equal(written.startedAt, '');
      assert.equal(written.serverDeadlineMs, 0);
      assert.equal(written.projectId, SPARK_PROJECT_ID);
      assert.equal(written.databaseId, '(default)');
    }
  });
});

test('Legacy project writes keep exact historical JSON shape without Spark metadata', () => {
  withMemoryStorage(storage => {
    const testFixture = makeTestFixture('legacy-shape');
    initializeExamSession(testFixture, 'uid-leg', LEGACY_SCOPE);
    const key = buildExamSessionStorageKey('legacy-shape', 'uid-leg', LEGACY_SCOPE);
    const written = JSON.parse(storage.getItem(key) || '{}') as Record<string, unknown>;

    assert.equal(key, 'active_session_legacy-shape_uid-leg');
    assert.equal('projectId' in written, false);
    assert.equal('databaseId' in written, false);
  });
});
