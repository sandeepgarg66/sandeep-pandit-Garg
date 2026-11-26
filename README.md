# Sanskar-X-NarutoQuiz

Sanskar-X-NarutoQuiz is a React and Firebase assessment platform for practice, published exams, educator question banks, teacher review, result history, and leaderboards. The Express server handles AI question generation, document parsing, account administration, and trusted exam scoring.

## Run locally

Requirements: Node.js 22.13 or newer. The checked-in dependency lock is `bun.lock`.

1. Install dependencies with `bun install --frozen-lockfile`.
2. Copy `.env.example` to `.env` and fill in the server-only settings below.
3. Start the app with `bun run dev`.
4. Open the local address printed by the server.

Keep `FIREBASE_SERVICE_ACCOUNT_JSON` and `GEMINI_API_KEY` on the server only. Do not put either value in a `VITE_` variable, source file, browser storage, or AI Studio prompt. For hosted deployments, use the host's secret manager instead of committing `.env`.

## Launch gates

Official exams now use the Admin SDK server API. It sends candidates questions without answer keys, creates one server-side session per student and test, grades submissions on the server, and returns answer review after submission. The public leaderboard API returns an opaque public ID rather than a Firebase UID.

Before opening the site to real candidates:

1. Configure a service account for the same Firebase project and Firestore database as `firebase-applet-config.json`.
2. Deploy the Express server over HTTPS. A static-only hosting setup cannot serve `/api/exams/*` or `/api/leaderboard*`.
3. Run `firestore.rules` against a staging Firebase Emulator project and confirm student, teacher, admin, profile, exam, and attempt access. These local rules are not deployed automatically.
4. Exercise registration, teacher approval, test publishing, one-attempt locking, expiry, reconnect/resume, scoring, negative marking, answer review, and leaderboard updates with staging accounts.
5. Review test content for empty assessments, placeholder questions, and placeholder titles such as “Untitled Assessment” before publication. The public interface falls back to subject/topic labels, but an authorized educator or admin must correct the actual test title. Keep real student data out of staging and never clear production collections as part of verification.
6. Add and review the site's privacy notice, terms, retention, account deletion/export process, and AI-import disclosure before collecting real student data.

Gemini question generation is disabled by default with `GEMINI_QUESTION_GENERATION_ENABLED=false`. The current [Gemini API Additional Terms](https://aistudio.google.com/docs/terms) say API clients must not be directed to or likely accessed by people under 18. Confirm the intended audience is eligible before enabling the feature; manual question entry and document import do not depend on this flag.

If Admin SDK credentials are missing, official assessment endpoints return a clear service-unavailable response. Do not switch candidates back to direct Firestore exam reads or client-side score writes; that would expose answer keys and permit score tampering.

## Checks

- `bun run lint` type-checks the client and server.
- `bun run build` runs the checks and creates the Vite production bundle.
- `bun --test server/roleService.test.ts server/examService.test.ts src/lib/roleManagementRules.test.ts` runs the role, exam privacy, and permission tests.

Review bundle-size warnings and accessibility on mobile before release. Use a staging project first; do not deploy the Firestore rules or application directly to production without confirming the launch gates above.
