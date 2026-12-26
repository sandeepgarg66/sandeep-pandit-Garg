# Launch Checks & Operational Runbook

Offline launch readiness checklist for the Spark **FREE plan** production site (`sanskar-x-narutoquiz`, database `(default)`).

> **Free-plan constraint**: No billed Cloud Storage buckets, no managed Firestore backups/exports, no Point-in-Time Recovery (PITR), no paid services, and no production writes during QA or backup checks.

## 1. Local Emulator Regression Commands

Start a local Firestore emulator bound to loopback `127.0.0.1:18758`, then run:

```bash
FIRESTORE_EMULATOR_HOST=127.0.0.1:18758 node --import tsx --test server/launchReadiness.emulator.test.ts
FIRESTORE_EMULATOR_HOST=127.0.0.1:18758 node --import tsx --test server/largeStanding.emulator.test.ts
FIRESTORE_EMULATOR_HOST=127.0.0.1:18758 node --import tsx --test server/contactFallback.emulator.test.ts
FIRESTORE_EMULATOR_HOST=127.0.0.1:18758 node --import tsx --test server/launchScale.emulator.test.ts
# Optional explicit contention stress run (integers 1..20; default is 1). Local emulator may intermittently throw Firestore code 10 Transaction lock timeout at concurrency 20; no retries hide errors:
FIRESTORE_EMULATOR_HOST=127.0.0.1:18758 LAUNCH_SCALE_CONCURRENCY=20 node --import tsx --test server/launchScale.emulator.test.ts
FIRESTORE_EMULATOR_HOST=127.0.0.1:18758 node --import tsx --test scripts/backupRehearsal.emulator.test.ts
```

Offline non-emulator checks (run without emulator or credentials):

```bash
node --import tsx --test src/lib/examLifecycleResilience.test.ts
node --import tsx --test server/examBurstLimiter.test.ts
node --import tsx --test scripts/backupRehearsal.test.ts
```

All emulator tests fail closed unless `FIRESTORE_EMULATOR_HOST=127.0.0.1:18758`, run solely against hardcoded isolated `demo-*` projects with synthetic data, perform no live calls, no emails/webhooks, and never access cloud credentials.

## 2. Free-Tier Limits & Quota Guardrails

- **Firestore Spark free-tier daily caps** (reset midnight Pacific): **50k read units**, **20k write units**, **20k deletes**. Spark free quotas are **not unlimited**; paid services, managed backups, PITR, and billed buckets are not enabled.
- **Per-paper standings (no 500 cap)**:
  - `AdminSdkExamStore.createAttempt` writes a server-generated single-field sortable `standingKey` (`<testId>|<12-digit zero-padded integer cents>`, no UID, no client trust, omitted on demo attempts) on the **same single create write** — zero extra writes.
  - Pure keyed papers use **3 `count()` aggregation queries** (total by `testId`, total by `standingKey` prefix range, strictly higher by `standingKey` range) with zero custom composite indexes and zero document scans (~3 read units per 1,000 index entries matched; Firestore bills 1 read per 1,000 index entries for `count()`).
  - Mixed or legacy-only papers (containing pre-Phase-40 attempts without `standingKey`) paginate narrow single-field projections once (`select('studentId', 'obtainedMarks', 'isDemo', 'standingKey')`), cache **only** the compact unkeyed legacy projection keyed by `scope|testId|legacyCount` (10-min TTL, max 50 entries / 20k students, in-flight coalesced), and answer subsequent requests with `count()` queries only — zero rescans when new keyed attempts join.
  - Consistency retries are bounded; persistent inconsistency fails safely with HTTP `503`. Standing requests perform **zero writes**.
  - Per-test `count()` and strictly-higher results cache for **60 seconds**, and each UID is rate-limited to **20 requests / 60s** (`429`).
- **Independent Daily, Weekly, and Global Leaderboards (zero composite indexes)**:
  - **Global Lifetime**: single-field `orderBy('lifetimePoints', 'desc')` stopping directly at Top 10 eligible entries (`testsAttempted > 0 || lifetimePoints > 0`) without chasing ties past #10. Competition tie ranking (`1, 1, 3`) is exact for every displayed row.
  - **Daily & Weekly**: fetched lazily **only when the tab is opened**. Uses a fast single-field recent-timestamp probe (`lastDailyUpdatedAt` / `lastWeeklyUpdatedAt >= cutoffIso`, `limit(11)`). When `<= 10` docs were updated since reset/cutoff (even with 501+ stale high scores), it returns exact standings in **1 query** with zero stale scans. During busy periods (`>= 11` recent docs), it runs bounded `dailyPoints`/`weeklyPoints` pagination (max 2 pages / 40 stale rows) and switches to exact paginated recent-timestamp queries (`timestamp >= cutoffIso`) if stale rows dominate, deduplicating and sorting identically.
  - **Caching & invalidation**: cached client-side per `project|database|period|resetKey` for **5 minutes** with in-flight coalescing; invalidated on exam submission, admin reset, admin manual refresh, and logout.
  - **Personal global rank (outside Top 10)**: for authenticated students with verified global eligibility (`testsAttempted > 0 || lifetimePoints > 0`, **including 0-mark official attempts**), runs `getDoc(leaderboardEntries/{uid})` + `getCountFromServer(where('lifetimePoints', '>', ownLifetimePoints))` → `1 + count`. Zero-mark official participants receive their real competition rank (never `Unranked`).
  - **Current limitations to monitor**:
    - Client-side cache is per browser session (5-min TTL); many simultaneous cold visitors during a huge busy active period still consume Spark reads proportional to active post-reset documents scanned.
    - `recent_fallback` enforces an explicit safety cap (`50 × 20 = 1,000` eligible post-reset rows); if ever hit, `complete: false` triggers a visible partial-snapshot warning rather than silently truncating.
    - `getCountFromServer` bills 1 read per 1,000 matched index entries (minimum 1 read).
    - Direct `/student/rank` deep links (Phase 40d) keep public leaderboard fetching off (`shouldLoadLeaderboardForSection('student-previous-rank') === false`), while still resolving the authenticated student's cached personal global rank (`fetchPersonalGlobalRankForUser`, including 0-mark official attempts). It shows `—` / **Rank not loaded** only while idle/unavailable or for unauthenticated visitors.
  - Lazy-loaded only on `home`, `student-leaderboard`, `student-dashboard`, and `admin-dashboard` (0 public leaderboard reads on `about`, `contact`, `privacy-policy`, `student-new-tests`, `student-practice`, `student-previous-rank`, `student-bookmarks`, `student-profile`, `teacher-dashboard`).
  - Exam API burst limits (Phase 43): separate bounded in-memory per-authenticated-UID buckets (never IP-shared) enforce `start` 15/60s, `submit` 15/60s, `review` 30/60s, and `scorecard` 30/60s before Firestore with `Retry-After`.
- **Action if quota hits**: Pause new exam launches temporarily, check Firebase Console daily usage metrics, verify no polling loops or repeated manual refreshes, and wait for midnight Pacific reset before resuming.

## 3. Real-Device QA Checklist

Verify on real phones (320px, 360px, 390px, 430px) and desktop:

- [ ] **Header & subnav**: Single sticky top `Navbar` only; Student Panel mobile sub-header sits cleanly in-flow directly underneath with zero 56px blank gap or heading overlap on **My Previous Ranks** and **Shinobi Leaderboard Arena**.
- [ ] **Scrolling & overflow**: Single document scroll (no nested scrollbar traps), zero horizontal page overflow, long Hindi & English test titles wrap cleanly.
- [ ] **Accessible controls**: Menu button, leaderboard tabs (`Daily`, `Weekly`, `Global`), **Refresh**, **Retry**, and **Scorecard** buttons are easy to tap (`>= 38–42px` height) with visible focus rings.
- [ ] **Fresh exam timer**: Opening instructions does **not** start the server timer; timer starts only after acknowledged **Start Examination** click; button disables in flight; failures display safely without advancing.
- [ ] **Last question review**: Desktop **Review Answers** and mobile **Review** open the confirmation modal with **Go Back to Test** and never auto-submit.
- [ ] **Dashboard CTA**: Shows **Browse Tests** when zero attempts or already submitted; shows **Resume Assessment** only when resuming an active, unsubmitted, non-expired session.
- [ ] **Previous Ranks**: Displays live provisional ranks (`#1 / 2`, `#2 / 2`) and percentiles (`100%`, `50%`) with zero 500-cap notices, clear Hindi loading/empty/error-retry states, and immediate clearing on account switch.
- [ ] **Global Rank honesty & zero-mark attempts**: Shows `#N` / **Top 10 global** when in Top 10, exact `#N` / **Global standing** when outside Top 10 (including 0-mark official attempts and cold direct `/student/rank` deep links), and **Unranked** only with zero official attempts.
- [ ] **Reconnect retry, answer freeze & error layout (Phase 43)**: Simulating disconnect at `0:00` freezes answers, moves the bilingual submit error out of the sticky header (never obscuring questions at 320px), performs at most one automatic reconnect retry strictly inside the 120s grace window for retryable errors, and keeps **Retry Submit** available.
- [ ] **Pre-start briefing reminder (Phase 43)**: Official briefing displays the Hindi/English reminder that resuming keeps the original server deadline and unsent answers stay device-local in the same browser.
- [ ] **Public leaderboard disclosure**: Truthful Hindi/English notice stating name, avatar, attempts, accuracy, points, and rank are publicly visible even before login appears before Google sign-in in `AuthModal` and in **Privacy Policy** section 2.


## 4. Safe Standalone Encrypted Backup & Restore Rehearsal Procedure (Phase 44)

Standalone tooling lives under `/scripts/backupRehearsalCli.ts` and `/scripts/backupRehearsalLib.ts` (never bundled into the web app or server build). Archives use authenticated **`AES-256-GCM`** encryption (`scrypt` key derivation, random salt & IV) with **no plaintext exports** and passphrases read **only** from `BACKUP_ARCHIVE_PASSPHRASE` (min 16 chars, never CLI flags, never committed or logged).

> **Important**: No live production export has been run automatically. Because Spark has **no billed buckets, no managed scheduled exports, and no PITR**, keep any operator export strictly read-only, offline, and outside the git repo.

1. **Isolated emulator rehearsal (synthetic `demo-*` only)**:
   ```bash
   FIRESTORE_EMULATOR_HOST=127.0.0.1:18758 BACKUP_ARCHIVE_PASSPHRASE='<16+ char secret>' \
     node --import tsx scripts/backupRehearsalCli.ts --rehearse-emulator \
     --source-project=demo-sanskar-backup-src --target-project=demo-sanskar-backup-dst \
     --collections=tests,testAttempts --archive=/tmp/rehearsal.enc
   ```
   Requires separate empty `demo-*` target, refuses invalid hosts/non-`demo-*` targets/duplicate restores, and verifies exact typed restoration (`Timestamp`, `GeoPoint`, `Bytes`, subcollections) via canonical SHA-256 digests.
2. **Offline archive verification**:
   ```bash
   BACKUP_ARCHIVE_PASSPHRASE='<16+ char secret>' \
     node --import tsx scripts/backupRehearsalCli.ts --verify --archive=/outside/repo/backup.enc
   ```
3. **Optional operator-initiated read-only production export** (strictly explicit, zero writes/deletes, zero restore):
   ```bash
   BACKUP_ARCHIVE_PASSPHRASE='<16+ char secret>' \
   BACKUP_VIEWER_CREDENTIALS_FILE=/outside/repo/viewer-readonly.json \
     node --import tsx scripts/backupRehearsalCli.ts --export-readonly-prod \
     --confirm-project=sanskar-x-narutoquiz --confirm-db='(default)' \
     --collections=tests,testAnswerKeys,testAttempts \
     --max-docs=5000 --archive=/outside/repo/backup.enc
   ```
   Enforces explicit collection allowlist, hard read cap (`<= 40,000`), off-repo credentials & `.enc` output paths, and paginated read-only queries (`orderBy('__name__')`). Production restore (`--restore-prod` or any non-`demo-*` target) is **unconditionally refused**.
4. **Immutability**: Never delete, overwrite, or backfill official `testAttempts` scores on production during standing refreshes or recovery drills.

### Residual Manual Checks Before Launch
- Run all 5 local emulator suites above on a machine with Firestore emulator at `127.0.0.1:18758`.
- Verify deployed Vercel/Spark environment variables, WIF OIDC settings, and live `firestore.rules` parity.
- Perform real-device QA on 320px–430px phones (including mobile Safari/in-app browser `localStorage` and Google OAuth).
- If taking an operator export, provision a dedicated least-privilege `roles/datastore.viewer` credential outside git and monitor Spark's 50k/day read quota.

## 5. Privacy & Security Verification

- Verify `testAnswerKeys/{testId}` and `examSessions/{sessionId}` are denied to students and unauthenticated callers.
- Verify students can only read their own `testAttempts` documents and cannot create or modify attempt scores client-side.
- Verify `GET /api/exams/:testId/standing` requires a valid Bearer ID token, enforces ownership and non-suspended status, excludes demo attempts, and returns **only** `{ testId, available, rank, totalParticipants, percentile, obtainedMarks, maxMarks, provisional, computedAt }` (zero peer UIDs, names, emails, answers, or `standingKey`).
- Confirm Spark (`sanskar-x-narutoquiz`) client storage and cache keys stay isolated from legacy (`strange-world-2lkcn`) keys on the same origin.

## 6. Safe Rollback Procedure

1. **Application rollback (fastest)**: In Vercel Dashboard → Deployments → select the previous known-good production deployment → **Promote / Instant Rollback**. Existing pre-Phase-40 attempts remain intact; new `standingKey` fields are optional and backward compatible.
2. **Rules rollback (only if rules changed)**: Re-deploy the last verified generated Spark rules file after validating locally with `scripts/buildSparkRules.mjs` and emulator rules tests.
3. **Emergency read/write pause**: Unpublish active tests in Admin Panel or pause the affected Vercel deployment — existing submitted `testAttempts` remain untouched and immutable.
4. **Post-rollback check**: Confirm `/api/health` returns `ok: true`, login works, existing attempts display in **My Previous Ranks**, and no secret or peer PII appears in browser network responses.
