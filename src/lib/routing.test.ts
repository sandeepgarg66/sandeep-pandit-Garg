import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SECTION_TO_PATH,
  buildStudentRankPath,
  parseStudentRankTarget,
  resolveSectionFromPath,
  resolvePublicPath
} from './routing';

test('resolveSectionFromPath resolves all public and protected app routes directly', () => {
  assert.equal(resolveSectionFromPath('/'), 'home');
  assert.equal(resolveSectionFromPath('/practice'), 'student-practice');
  assert.equal(resolveSectionFromPath('/practice/'), 'student-practice');
  assert.equal(resolveSectionFromPath('/new-tests'), 'student-new-tests');
  assert.equal(resolveSectionFromPath('/leaderboard'), 'student-leaderboard');
  assert.equal(resolveSectionFromPath('/contact'), 'contact');
  assert.equal(resolveSectionFromPath('/about'), 'about');
  assert.equal(resolveSectionFromPath('/privacy-policy'), 'privacy-policy');
  assert.equal(resolveSectionFromPath('/student'), 'student-dashboard');
  assert.equal(resolveSectionFromPath('/student/performance'), 'student-performance');
  assert.equal(resolveSectionFromPath('/student/rank'), 'student-previous-rank');
  assert.equal(resolveSectionFromPath('/student/bookmarks'), 'student-bookmarks');
  assert.equal(resolveSectionFromPath('/student/profile'), 'student-profile');
  assert.equal(resolveSectionFromPath('/teacher'), 'teacher-dashboard');
  assert.equal(resolveSectionFromPath('/teacher-pending'), 'teacher-pending');
  assert.equal(resolveSectionFromPath('/admin'), 'admin-dashboard');
});

test('resolveSectionFromPath returns not-found for unknown URLs instead of silently showing home', () => {
  assert.equal(resolveSectionFromPath('/does-not-exist'), 'not-found');
  assert.equal(resolveSectionFromPath('/practice/unknown-subpage'), 'not-found');
  assert.equal(resolveSectionFromPath('/random/404/path'), 'not-found');
});

test('vercel.json configures SPA rewrite to index.html while preserving explicit /api depth handlers and /assets/*', () => {
  const vercelPath = path.resolve(process.cwd(), 'vercel.json');
  const parsed = JSON.parse(fs.readFileSync(vercelPath, 'utf-8'));

  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'api/index.js')), true);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'api/[first].js')), true);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'api/[first]/[second].js')), true);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'api/[first]/[second]/[third].js')), true);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'api/[...all].js')), false);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'api/[...all].ts')), false);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'api/index.ts')), false);
  assert.equal(parsed.functions?.['api/index.js']?.includeFiles, 'firebase-applet-config.json');
  assert.equal(parsed.functions?.['api/[first].js']?.includeFiles, 'firebase-applet-config.json');
  assert.equal(parsed.functions?.['api/[first]/[second].js']?.includeFiles, 'firebase-applet-config.json');
  assert.equal(
    parsed.functions?.['api/[first]/[second]/[third].js']?.includeFiles,
    'firebase-applet-config.json'
  );

  assert.ok(Array.isArray(parsed.rewrites) && parsed.rewrites.length >= 1);
  const pathStrippingApiRewrite = parsed.rewrites.find(
    (r: { source?: string; destination?: string }) =>
      typeof r.source === 'string' && r.source.includes('/api/') && r.destination === '/api'
  );
  assert.equal(
    pathStrippingApiRewrite,
    undefined,
    'vercel.json must not strip /api/* paths into /api'
  );

  const spaRewrite = parsed.rewrites.find((r: { destination?: string }) => r.destination === '/index.html');
  assert.ok(spaRewrite, 'Expected SPA rewrite to /index.html');

  const matcher = new RegExp(`^${spaRewrite.source}$`);
  for (const routePath of Object.values(SECTION_TO_PATH)) {
    assert.equal(matcher.test(routePath), true, `Expected Vercel SPA rewrite to match ${routePath}`);
  }
  assert.equal(matcher.test('/unknown-route'), true);

  assert.equal(matcher.test('/api'), false);
  assert.equal(matcher.test('/api/health'), false);
  assert.equal(matcher.test('/api/contact'), false);
  assert.equal(matcher.test('/api/exams/test-123/start'), false);
  assert.equal(matcher.test('/api/exams/test-123/submit'), false);
  assert.equal(matcher.test('/api/exams/test-123/review'), false);
  assert.equal(matcher.test('/api/ai/generate-questions'), false);
  assert.equal(matcher.test('/api/admin/users/auth-metadata'), false);
  assert.equal(matcher.test('/assets/index-abc123.js'), false);
  assert.equal(matcher.test('/assets/logo.png'), false);
});

test('TestResultScreen narrows SanitizedExamQuestion cleanly without unsafe Question casts', () => {
  const resultScreenPath = path.resolve(process.cwd(), 'src/components/ExamEngine/TestResultScreen.tsx');
  const source = fs.readFileSync(resultScreenPath, 'utf-8');
  assert.equal(source.includes('as Question'), false, 'TestResultScreen must not cast sanitized questions as Question');
  assert.equal(source.includes('hasRevealedQuestionKey'), true);
});

test('resolvePublicPath converts internal tokens and paths to canonical user-facing public URLs', () => {
  // Internal tokens
  assert.equal(resolvePublicPath('student-performance'), '/student/performance');
  assert.equal(resolvePublicPath('/student-performance'), '/student/performance');
  assert.equal(resolvePublicPath('student-bookmarks'), '/student/bookmarks');
  assert.equal(resolvePublicPath('/student-bookmarks'), '/student/bookmarks');
  assert.equal(resolvePublicPath('student-dashboard'), '/student');
  assert.equal(resolvePublicPath('/student-dashboard'), '/student');
  assert.equal(resolvePublicPath('student-profile'), '/student/profile');
  assert.equal(resolvePublicPath('student-previous-rank'), '/student/rank');
  assert.equal(resolvePublicPath('student-new-tests'), '/new-tests');
  assert.equal(resolvePublicPath('student-practice'), '/practice');
  assert.equal(resolvePublicPath('student-leaderboard'), '/leaderboard');
  assert.equal(resolvePublicPath('teacher-dashboard'), '/teacher');
  assert.equal(resolvePublicPath('/teacher-dashboard'), '/teacher');
  assert.equal(resolvePublicPath('teacher-pending'), '/teacher-pending');
  assert.equal(resolvePublicPath('admin-dashboard'), '/admin');
  assert.equal(resolvePublicPath('/admin-dashboard'), '/admin');

  // Already canonical paths
  assert.equal(resolvePublicPath('/student/performance'), '/student/performance');
  assert.equal(resolvePublicPath('/teacher'), '/teacher');
  assert.equal(resolvePublicPath('/admin'), '/admin');
  assert.equal(resolvePublicPath('/'), '/');

  // Empty / undefined
  assert.equal(resolvePublicPath(''), '/');
  assert.equal(resolvePublicPath(undefined), '/');
});

test('Phase 49: rank deep-link helpers build, parse, and sanitize stable test/attempt targets', () => {
  assert.equal(buildStudentRankPath(), '/student/rank');
  assert.equal(buildStudentRankPath({ testId: 'ras-mock-2026' }), '/student/rank?testId=ras-mock-2026');
  assert.equal(
    buildStudentRankPath({ testId: 'ras-mock-2026', attemptId: 'att_ras-mock-2026_u1' }),
    '/student/rank?testId=ras-mock-2026&attemptId=att_ras-mock-2026_u1'
  );
  // Unsafe IDs rejected cleanly
  assert.equal(buildStudentRankPath({ testId: '../bad/path' }), '/student/rank');
  assert.equal(
    buildStudentRankPath({ testId: 'ras-mock-2026', attemptId: 'bad attempt!' }),
    '/student/rank?testId=ras-mock-2026'
  );

  // Parsing query strings and hash-query URLs
  assert.deepEqual(
    parseStudentRankTarget('?testId=ras-mock-2026&attemptId=att_123'),
    { testId: 'ras-mock-2026', attemptId: 'att_123' }
  );
  assert.deepEqual(
    parseStudentRankTarget('', '#/student/rank?testId=test_abc'),
    { testId: 'test_abc' }
  );
  assert.equal(parseStudentRankTarget('?testId=../../secret'), null);
  assert.equal(parseStudentRankTarget('?attemptId=only_attempt'), null);
  assert.equal(parseStudentRankTarget(''), null);

  // resolveSectionFromPath ignores query strings in pathname and hash
  assert.equal(resolveSectionFromPath('/student/rank', '#/student/rank?testId=test_abc'), 'student-previous-rank');
  assert.equal(resolveSectionFromPath('/student/rank?testId=test_abc'), 'student-previous-rank');
});
