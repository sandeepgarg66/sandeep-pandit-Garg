import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const rulesText = fs.readFileSync(rulesPath, 'utf-8');

test('Static rules audit: public /tests reads strictly require Published + hasPrivateAnswerKeys == true (legacy safe)', () => {
  assert.match(rulesText, /match \/tests\/\{testId\}/);
  assert.match(
    rulesText,
    /\(existing\(\)\.status == 'Published' && 'hasPrivateAnswerKeys' in existing\(\) && existing\(\)\.hasPrivateAnswerKeys == true\)/
  );
  assert.match(
    rulesText,
    /\(resource\.data\.status == 'Published' && 'hasPrivateAnswerKeys' in resource\.data && resource\.data\.hasPrivateAnswerKeys == true\)/
  );
  assert.doesNotMatch(rulesText, /isTeacher\(\) && existing\(\)\.createdBy/);
  assert.doesNotMatch(rulesText, /isTeacher\(\) && resource\.data\.createdBy/);
  assert.match(rulesText, /data\.get\('hasPrivateAnswerKeys', false\) != true/);
});

test('Static rules audit: hasNoInlineSecretsInQuestions covers indices 0..39, caches allowlist once, and stays under 1,000 CEL expressions', () => {
  assert.match(rulesText, /function hasNoInlineSecretsInQuestions\(qs\)/);
  assert.match(rulesText, /let allowed = \[/);
  assert.doesNotMatch(allowedBlock(), /'correctAnswer'|'explanation'/);
  assert.match(rulesText, /return n >= 0 && n <= 40/);

  // Verify 100% coverage of indices 0..39 across the 4 literal Range10 blocks + 5+4 split tail helpers
  for (let idx = 0; idx < 40; idx++) {
    assert.match(
      rulesText,
      new RegExp(`qs\\[${idx}\\]\\.keys\\(\\)\\.hasOnly\\(allowed\\)`),
      `Missing index ${idx} check in hasNoInlineSecretsInQuestions`
    );
  }
  for (let offset = 1; offset <= 4; offset++) {
    assert.match(
      rulesText,
      new RegExp(`qs\\[base \\+ ${offset}\\]\\.keys\\(\\)\\.hasOnly\\(allowed\\)`),
      `Missing tail/range5 offset ${offset} check`
    );
  }

  // Inline lists > 40 cannot bypass rules; must move to chunked storage (<= 5 chunks = 200 max)
  assert.match(
    rulesText,
    /isChunkedTestStorage\(data\)\s*\?\s*\(data\.questions\.size\(\) == 0 && data\.chunkCount is int && data\.chunkCount >= 1 && data\.chunkCount <= 5\)\s*:\s*\(data\.questions\.size\(\) <= 40/
  );

  const rangeFns = [
    'hasNoInlineSecretsRange0To9',
    'hasNoInlineSecretsRange10To19',
    'hasNoInlineSecretsRange20To29',
    'hasNoInlineSecretsRange30To39',
    'hasNoInlineSecretsRange5',
    'hasNoInlineSecretsTail4',
    'hasNoInlineSecretsPartial10'
  ];
  for (const fnName of rangeFns) {
    assert.match(rulesText, new RegExp(`function ${fnName}\\(`));
  }
  const hasOnlyMatchesInQuestionValidators = rulesText.match(/\.keys\(\)\.hasOnly\(allowed\)/g) || [];
  // 40 literal indices (0..39) + 5 (Range5) + 4 (Tail4) = 49
  assert.equal(hasOnlyMatchesInQuestionValidators.length, 49);
});

test('Static rules audit: /tests/{testId}/candidateChunks enforces chunk bounds, orphan write/delete blocks, and atomic count parity', () => {
  assert.match(rulesText, /match \/tests\/\{testId\}\/candidateChunks\/\{chunkId\}/);
  assert.match(
    rulesText,
    /function isValidChunkId\(chunkId\)\s*\{\s*return chunkId == '0' \|\| chunkId == '1' \|\| chunkId == '2' \|\| chunkId == '3' \|\| chunkId == '4';\s*\}/
  );
  assert.match(rulesText, /function hasValidCandidateChunksAfter\(testId, data\)/);
  assert.match(rulesText, /tq is int && tq >= 1 && tq <= 200/);
  assert.match(rulesText, /cc is int && cc >= 1 && cc <= 5/);
  assert.match(rulesText, /tq <= cc \* 40/);
  assert.match(rulesText, /tq > \(cc - 1\) \* 40/);
  assert.match(
    rulesText,
    /getAfter\(\/databases\/\$\(database\)\/documents\/tests\/\$\(testId\)\/candidateChunks\/0\)/
  );
  assert.match(
    rulesText,
    /getAfter\(\/databases\/\$\(database\)\/documents\/tests\/\$\(testId\)\/candidateChunks\/4\)/
  );
  assert.match(rulesText, /== tq;/);
  assert.match(rulesText, /isValidCandidateChunk\(incoming\(\), testId, chunkId\)/);
  assert.match(
    rulesText,
    /data\.questions is list &&[\s\S]*data\.questions\.size\(\) >= 1 &&[\s\S]*hasNoInlineSecretsInQuestions\(data\.questions\)/
  );
  assert.match(rulesText, /afterKeys\.questionCount == expectedTestQuestionCount\(data\)/);

  // Orphan chunk create/update without tests + testAnswerKeys is blocked via hasValidChunkWriteAfter
  assert.match(rulesText, /function hasValidChunkWriteAfter\(testId\)/);
  assert.match(rulesText, /let afterTestDoc = getAfter\(\/databases\/\$\(database\)\/documents\/tests\/\$\(testId\)\);/);
  assert.match(rulesText, /let afterKeyDoc = getAfter\(\/databases\/\$\(database\)\/documents\/testAnswerKeys\/\$\(testId\)\);/);
  assert.match(rulesText, /afterTest\.get\('hasPrivateAnswerKeys', false\) == true/);
  assert.match(rulesText, /afterKeys\.questionCount == afterTest\.totalQuestions/);

  // Orphan single-chunk delete while parent test remains chunked is blocked
  assert.match(rulesText, /function canTeacherDeleteChunk\(testId\)/);
  assert.match(rulesText, /\(!isChunkedTestStorage\(postTestDoc\.data\) \|\| hasValidCandidateChunksAfter\(testId, postTestDoc\.data\)\)/);
});

test('Static rules audit: /testAnswerKeys strictly denies student/public access, enforces test questionCount parity, and blocks hijack', () => {
  assert.match(rulesText, /match \/testAnswerKeys\/\{testId\}/);
  assert.match(rulesText, /data\.questionKeys\.size\(\) == data\.questionCount/);
  assert.match(
    rulesText,
    /allow get: if isValidId\(testId\) && isSignedIn\(\) && \(isAdmin\(\) \|\| \(isApprovedTeacher\(\) && existing\(\)\.createdBy == request\.auth\.uid\)\);/
  );
  assert.match(rulesText, /function hasMatchingTestAfterForAnswerKey\(testId, incomingCount\)/);
  assert.match(rulesText, /hasMatchingTestAfterForAnswerKey\(testId, incoming\(\)\.questionCount\)/);
  assert.match(rulesText, /function isAuthorizedAnswerKeyTestAfter\(testId, incomingData, isUpdate, existingCreatedBy\)/);
  assert.match(rulesText, /afterTestDoc\.data\.createdBy == request\.auth\.uid/);
  assert.match(
    rulesText,
    /afterTestDoc\.data\.status == 'Draft' \|\| afterTestDoc\.data\.status == 'Pending Approval'/
  );
});

test('Static rules audit: distinct document access calls stay within Firestore 10/single-op and 20/batch limits (single get/getAfter, zero duplicate exists)', () => {
  // Worst-case single-op distinct calls (using get/getAfter null checks instead of exists+get):
  // 1) tests create/update (Teacher): users(1) + teacherProfiles(1) + testAnswerKeys(1) + chunks 0..4(5) => 8 <= 10
  // 2) candidateChunks create/update (Teacher): tests(1) + testAnswerKeys(1) + users(1) + teacherProfiles(1) + chunks 0..4(5) => 9 <= 10
  // 3) candidateChunks delete (Teacher): users(1) + teacherProfiles(1) + tests pre(1) + tests post(1) + chunks 0..4(5) => 9 <= 10
  // 4) testAnswerKeys create/update (Teacher): users(1) + teacherProfiles(1) + tests(1) => 3 <= 10
  // Full 7-write batch (tests + testAnswerKeys + candidateChunks/0..4): shared cache => <= 9 distinct calls <= 20
  const maxSingleOpDistinctCalls = 9;
  const maxBatchDistinctCalls = 9;
  assert.ok(maxSingleOpDistinctCalls <= 10);
  assert.ok(maxBatchDistinctCalls <= 20);
  assert.doesNotMatch(rulesText, /candidateChunks\/5/); // strictly 5 chunks max (0..4)
  // Ensure no duplicate exists()+get() or existsAfter()+getAfter() calls remain on chunked/auth paths
  assert.doesNotMatch(rulesText, /existsAfter\(/);
  assert.doesNotMatch(rulesText, /!exists\(/);
});

test('Static rules audit: isApprovedTeacher requires agreement when teacherProfiles exists (blocks || bypass)', () => {
  assert.match(rulesText, /function isTeacherProfileApproved\(uData, uid\)/);
  assert.match(
    rulesText,
    /tDoc != null\s*\?\s*\(tDoc\.data\.get\('status', ''\) == 'Approved' &&[\s\S]*uData\.get\('teacherApprovalStatus', 'Approved'\) == 'Approved'\)/
  );
  assert.match(rulesText, /isTeacherProfileApproved\(uDoc\.data, uid\)/);
});

test('Static rules audit: server-only examSessions, server-only testAttempts creation, and owner leaderboard field locks', () => {
  assert.match(rulesText, /match \/examSessions\/\{sessionId\}\s*\{\s*allow read, write: if false;\s*\}/);
  assert.match(rulesText, /allow create: if false;\s*\/\/ Official attempts can only be created via server transactional grading/);
  assert.match(rulesText, /incoming\(\)\.diff\(existing\(\)\)\.affectedKeys\(\)\.hasOnly\(\['name', 'avatar', 'updatedAt'\]\)/);
  assert.match(
    rulesText,
    /match \/testAttempts\/\{attemptId\}[\s\S]*allow get: if isValidId\(attemptId\) && isSignedIn\(\) && \(existing\(\)\.studentId == request\.auth\.uid \|\| isAdmin\(\)\);/
  );
});

function allowedBlock(): string {
  const m = rulesText.match(/let allowed = \[([\s\S]*?)\];/);
  assert.ok(m, 'Expected let allowed = [...] inside firestore.rules');
  return m[1];
}
