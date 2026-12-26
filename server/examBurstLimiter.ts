export type ExamBurstEndpoint = 'start' | 'submit' | 'review' | 'scorecard';

export interface ExamBurstLimitRule {
  maxRequests: number;
  windowMs: number;
}

export interface ExamBurstCheckResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface ExamBurstLimiterOptions {
  now?: () => number;
  maxUsersPerBucket?: number;
  rules?: Partial<Record<ExamBurstEndpoint, ExamBurstLimitRule>>;
}

export interface ExamBurstLimiter {
  consume(endpoint: ExamBurstEndpoint, uid: string): ExamBurstCheckResult;
  getTrackedUserCount(endpoint: ExamBurstEndpoint): number;
  resetForTesting(): void;
}

export const EXAM_BURST_MAX_USERS_PER_BUCKET = 2000;

export const DEFAULT_EXAM_BURST_RULES: Readonly<Record<ExamBurstEndpoint, ExamBurstLimitRule>> = {
  start: { maxRequests: 15, windowMs: 60_000 },
  submit: { maxRequests: 15, windowMs: 60_000 },
  review: { maxRequests: 30, windowMs: 60_000 },
  scorecard: { maxRequests: 30, windowMs: 60_000 }
};

function normalizeRule(
  fallback: ExamBurstLimitRule,
  override?: ExamBurstLimitRule
): ExamBurstLimitRule {
  if (!override) return fallback;
  const maxRequests = Math.max(1, Math.floor(Number(override.maxRequests) || fallback.maxRequests));
  const windowMs = Math.max(1000, Math.floor(Number(override.windowMs) || fallback.windowMs));
  return { maxRequests, windowMs };
}

/**
 * Bounded, in-memory, sliding-window burst limiter keyed strictly by authenticated UID
 * with separate buckets per exam endpoint (never shared by IP address).
 */
export function createExamBurstLimiter(options: ExamBurstLimiterOptions = {}): ExamBurstLimiter {
  const nowFn = options.now ?? (() => Date.now());
  const maxUsers = Math.max(
    1,
    Math.floor(Number(options.maxUsersPerBucket) || EXAM_BURST_MAX_USERS_PER_BUCKET)
  );

  const rules: Record<ExamBurstEndpoint, ExamBurstLimitRule> = {
    start: normalizeRule(DEFAULT_EXAM_BURST_RULES.start, options.rules?.start),
    submit: normalizeRule(DEFAULT_EXAM_BURST_RULES.submit, options.rules?.submit),
    review: normalizeRule(DEFAULT_EXAM_BURST_RULES.review, options.rules?.review),
    scorecard: normalizeRule(DEFAULT_EXAM_BURST_RULES.scorecard, options.rules?.scorecard)
  };

  const buckets: Record<ExamBurstEndpoint, Map<string, number[]>> = {
    start: new Map(),
    submit: new Map(),
    review: new Map(),
    scorecard: new Map()
  };

  function pruneExpiredUsers(bucket: Map<string, number[]>, windowStart: number): void {
    for (const [key, timestamps] of bucket.entries()) {
      let firstActive = 0;
      while (firstActive < timestamps.length && timestamps[firstActive] <= windowStart) {
        firstActive += 1;
      }
      if (firstActive >= timestamps.length) {
        bucket.delete(key);
      } else if (firstActive > 0) {
        bucket.set(key, timestamps.slice(firstActive));
      }
    }
  }

  return {
    consume(endpoint: ExamBurstEndpoint, uid: string): ExamBurstCheckResult {
      const normalizedUid = typeof uid === 'string' ? uid.trim() : '';
      if (!normalizedUid) {
        return { allowed: false, retryAfterSeconds: 1 };
      }

      const rule = rules[endpoint];
      const bucket = buckets[endpoint];
      const nowMs = nowFn();
      const windowStart = nowMs - rule.windowMs;

      const existing = bucket.get(normalizedUid) ?? [];
      const active = existing.filter(ts => ts > windowStart);

      if (active.length >= rule.maxRequests) {
        // Refresh insertion order for active tracked user
        bucket.delete(normalizedUid);
        bucket.set(normalizedUid, active);
        const oldestActive = active[0];
        const retryAfterMs = Math.max(1, oldestActive + rule.windowMs - nowMs);
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000))
        };
      }

      active.push(nowMs);

      if (!bucket.has(normalizedUid) && bucket.size >= maxUsers) {
        pruneExpiredUsers(bucket, windowStart);
        while (bucket.size >= maxUsers) {
          const oldestUid = bucket.keys().next().value;
          if (!oldestUid) break;
          bucket.delete(oldestUid);
        }
      }

      bucket.delete(normalizedUid);
      bucket.set(normalizedUid, active);
      return { allowed: true, retryAfterSeconds: 0 };
    },

    getTrackedUserCount(endpoint: ExamBurstEndpoint): number {
      return buckets[endpoint].size;
    },

    resetForTesting(): void {
      buckets.start.clear();
      buckets.submit.clear();
      buckets.review.clear();
      buckets.scorecard.clear();
    }
  };
}
