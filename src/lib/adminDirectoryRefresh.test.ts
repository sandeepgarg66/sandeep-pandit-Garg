import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isActiveAdminSession,
  isAdminDirectoryRefreshValid,
  runGuardedAdminDirectoryRefresh,
  shouldRunPostMutationAdminRefresh,
  type AdminDirectoryRuntimeState,
  type AdminDirectoryStagedResult,
  type AuthMetadataRecord
} from './adminDirectoryRefresh.ts';
import type {
  AdminAuditLog,
  LeaderboardEntryDoc,
  NotificationAnnouncement,
  PlatformSettings,
  TeacherProfile,
  TestAttempt,
  UserAccount
} from '../types/quiz.ts';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface FakeStudent {
  id: string;
  name: string;
  rank: number;
}

const baseSettings = {
  siteName: 'Test Platform'
} as unknown as PlatformSettings;

function makeUser(id: string, role: UserAccount['role'] = 'student'): UserAccount {
  return {
    id,
    name: `User ${id}`,
    email: `${id}@example.com`,
    role,
    status: 'Active'
  } as unknown as UserAccount;
}

function makeTeacher(id: string): TeacherProfile {
  return {
    id,
    userId: id,
    name: `Teacher ${id}`,
    status: 'Approved'
  } as unknown as TeacherProfile;
}

function makeAttempt(id: string, studentId: string): TestAttempt {
  return {
    id,
    studentId,
    score: 10
  } as unknown as TestAttempt;
}

function makeLog(id: string): AdminAuditLog {
  return {
    id,
    action: 'TEST_ACTION'
  } as unknown as AdminAuditLog;
}

function makeNotif(id: string): NotificationAnnouncement {
  return {
    id,
    title: `Notice ${id}`
  } as unknown as NotificationAnnouncement;
}

function makeLbDoc(studentId: string, points: number): LeaderboardEntryDoc {
  return {
    studentId,
    dailyPoints: points,
    weeklyPoints: points,
    totalPoints: points
  } as unknown as LeaderboardEntryDoc;
}

function createHarness(initial?: Partial<AdminDirectoryRuntimeState>) {
  const state: AdminDirectoryRuntimeState = {
    authEpoch: 1,
    currentUid: 'admin-a',
    verifiedRole: 'admin',
    accountStatus: 'Active',
    activeRefreshId: 0,
    ...initial
  };

  const published: AdminDirectoryStagedResult<FakeStudent>[] = [];
  const counts = {
    fetchUsers: 0,
    fetchTeachers: 0,
    fetchAuditLogs: 0,
    fetchNotifications: 0,
    fetchAttempts: 0,
    fetchLeaderboardDocs: 0,
    loadAuthMetadata: 0,
    computeLeaderboards: 0,
    fetchStudents: 0
  };

  let fallbackAttempts: TestAttempt[] = [];
  let fallbackLeaderboardDocs: LeaderboardEntryDoc[] = [];

  return {
    state,
    published,
    counts,
    setFallbackAttempts(next: TestAttempt[]) {
      fallbackAttempts = next;
    },
    setFallbackLeaderboardDocs(next: LeaderboardEntryDoc[]) {
      fallbackLeaderboardDocs = next;
    },
    beginRefresh() {
      state.activeRefreshId += 1;
      return state.activeRefreshId;
    },
    getRuntimeState(): AdminDirectoryRuntimeState {
      return { ...state };
    },
    baseParams() {
      return {
        getRuntimeState: () => ({ ...state }),
        beginRefresh: () => {
          state.activeRefreshId += 1;
          return state.activeRefreshId;
        },
        getFallbackAttempts: () => fallbackAttempts,
        getFallbackLeaderboardDocs: () => fallbackLeaderboardDocs,
        getPlatformSettings: () => baseSettings,
        publish: (staged: AdminDirectoryStagedResult<FakeStudent>) => {
          published.push(staged);
        }
      };
    }
  };
}

test('successful active admin refresh stages all results and publishes once atomically', async () => {
  const harness = createHarness({
    authEpoch: 2,
    currentUid: 'admin-1',
    verifiedRole: 'admin',
    accountStatus: 'Active'
  });

  const users = [makeUser('u1')];
  const teachers = [makeTeacher('t1')];
  const logs = [makeLog('l1')];
  const notifs = [makeNotif('n1')];
  const attempts = [makeAttempt('a1', 's1')];
  const lbDocs = [makeLbDoc('s1', 120)];
  const authMetadata: AuthMetadataRecord = {
    u1: { lastSignInTime: '2026-12-01T00:00:00Z', creationTime: '2026-01-01T00:00:00Z' }
  };

  const capturedStudentArgs: {
    value?: {
      attempts: TestAttempt[];
      rankByStudentId: Record<string, { globalRank: number; dailyPoints: number; weeklyPoints: number }>;
      leaderboardDocs: LeaderboardEntryDoc[];
    };
  } = {};

  const outcome = await runGuardedAdminDirectoryRefresh<FakeStudent>({
    ...harness.baseParams(),
    loadAuthMetadata: async () => {
      harness.counts.loadAuthMetadata += 1;
      return { adminSdkConfigured: true, metadata: authMetadata };
    },
    fetchUsers: async () => {
      harness.counts.fetchUsers += 1;
      return users;
    },
    fetchTeachers: async () => {
      harness.counts.fetchTeachers += 1;
      return teachers;
    },
    fetchAuditLogs: async () => {
      harness.counts.fetchAuditLogs += 1;
      return logs;
    },
    fetchNotifications: async () => {
      harness.counts.fetchNotifications += 1;
      return notifs;
    },
    fetchAttempts: async () => {
      harness.counts.fetchAttempts += 1;
      return attempts;
    },
    fetchLeaderboardDocs: async () => {
      harness.counts.fetchLeaderboardDocs += 1;
      return lbDocs;
    },
    computeLeaderboards: (docs) => {
      harness.counts.computeLeaderboards += 1;
      assert.deepEqual(docs, lbDocs);
      return {
        daily: [],
        weekly: [],
        global: [],
        rankByStudentId: {
          s1: { globalRank: 1, dailyPoints: 120, weeklyPoints: 120 }
        }
      };
    },
    fetchStudents: async (args) => {
      harness.counts.fetchStudents += 1;
      capturedStudentArgs.value = args;
      assert.equal(harness.published.length, 0, 'must not publish before fetchStudents finishes');
      return [{ id: 's1', name: 'Student One', rank: args.rankByStudentId.s1.globalRank }];
    }
  });

  assert.deepEqual(outcome, { status: 'published', refreshId: 1 });
  assert.deepEqual(harness.counts, {
    fetchUsers: 1,
    fetchTeachers: 1,
    fetchAuditLogs: 1,
    fetchNotifications: 1,
    fetchAttempts: 1,
    fetchLeaderboardDocs: 1,
    loadAuthMetadata: 1,
    computeLeaderboards: 1,
    fetchStudents: 1
  });
  assert.ok(capturedStudentArgs.value);
  assert.deepEqual(capturedStudentArgs.value.attempts, attempts);
  assert.deepEqual(capturedStudentArgs.value.leaderboardDocs, lbDocs);
  assert.equal(capturedStudentArgs.value.rankByStudentId.s1.globalRank, 1);

  assert.equal(harness.published.length, 1);
  assert.deepEqual(harness.published[0], {
    users,
    teachers,
    students: [{ id: 's1', name: 'Student One', rank: 1 }],
    attempts,
    auditLogs: logs,
    notifications: notifs,
    leaderboardDocs: lbDocs,
    rankByStudentId: { s1: { globalRank: 1, dailyPoints: 120, weeklyPoints: 120 } },
    adminSdkConfigured: true,
    authMetadata
  });
});

test('active verified root owner with null accountStatus can still refresh and preserves fallback data on optional fetcher errors', async () => {
  const harness = createHarness({
    authEpoch: 1,
    currentUid: 'root-owner',
    verifiedRole: 'admin',
    accountStatus: null
  });
  const fallbackAttempts = [makeAttempt('fallback-a1', 's9')];
  const fallbackDocs = [makeLbDoc('s9', 50)];
  harness.setFallbackAttempts(fallbackAttempts);
  harness.setFallbackLeaderboardDocs(fallbackDocs);

  const outcome = await runGuardedAdminDirectoryRefresh<FakeStudent>({
    ...harness.baseParams(),
    loadAuthMetadata: async () => {
      throw new Error('admin sdk offline');
    },
    fetchUsers: async () => [makeUser('root-owner', 'admin')],
    fetchTeachers: async () => [],
    fetchAuditLogs: async () => [],
    fetchNotifications: async () => null,
    fetchAttempts: async () => {
      throw new Error('attempts temporarily unavailable');
    },
    fetchLeaderboardDocs: async () => {
      throw new Error('leaderboards temporarily unavailable');
    },
    computeLeaderboards: (docs) => {
      const rankByStudentId: Record<string, { globalRank: number; dailyPoints: number; weeklyPoints: number }> =
        docs.length === 1 ? { s9: { globalRank: 3, dailyPoints: 50, weeklyPoints: 50 } } : {};
      return {
        daily: [],
        weekly: [],
        global: [],
        rankByStudentId
      };
    },
    fetchStudents: async ({ attempts, leaderboardDocs, rankByStudentId }) => {
      assert.deepEqual(attempts, fallbackAttempts);
      assert.deepEqual(leaderboardDocs, fallbackDocs);
      return [{ id: 's9', name: 'Fallback Student', rank: rankByStudentId.s9.globalRank }];
    }
  });

  assert.deepEqual(outcome, { status: 'published', refreshId: 1 });
  assert.equal(harness.published.length, 1);
  assert.deepEqual(harness.published[0].attempts, fallbackAttempts);
  assert.deepEqual(harness.published[0].leaderboardDocs, fallbackDocs);
  assert.equal(harness.published[0].adminSdkConfigured, false);
  assert.deepEqual(harness.published[0].authMetadata, {});
  assert.equal(harness.published[0].notifications, null);
});

test('unauthorized, suspended, and signed-out callers skip immediately with zero reads', async () => {
  const disallowedStates: Partial<AdminDirectoryRuntimeState>[] = [
    { currentUid: null, verifiedRole: null, accountStatus: null },
    { currentUid: 'student-1', verifiedRole: 'student', accountStatus: 'Active' },
    { currentUid: 'teacher-1', verifiedRole: 'teacher', accountStatus: 'Active' },
    { currentUid: 'admin-suspended', verifiedRole: 'admin', accountStatus: 'Suspended' }
  ];

  for (const override of disallowedStates) {
    const harness = createHarness(override);
    const outcome = await runGuardedAdminDirectoryRefresh<FakeStudent>({
      ...harness.baseParams(),
      loadAuthMetadata: async () => {
        harness.counts.loadAuthMetadata += 1;
        return { adminSdkConfigured: true, metadata: {} };
      },
      fetchUsers: async () => {
        harness.counts.fetchUsers += 1;
        return [];
      },
      fetchTeachers: async () => {
        harness.counts.fetchTeachers += 1;
        return [];
      },
      fetchAuditLogs: async () => {
        harness.counts.fetchAuditLogs += 1;
        return [];
      },
      fetchNotifications: async () => {
        harness.counts.fetchNotifications += 1;
        return [];
      },
      fetchAttempts: async () => {
        harness.counts.fetchAttempts += 1;
        return [];
      },
      fetchLeaderboardDocs: async () => {
        harness.counts.fetchLeaderboardDocs += 1;
        return [];
      },
      computeLeaderboards: () => {
        harness.counts.computeLeaderboards += 1;
        return { daily: [], weekly: [], global: [], rankByStudentId: {} };
      },
      fetchStudents: async () => {
        harness.counts.fetchStudents += 1;
        return [];
      }
    });

    assert.deepEqual(outcome, { status: 'skipped_unauthorized' });
    assert.equal(harness.published.length, 0);
    assert.equal(harness.state.activeRefreshId, 0);
    assert.deepEqual(harness.counts, {
      fetchUsers: 0,
      fetchTeachers: 0,
      fetchAuditLogs: 0,
      fetchNotifications: 0,
      fetchAttempts: 0,
      fetchLeaderboardDocs: 0,
      loadAuthMetadata: 0,
      computeLeaderboards: 0,
      fetchStudents: 0
    });
  }
});

test('demotion during initial reads rejects stale result before computeLeaderboards, fetchStudents, or publish', async () => {
  for (const nextRole of ['teacher', 'student'] as const) {
    const harness = createHarness();
    const usersDeferred = createDeferred<UserAccount[]>();

    const refreshPromise = runGuardedAdminDirectoryRefresh<FakeStudent>({
      ...harness.baseParams(),
      loadAuthMetadata: async () => ({ adminSdkConfigured: true, metadata: {} }),
      fetchUsers: () => usersDeferred.promise,
      fetchTeachers: async () => [makeTeacher('t1')],
      fetchAuditLogs: async () => [makeLog('private-log')],
      fetchNotifications: async () => [makeNotif('n1')],
      fetchAttempts: async () => [makeAttempt('a1', 's1')],
      fetchLeaderboardDocs: async () => [makeLbDoc('s1', 99)],
      computeLeaderboards: () => {
        harness.counts.computeLeaderboards += 1;
        return { daily: [], weekly: [], global: [], rankByStudentId: {} };
      },
      fetchStudents: async () => {
        harness.counts.fetchStudents += 1;
        return [];
      }
    });

    harness.state.verifiedRole = nextRole;
    usersDeferred.resolve([makeUser('private-user')]);

    const outcome = await refreshPromise;
    assert.deepEqual(outcome, { status: 'stale_ignored' });
    assert.equal(harness.counts.computeLeaderboards, 0);
    assert.equal(harness.counts.fetchStudents, 0);
    assert.equal(harness.published.length, 0);
  }
});

test('demotion or suspension while fetchStudents is pending prevents publish and leaves no mid-flight write', async () => {
  const transitions: Array<{ label: string; mutate: (s: AdminDirectoryRuntimeState) => void }> = [
    { label: 'demotion to teacher', mutate: (s) => { s.verifiedRole = 'teacher'; } },
    { label: 'demotion to student', mutate: (s) => { s.verifiedRole = 'student'; } },
    { label: 'suspension', mutate: (s) => { s.accountStatus = 'Suspended'; } }
  ];

  for (const { label, mutate } of transitions) {
    const harness = createHarness();
    const studentsDeferred = createDeferred<FakeStudent[]>();

    const refreshPromise = runGuardedAdminDirectoryRefresh<FakeStudent>({
      ...harness.baseParams(),
      loadAuthMetadata: async () => ({ adminSdkConfigured: true, metadata: {} }),
      fetchUsers: async () => [makeUser('secret-user')],
      fetchTeachers: async () => [makeTeacher('t1')],
      fetchAuditLogs: async () => [makeLog('secret-log')],
      fetchNotifications: async () => [makeNotif('n1')],
      fetchAttempts: async () => [makeAttempt('a1', 's1')],
      fetchLeaderboardDocs: async () => [makeLbDoc('s1', 88)],
      computeLeaderboards: () => ({
        daily: [],
        weekly: [],
        global: [],
        rankByStudentId: { s1: { globalRank: 1, dailyPoints: 88, weeklyPoints: 88 } }
      }),
      fetchStudents: () => studentsDeferred.promise
    });

    await Promise.resolve();
    mutate(harness.state);
    studentsDeferred.resolve([{ id: 's1', name: 'Private Student', rank: 1 }]);

    const outcome = await refreshPromise;
    assert.deepEqual(outcome, { status: 'stale_ignored' }, label);
    assert.equal(harness.published.length, 0, label);
  }
});

test('logout, account switch, and same-UID re-login during pending refresh never publish prior session data', async () => {
  const transitions: Array<{ label: string; mutate: (s: AdminDirectoryRuntimeState) => void }> = [
    {
      label: 'logout',
      mutate: (s) => {
        s.authEpoch += 1;
        s.currentUid = null;
        s.verifiedRole = null;
        s.accountStatus = null;
      }
    },
    {
      label: 'switch admin A to admin B',
      mutate: (s) => {
        s.authEpoch += 1;
        s.currentUid = 'admin-b';
        s.verifiedRole = 'admin';
        s.accountStatus = 'Active';
      }
    },
    {
      label: 'same UID re-login in new auth epoch',
      mutate: (s) => {
        s.authEpoch += 1;
        s.currentUid = 'admin-a';
        s.verifiedRole = 'admin';
        s.accountStatus = 'Active';
      }
    }
  ];

  for (const { label, mutate } of transitions) {
    const harness = createHarness({ authEpoch: 5, currentUid: 'admin-a' });
    const usersDeferred = createDeferred<UserAccount[]>();

    const refreshPromise = runGuardedAdminDirectoryRefresh<FakeStudent>({
      ...harness.baseParams(),
      loadAuthMetadata: async () => ({ adminSdkConfigured: true, metadata: { a: { creationTime: 'old' } } }),
      fetchUsers: () => usersDeferred.promise,
      fetchTeachers: async () => [makeTeacher('old-teacher')],
      fetchAuditLogs: async () => [makeLog('old-audit')],
      fetchNotifications: async () => [makeNotif('old-notif')],
      fetchAttempts: async () => [makeAttempt('old-attempt', 's1')],
      fetchLeaderboardDocs: async () => [makeLbDoc('s1', 10)],
      computeLeaderboards: () => ({ daily: [], weekly: [], global: [], rankByStudentId: {} }),
      fetchStudents: async () => {
        harness.counts.fetchStudents += 1;
        return [{ id: 's1', name: 'Old Student', rank: 1 }];
      }
    });

    mutate(harness.state);
    usersDeferred.resolve([makeUser('old-session-user')]);

    const outcome = await refreshPromise;
    assert.deepEqual(outcome, { status: 'stale_ignored' }, label);
    assert.equal(harness.counts.fetchStudents, 0, label);
    assert.equal(harness.published.length, 0, label);
  }
});

test('overlapping refreshes let the newest refresh win even when the older request resolves later', async () => {
  const harness = createHarness({ authEpoch: 3, currentUid: 'admin-a' });

  const users1 = createDeferred<UserAccount[]>();
  const students1 = createDeferred<FakeStudent[]>();
  const users2 = createDeferred<UserAccount[]>();
  const students2 = createDeferred<FakeStudent[]>();

  const refresh1 = runGuardedAdminDirectoryRefresh<FakeStudent>({
    ...harness.baseParams(),
    loadAuthMetadata: async () => ({ adminSdkConfigured: true, metadata: { r1: { creationTime: '1' } } }),
    fetchUsers: () => users1.promise,
    fetchTeachers: async () => [makeTeacher('t-stale')],
    fetchAuditLogs: async () => [makeLog('log-stale')],
    fetchNotifications: async () => [makeNotif('n-stale')],
    fetchAttempts: async () => [makeAttempt('a-stale', 's1')],
    fetchLeaderboardDocs: async () => [makeLbDoc('s1', 1)],
    computeLeaderboards: () => ({
      daily: [],
      weekly: [],
      global: [],
      rankByStudentId: { s1: { globalRank: 9, dailyPoints: 1, weeklyPoints: 1 } }
    }),
    fetchStudents: () => students1.promise
  });

  const refresh2 = runGuardedAdminDirectoryRefresh<FakeStudent>({
    ...harness.baseParams(),
    loadAuthMetadata: async () => ({ adminSdkConfigured: true, metadata: { r2: { creationTime: '2' } } }),
    fetchUsers: () => users2.promise,
    fetchTeachers: async () => [makeTeacher('t-fresh')],
    fetchAuditLogs: async () => [makeLog('log-fresh')],
    fetchNotifications: async () => [makeNotif('n-fresh')],
    fetchAttempts: async () => [makeAttempt('a-fresh', 's2')],
    fetchLeaderboardDocs: async () => [makeLbDoc('s2', 500)],
    computeLeaderboards: () => ({
      daily: [],
      weekly: [],
      global: [],
      rankByStudentId: { s2: { globalRank: 1, dailyPoints: 500, weeklyPoints: 500 } }
    }),
    fetchStudents: () => students2.promise
  });

  // Resolve refresh #2 completely first
  users2.resolve([makeUser('u-fresh')]);
  await Promise.resolve();
  students2.resolve([{ id: 's2', name: 'Fresh Student', rank: 1 }]);
  const outcome2 = await refresh2;

  assert.deepEqual(outcome2, { status: 'published', refreshId: 2 });
  assert.equal(harness.published.length, 1);
  assert.deepEqual(harness.published[0].users, [makeUser('u-fresh')]);

  // Now resolve older refresh #1 after #2 already published
  users1.resolve([makeUser('u-stale')]);
  students1.resolve([{ id: 's1', name: 'Stale Student', rank: 9 }]);
  const outcome1 = await refresh1;

  assert.deepEqual(outcome1, { status: 'stale_ignored' });
  assert.equal(harness.published.length, 1, 'stale refresh #1 must not overwrite refresh #2');
  assert.deepEqual(harness.published[0].users, [makeUser('u-fresh')]);
  assert.deepEqual(harness.published[0].authMetadata, { r2: { creationTime: '2' } });
});

test('overlapping refresh #1 that passed initial Promise.all before #2 started still loses before publish', async () => {
  const harness = createHarness({ authEpoch: 1, currentUid: 'admin-a' });
  const students1 = createDeferred<FakeStudent[]>();

  const refresh1 = runGuardedAdminDirectoryRefresh<FakeStudent>({
    ...harness.baseParams(),
    loadAuthMetadata: async () => ({ adminSdkConfigured: true, metadata: {} }),
    fetchUsers: async () => [makeUser('u1')],
    fetchTeachers: async () => [makeTeacher('t1')],
    fetchAuditLogs: async () => [makeLog('l1')],
    fetchNotifications: async () => [makeNotif('n1')],
    fetchAttempts: async () => [makeAttempt('a1', 's1')],
    fetchLeaderboardDocs: async () => [makeLbDoc('s1', 10)],
    computeLeaderboards: () => ({ daily: [], weekly: [], global: [], rankByStudentId: {} }),
    fetchStudents: () => students1.promise
  });

  // Let refresh #1 reach await fetchStudents(...)
  await new Promise((r) => setImmediate(r));

  const refresh2 = runGuardedAdminDirectoryRefresh<FakeStudent>({
    ...harness.baseParams(),
    loadAuthMetadata: async () => ({ adminSdkConfigured: false, metadata: {} }),
    fetchUsers: async () => [makeUser('u2')],
    fetchTeachers: async () => [makeTeacher('t2')],
    fetchAuditLogs: async () => [makeLog('l2')],
    fetchNotifications: async () => [makeNotif('n2')],
    fetchAttempts: async () => [makeAttempt('a2', 's2')],
    fetchLeaderboardDocs: async () => [makeLbDoc('s2', 200)],
    computeLeaderboards: () => ({ daily: [], weekly: [], global: [], rankByStudentId: {} }),
    fetchStudents: async () => [{ id: 's2', name: 'Newest', rank: 1 }]
  });

  const outcome2 = await refresh2;
  students1.resolve([{ id: 's1', name: 'Older', rank: 2 }]);
  const outcome1 = await refresh1;

  assert.deepEqual(outcome2, { status: 'published', refreshId: 2 });
  assert.deepEqual(outcome1, { status: 'stale_ignored' });
  assert.equal(harness.published.length, 1);
  assert.deepEqual(harness.published[0].users, [makeUser('u2')]);
});

test('shouldRunPostMutationAdminRefresh and helper predicates enforce session, epoch, and role checks', () => {
  assert.equal(
    isActiveAdminSession({ currentUid: 'a1', verifiedRole: 'admin', accountStatus: 'Active' }),
    true
  );
  assert.equal(
    isActiveAdminSession({ currentUid: 'owner', verifiedRole: 'admin', accountStatus: null }),
    true
  );
  assert.equal(
    isActiveAdminSession({ currentUid: 'a1', verifiedRole: 'admin', accountStatus: 'Suspended' }),
    false
  );
  assert.equal(
    isActiveAdminSession({ currentUid: 'a1', verifiedRole: 'teacher', accountStatus: 'Active' }),
    false
  );

  assert.equal(
    isAdminDirectoryRefreshValid(
      { authEpoch: 2, uid: 'admin-a', verifiedRole: 'admin', accountStatus: 'Active', refreshId: 4 },
      { authEpoch: 2, currentUid: 'admin-a', verifiedRole: 'admin', accountStatus: 'Active', activeRefreshId: 4 }
    ),
    true
  );
  assert.equal(
    isAdminDirectoryRefreshValid(
      { authEpoch: 2, uid: 'admin-a', verifiedRole: 'admin', accountStatus: 'Active', refreshId: 4 },
      { authEpoch: 2, currentUid: 'admin-a', verifiedRole: 'admin', accountStatus: 'Active', activeRefreshId: 5 }
    ),
    false
  );

  assert.equal(
    shouldRunPostMutationAdminRefresh({
      startAuthEpoch: 7,
      startUid: 'admin-a',
      current: { authEpoch: 7, currentUid: 'admin-a', verifiedRole: 'admin', accountStatus: 'Active' }
    }),
    true
  );
  assert.equal(
    shouldRunPostMutationAdminRefresh({
      startAuthEpoch: 7,
      startUid: null,
      current: { authEpoch: 7, currentUid: 'admin-a', verifiedRole: 'admin', accountStatus: 'Active' }
    }),
    false
  );
  assert.equal(
    shouldRunPostMutationAdminRefresh({
      startAuthEpoch: 7,
      startUid: 'admin-a',
      current: { authEpoch: 8, currentUid: 'admin-a', verifiedRole: 'admin', accountStatus: 'Active' }
    }),
    false
  );
  assert.equal(
    shouldRunPostMutationAdminRefresh({
      startAuthEpoch: 7,
      startUid: 'admin-a',
      current: { authEpoch: 7, currentUid: 'admin-b', verifiedRole: 'admin', accountStatus: 'Active' }
    }),
    false
  );
  assert.equal(
    shouldRunPostMutationAdminRefresh({
      startAuthEpoch: 7,
      startUid: 'admin-a',
      current: { authEpoch: 7, currentUid: null, verifiedRole: null, accountStatus: null }
    }),
    false
  );
  assert.equal(
    shouldRunPostMutationAdminRefresh({
      startAuthEpoch: 7,
      startUid: 'admin-a',
      current: { authEpoch: 7, currentUid: 'admin-a', verifiedRole: 'teacher', accountStatus: 'Active' }
    }),
    false
  );
  assert.equal(
    shouldRunPostMutationAdminRefresh({
      startAuthEpoch: 7,
      startUid: 'admin-a',
      current: { authEpoch: 7, currentUid: 'admin-a', verifiedRole: 'student', accountStatus: 'Active' }
    }),
    false
  );
  assert.equal(
    shouldRunPostMutationAdminRefresh({
      startAuthEpoch: 7,
      startUid: 'admin-a',
      current: { authEpoch: 7, currentUid: 'admin-a', verifiedRole: 'admin', accountStatus: 'Suspended' }
    }),
    false
  );
});
