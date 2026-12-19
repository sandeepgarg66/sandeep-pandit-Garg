import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_IDLE_TIMEOUT_MINUTES,
  IDLE_CHECK_INTERVAL_MS,
  MAX_IDLE_TIMEOUT_MINUTES,
  MIN_IDLE_TIMEOUT_MINUTES,
  buildExamAttemptKey,
  createExamIdleTimeoutController,
  resolveIdleTimeoutMs,
  type DocumentLike,
  type EventTargetLike
} from './examIdleTimeout.ts';

class FakeEventTarget implements EventTargetLike {
  private listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, listener: () => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: () => void) {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string) {
    for (const listener of Array.from(this.listeners.get(type) || [])) {
      listener();
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size || 0;
  }

  totalListeners(): number {
    let count = 0;
    for (const set of this.listeners.values()) {
      count += set.size;
    }
    return count;
  }
}

class FakeDocument extends FakeEventTarget implements DocumentLike {
  visibilityState: string = 'visible';
}

class FakeClock {
  nowMs = 1_000_000;
  private nextHandle = 1;
  intervals = new Map<number, { cb: () => void; ms: number; nextFireAt: number }>();

  now = () => this.nowMs;

  setIntervalFn = (cb: () => void, ms: number): number => {
    const id = this.nextHandle++;
    this.intervals.set(id, { cb, ms, nextFireAt: this.nowMs + ms });
    return id;
  };

  clearIntervalFn = (handle: unknown) => {
    this.intervals.delete(handle as number);
  };

  advance(ms: number) {
    const target = this.nowMs + ms;
    while (true) {
      let earliest: { id: number; entry: { cb: () => void; ms: number; nextFireAt: number } } | null = null;
      for (const [id, entry] of this.intervals.entries()) {
        if (entry.nextFireAt <= target && (!earliest || entry.nextFireAt < earliest.entry.nextFireAt)) {
          earliest = { id, entry };
        }
      }
      if (!earliest) break;
      this.nowMs = earliest.entry.nextFireAt;
      earliest.entry.nextFireAt += earliest.entry.ms;
      earliest.entry.cb();
    }
    this.nowMs = target;
  }
}

test('resolveIdleTimeoutMs preserves existing clamp (10..180) and default (60) policy', () => {
  assert.equal(resolveIdleTimeoutMs(undefined), DEFAULT_IDLE_TIMEOUT_MINUTES * 60_000);
  assert.equal(resolveIdleTimeoutMs(NaN), DEFAULT_IDLE_TIMEOUT_MINUTES * 60_000);
  assert.equal(resolveIdleTimeoutMs('bad'), DEFAULT_IDLE_TIMEOUT_MINUTES * 60_000);
  assert.equal(resolveIdleTimeoutMs(1), MIN_IDLE_TIMEOUT_MINUTES * 60_000);
  assert.equal(resolveIdleTimeoutMs(0), MIN_IDLE_TIMEOUT_MINUTES * 60_000);
  assert.equal(resolveIdleTimeoutMs(25), 25 * 60_000);
  assert.equal(resolveIdleTimeoutMs(999), MAX_IDLE_TIMEOUT_MINUTES * 60_000);
});

test('buildExamAttemptKey scopes strictly to in_progress attempt identity and ignores unstable fields', () => {
  assert.equal(
    buildExamAttemptKey({ status: 'idle', testId: 't1', startedAt: 's1', serverDeadlineMs: 100, uid: 'u1' }),
    null
  );
  assert.equal(
    buildExamAttemptKey({ status: 'in_progress', testId: null, startedAt: 's1', serverDeadlineMs: 100, uid: 'u1' }),
    null
  );
  const k1 = buildExamAttemptKey({
    status: 'in_progress',
    testId: 't1',
    startedAt: '2026-12-18T00:00:00.000Z',
    serverDeadlineMs: 5000,
    uid: 'u1'
  });
  const kSame = buildExamAttemptKey({
    status: 'in_progress',
    testId: 't1',
    startedAt: '2026-12-18T00:00:00.000Z',
    serverDeadlineMs: 5000,
    uid: 'u1'
  });
  const kNewAttempt = buildExamAttemptKey({
    status: 'in_progress',
    testId: 't1',
    startedAt: '2026-12-18T01:00:00.000Z',
    serverDeadlineMs: 9000,
    uid: 'u1'
  });
  const kOtherUser = buildExamAttemptKey({
    status: 'in_progress',
    testId: 't1',
    startedAt: '2026-12-18T00:00:00.000Z',
    serverDeadlineMs: 5000,
    uid: 'u2'
  });

  assert.equal(k1, kSame);
  assert.notEqual(k1, kNewAttempt);
  assert.notEqual(k1, kOtherUser);
});

test('countdown rerenders with changing submitTest ref do NOT reset idle tracking or interval, and invoke latest callback once', () => {
  const win = new FakeEventTarget();
  const doc = new FakeDocument();
  const clock = new FakeClock();
  const calls: string[] = [];

  // Simulate ExaminationScreen holding latest submitTest in a ref while remainingSeconds ticks every second
  let submitCallback: () => Promise<boolean> = async () => {
    calls.push('render-0');
    return true;
  };
  const attemptKey = buildExamAttemptKey({
    status: 'in_progress',
    testId: 'exam-1',
    startedAt: '2026-12-18T00:00:00.000Z',
    serverDeadlineMs: clock.nowMs + 3_600_000,
    uid: 'student-1'
  });
  assert.ok(attemptKey);

  const controller = createExamIdleTimeoutController({
    windowTarget: win,
    documentTarget: doc,
    getTimeoutMinutes: () => 10,
    getIsSubmitting: () => false,
    onTimeout: () => submitCallback(),
    now: clock.now,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn
  });

  assert.equal(clock.intervals.size, 1);

  // Simulate 599 countdown ticks (just under 10 minutes), replacing submitCallback every tick
  for (let sec = 1; sec <= 599; sec++) {
    const label = `render-${sec}`;
    submitCallback = async () => {
      calls.push(label);
      return true;
    };
    clock.advance(1_000);
  }
  assert.equal(calls.length, 0);
  assert.equal(clock.intervals.size, 1);

  // Advance across the 10-minute mark -> triggers latest callback (render-600) exactly once
  submitCallback = async () => {
    calls.push('render-600');
    return true;
  };
  clock.advance(1_000);
  assert.deepEqual(calls, ['render-600']);

  // Further ticks do NOT fire duplicate submits
  clock.advance(120_000);
  assert.deepEqual(calls, ['render-600']);

  controller.dispose();
  assert.equal(clock.intervals.size, 0);
  assert.equal(win.totalListeners(), 0);
  assert.equal(doc.totalListeners(), 0);
});

test('user pointerdown and keydown activity extend the idle deadline', () => {
  const win = new FakeEventTarget();
  const doc = new FakeDocument();
  const clock = new FakeClock();
  let submits = 0;

  const controller = createExamIdleTimeoutController({
    windowTarget: win,
    documentTarget: doc,
    getTimeoutMinutes: () => 10,
    getIsSubmitting: () => false,
    onTimeout: () => {
      submits += 1;
    },
    now: clock.now,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn
  });

  clock.advance(8 * 60_000);
  win.emit('pointerdown');
  clock.advance(8 * 60_000);
  assert.equal(submits, 0);

  win.emit('keydown');
  clock.advance(9 * 60_000);
  assert.equal(submits, 0);

  clock.advance(60_000);
  assert.equal(submits, 1);

  controller.dispose();
});

test('hidden tab exceeding timeout auto-submits once on return without looping', () => {
  const win = new FakeEventTarget();
  const doc = new FakeDocument();
  const clock = new FakeClock();
  let submits = 0;

  const controller = createExamIdleTimeoutController({
    windowTarget: win,
    documentTarget: doc,
    getTimeoutMinutes: () => 10,
    getIsSubmitting: () => false,
    onTimeout: () => {
      submits += 1;
    },
    now: clock.now,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn
  });

  doc.visibilityState = 'hidden';
  doc.emit('visibilitychange');

  // Advance clock directly (as if browser throttled/paused intervals in background tab)
  clock.nowMs += 12 * 60_000;
  assert.equal(submits, 0);

  // Return to tab -> triggers once immediately
  doc.visibilityState = 'visible';
  doc.emit('visibilitychange');
  assert.equal(submits, 1);

  // Repeated hide/show and ticks do not fire again
  doc.visibilityState = 'hidden';
  doc.emit('visibilitychange');
  clock.nowMs += 30 * 60_000;
  doc.visibilityState = 'visible';
  doc.emit('visibilitychange');
  clock.advance(60_000);
  assert.equal(submits, 1);

  controller.dispose();
});

test('interrupted/failing auto-submit does NOT loop and respects already-in-flight manual submit', async () => {
  const win = new FakeEventTarget();
  const doc = new FakeDocument();
  const clock = new FakeClock();

  // Case A: manual submit already in flight -> idle check skips duplicate submit
  let submitsA = 0;
  let submitting = true;
  const ctrlA = createExamIdleTimeoutController({
    windowTarget: win,
    documentTarget: doc,
    getTimeoutMinutes: () => 10,
    getIsSubmitting: () => submitting,
    onTimeout: () => {
      submitsA += 1;
    },
    now: clock.now,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn
  });

  clock.advance(11 * 60_000);
  assert.equal(submitsA, 0);
  ctrlA.dispose();

  // Case B: auto-submit rejects/returns false (interrupted network) -> latched, zero retry loop
  submitting = false;
  let submitsB = 0;
  const ctrlB = createExamIdleTimeoutController({
    windowTarget: win,
    documentTarget: doc,
    getTimeoutMinutes: () => 10,
    getIsSubmitting: () => submitting,
    onTimeout: async () => {
      submitsB += 1;
      throw new Error('Network interrupted');
    },
    now: clock.now,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn
  });

  clock.advance(11 * 60_000);
  await Promise.resolve();
  assert.equal(submitsB, 1);

  clock.advance(15 * 60_000);
  await Promise.resolve();
  assert.equal(submitsB, 1);

  ctrlB.dispose();
});

test('attempt identity change cleans up previous controller and isolates tracking for the new attempt', () => {
  const win = new FakeEventTarget();
  const doc = new FakeDocument();
  const clock = new FakeClock();
  const submits: string[] = [];

  const key1 = buildExamAttemptKey({
    status: 'in_progress',
    testId: 'test-A',
    startedAt: '2026-12-18T00:00:00.000Z',
    serverDeadlineMs: clock.nowMs + 3_600_000,
    uid: 'u1'
  });
  const key2 = buildExamAttemptKey({
    status: 'in_progress',
    testId: 'test-B',
    startedAt: '2026-12-18T00:05:00.000Z',
    serverDeadlineMs: clock.nowMs + 4_000_000,
    uid: 'u1'
  });
  assert.notEqual(key1, key2);

  const ctrl1 = createExamIdleTimeoutController({
    windowTarget: win,
    documentTarget: doc,
    getTimeoutMinutes: () => 10,
    getIsSubmitting: () => false,
    onTimeout: () => submits.push('test-A'),
    now: clock.now,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn
  });

  clock.advance(7 * 60_000);
  // Switch attempt -> dispose ctrl1, create ctrl2
  ctrl1.dispose();
  assert.equal(clock.intervals.size, 0);
  assert.equal(win.totalListeners(), 0);
  assert.equal(doc.totalListeners(), 0);

  const ctrl2 = createExamIdleTimeoutController({
    windowTarget: win,
    documentTarget: doc,
    getTimeoutMinutes: () => 10,
    getIsSubmitting: () => false,
    onTimeout: () => submits.push('test-B'),
    now: clock.now,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn
  });

  // 4 more minutes (11 since test-A started, only 4 since test-B started) -> must NOT submit
  clock.advance(4 * 60_000);
  assert.deepEqual(submits, []);

  // 6 more minutes (10 since test-B started) -> submits test-B once
  clock.advance(6 * 60_000);
  assert.deepEqual(submits, ['test-B']);

  // Calling dispose twice is safe and removes everything
  ctrl2.dispose();
  ctrl2.dispose();
  assert.equal(clock.intervals.size, 0);
  assert.equal(win.totalListeners(), 0);
  assert.equal(doc.totalListeners(), 0);
});
