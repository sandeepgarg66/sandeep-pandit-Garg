import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  canBeginExamClick,
  findResumableOfficialTest,
  hasAcknowledgedServerSession,
  isStoredSessionResumable,
  resolveBriefingQuestionCount,
  resolveDashboardPrimaryCta,
  resolveLastQuestionPrimaryAction,
  resolvePostSubmissionNavigation,
  shouldCallStartApiOnBeginExam,
  shouldCreateServerSessionInInstructions,
  type StoredSessionLike
} from './examUiFlow.ts';

const NOW_MS = 1_750_000_000_000;

test('fresh official attempt shows briefing before creating server session and calls /start only on Start Examination', () => {
  assert.equal(
    shouldCreateServerSessionInInstructions({ isDemo: false, hasStoredResumableSession: false }),
    false
  );
  assert.equal(
    shouldCallStartApiOnBeginExam({ isDemo: false, startedAt: '', serverDeadlineMs: 0 }),
    true
  );
});

test('resumable official session recovers server deadline without resetting or duplicating /start on begin', () => {
  const activeSession: StoredSessionLike = {
    testId: 'test-1',
    studentId: 'stu-1',
    startedAt: '2026-01-01T10:00:00.000Z',
    serverDeadlineMs: NOW_MS + 60_000,
    isSubmitted: false
  };

  assert.equal(isStoredSessionResumable(activeSession, NOW_MS), true);
  assert.equal(
    shouldCreateServerSessionInInstructions({ isDemo: false, hasStoredResumableSession: true }),
    true
  );
  assert.equal(
    hasAcknowledgedServerSession({
      startedAt: activeSession.startedAt,
      serverDeadlineMs: activeSession.serverDeadlineMs
    }),
    true
  );
  assert.equal(
    shouldCallStartApiOnBeginExam({
      isDemo: false,
      startedAt: activeSession.startedAt,
      serverDeadlineMs: activeSession.serverDeadlineMs
    }),
    false
  );
});

test('demo tests never invoke server /start in instructions or begin', () => {
  assert.equal(
    shouldCreateServerSessionInInstructions({ isDemo: true, hasStoredResumableSession: false }),
    false
  );
  assert.equal(
    shouldCreateServerSessionInInstructions({ isDemo: true, hasStoredResumableSession: true }),
    false
  );
  assert.equal(
    shouldCallStartApiOnBeginExam({ isDemo: true, startedAt: '', serverDeadlineMs: 0 }),
    false
  );
});

test('Start Examination button blocks unchecked agreement, offline server, and duplicate in-flight starts', () => {
  assert.equal(
    canBeginExamClick({
      agreed: false,
      isDemo: false,
      officialExamServerStatus: 'ready',
      isStartingExam: false
    }),
    false
  );
  assert.equal(
    canBeginExamClick({
      agreed: true,
      isDemo: false,
      officialExamServerStatus: 'ready',
      isStartingExam: true
    }),
    false
  );
  assert.equal(
    canBeginExamClick({
      agreed: true,
      isDemo: false,
      officialExamServerStatus: 'unavailable',
      isStartingExam: false
    }),
    false
  );
  assert.equal(
    canBeginExamClick({
      agreed: true,
      isDemo: false,
      officialExamServerStatus: 'ready',
      isStartingExam: false
    }),
    true
  );
  assert.equal(
    canBeginExamClick({
      agreed: true,
      isDemo: true,
      officialExamServerStatus: 'unavailable',
      isStartingExam: false
    }),
    true
  );
});

test('briefing question count uses declared totalQuestions for chunked tests before /start loads questions', () => {
  assert.equal(resolveBriefingQuestionCount({ questions: [], totalQuestions: 5 }), 5);
  assert.equal(
    resolveBriefingQuestionCount({ questions: [{ id: 'q1' }, { id: 'q2' }], totalQuestions: 5 }),
    2
  );
  assert.equal(resolveBriefingQuestionCount({ questions: [], totalQuestions: 0 }), 0);
});

test('last question primary button opens review confirmation modal and never calls save_and_next', () => {
  assert.equal(
    resolveLastQuestionPrimaryAction({ isLastQuestion: false, isSubmitting: false }),
    'save_and_next'
  );
  assert.equal(
    resolveLastQuestionPrimaryAction({ isLastQuestion: true, isSubmitting: false }),
    'open_review_modal'
  );
  assert.equal(
    resolveLastQuestionPrimaryAction({ isLastQuestion: true, isSubmitting: true }),
    'disabled'
  );
});

test('dashboard CTA shows neutral Browse Tests unless actually resuming an active non-submitted session', () => {
  const catalog = [{ id: 't1' }, { id: 't2' }];

  // Zero attempts, no stored session, no active exam
  const freshMatch = findResumableOfficialTest({
    tests: catalog,
    isEligible: () => true,
    hasAttempted: () => false,
    getStoredSession: () => null,
    activeExam: null,
    nowMs: NOW_MS
  });
  assert.equal(freshMatch, null);
  assert.deepEqual(
    resolveDashboardPrimaryCta({ hasResumableTest: false, officialExamServerStatus: 'ready' }),
    { kind: 'browse', label: 'Browse Tests', disabled: false }
  );
  assert.deepEqual(
    resolveDashboardPrimaryCta({ hasResumableTest: false, officialExamServerStatus: 'unavailable' }),
    { kind: 'browse', label: 'Browse Tests', disabled: false }
  );

  // Already submitted test with lingering stored session must NOT show Resume
  const submittedMatch = findResumableOfficialTest({
    tests: catalog,
    isEligible: () => true,
    hasAttempted: (id) => id === 't1',
    getStoredSession: (id) =>
      id === 't1'
        ? {
            testId: 't1',
            studentId: 'stu-1',
            startedAt: '2026-01-01T10:00:00.000Z',
            serverDeadlineMs: NOW_MS + 60_000,
            isSubmitted: false
          }
        : null,
    activeExam: null,
    nowMs: NOW_MS
  });
  assert.equal(submittedMatch, null);

  // Expired stored session must NOT show Resume
  const expiredMatch = findResumableOfficialTest({
    tests: catalog,
    isEligible: () => true,
    hasAttempted: () => false,
    getStoredSession: (id) =>
      id === 't1'
        ? {
            testId: 't1',
            studentId: 'stu-1',
            startedAt: '2026-01-01T10:00:00.000Z',
            serverDeadlineMs: NOW_MS - 1_000,
            isSubmitted: false
          }
        : null,
    activeExam: null,
    nowMs: NOW_MS
  });
  assert.equal(expiredMatch, null);

  // Active non-submitted non-expired stored session DOES show Resume Assessment
  const resumableMatch = findResumableOfficialTest({
    tests: catalog,
    isEligible: () => true,
    hasAttempted: () => false,
    getStoredSession: (id) =>
      id === 't2'
        ? {
            testId: 't2',
            studentId: 'stu-1',
            startedAt: '2026-01-01T10:00:00.000Z',
            serverDeadlineMs: NOW_MS + 120_000,
            isSubmitted: false
          }
        : null,
    activeExam: null,
    nowMs: NOW_MS
  });
  assert.deepEqual(resumableMatch, { id: 't2' });
  assert.deepEqual(
    resolveDashboardPrimaryCta({ hasResumableTest: true, officialExamServerStatus: 'ready' }),
    { kind: 'resume', label: 'Resume Assessment', disabled: false }
  );
  assert.deepEqual(
    resolveDashboardPrimaryCta({ hasResumableTest: true, officialExamServerStatus: 'checking' }),
    { kind: 'resume', label: 'Checking Exam Service…', disabled: true }
  );
  assert.deepEqual(
    resolveDashboardPrimaryCta({ hasResumableTest: true, officialExamServerStatus: 'unavailable' }),
    { kind: 'resume', label: 'Exam Service Offline', disabled: true }
  );
});

test('UI wiring preserves Phase 37 invariants with no misleading labels or auto-submit on review', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const dashboardSrc = fs.readFileSync(
    path.join(root, 'src/components/StudentPanel/StudentDashboardHome.tsx'),
    'utf8'
  );
  const examScreenSrc = fs.readFileSync(
    path.join(root, 'src/components/ExamEngine/ExaminationScreen.tsx'),
    'utf8'
  );
  const submitModalSrc = fs.readFileSync(
    path.join(root, 'src/components/ExamEngine/SubmitConfirmationModal.tsx'),
    'utf8'
  );
  const instructionsSrc = fs.readFileSync(
    path.join(root, 'src/components/ExamEngine/TestInstructions.tsx'),
    'utf8'
  );

  assert.equal(dashboardSrc.includes('Resume Daily Assessment'), false);
  assert.ok(dashboardSrc.includes("setActiveSection('student-new-tests')"));
  assert.ok(examScreenSrc.includes("action === 'open_review_modal'"));
  assert.ok(examScreenSrc.includes('setIsSubmitModalOpen(true)'));
  assert.ok(submitModalSrc.includes('Go Back to Test'));
  assert.ok(instructionsSrc.includes('Starting Examination…'));
  assert.ok(instructionsSrc.includes('role="alert"'));
  assert.ok(instructionsSrc.includes('disabled={isStartingExam}'));
});

test('Phase 49: post-submission navigation targets test rank only on successful official submission', () => {
  assert.deepEqual(
    resolvePostSubmissionNavigation({
      isDemo: false,
      submitted: true,
      testId: 'official-test-1',
      attemptId: 'att-1'
    }),
    {
      section: 'student-previous-rank',
      path: '/student/rank?testId=official-test-1&attemptId=att-1',
      target: { testId: 'official-test-1', attemptId: 'att-1' }
    }
  );
  // Failed submission never navigates away
  assert.equal(
    resolvePostSubmissionNavigation({
      isDemo: false,
      submitted: false,
      testId: 'official-test-1',
      attemptId: 'att-1'
    }),
    null
  );
  // Demo test never navigates to official standing
  assert.equal(
    resolvePostSubmissionNavigation({
      isDemo: true,
      submitted: true,
      testId: 'demo-test-1',
      attemptId: 'att-demo'
    }),
    null
  );
  // Invalid testId refuses navigation
  assert.equal(
    resolvePostSubmissionNavigation({
      isDemo: false,
      submitted: true,
      testId: 'bad/id?x=1'
    }),
    null
  );

  // Wiring checks for View my test rank button & scorecard reachability
  const root = path.resolve(import.meta.dirname, '..', '..');
  const newTestsSrc = fs.readFileSync(path.join(root, 'src/components/NewTestsSection.tsx'), 'utf8');
  const rankSrc = fs.readFileSync(
    path.join(root, 'src/components/StudentPanel/StudentPreviousRank.tsx'),
    'utf8'
  );
  assert.ok(newTestsSrc.includes('View my test rank'));
  assert.ok(newTestsSrc.includes('attempted && !isDemo'));
  assert.ok(newTestsSrc.includes('openTestRank(test.id, pastAttempt?.id)'));
  assert.ok(rankSrc.includes('fetchOfficialTestStandingViaApi'));
  assert.ok(rankSrc.includes('Open Scorecard'));
  assert.ok(rankSrc.includes('tabIndex={-1}'));
  assert.ok(rankSrc.includes('node.focus({ preventScroll: true })'));
});

test('Phase 50: startTestInstructions reuses fresh readiness check and clears cache on server_unavailable', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const ctxSrc = fs.readFileSync(path.join(root, 'src/context/QuizContext.tsx'), 'utf8');
  assert.ok(ctxSrc.includes('retryExamServerCheck({ reuseFreshReady: true })'));
  assert.ok(ctxSrc.includes('inFlightHealthCheckRef'));
  assert.ok(ctxSrc.includes('OFFICIAL_EXAM_READINESS_FRESH_TTL_MS'));
  assert.ok(ctxSrc.includes('lastReadyCheckRef.current = null'));
});

