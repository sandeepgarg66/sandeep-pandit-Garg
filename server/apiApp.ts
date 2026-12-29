import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import {
  createVerifiedAdminExamStore,
  createVerifiedRoleStoreForCaller,
  loadFirebaseConfig,
  verifyAdminSdkReadiness,
  verifyCallerFirebaseIdToken,
  type RoleStoreAdapter,
  type VerifiedCallerToken
} from './firebaseAdmin.ts';
import {
  RoleServiceHttpError,
  executeChangeRole,
  executeChangeStatus,
  executeDeleteUserAccount,
  executeGetAuthMetadata,
  executeReviewTeacherRequest
} from './roleService.ts';
import { executeGenerateQuestions } from './geminiQuestionService.ts';
import { executeParseQuestionFile } from './documentImportService.ts';
import { executeSubmitContactMessage } from './contactService.ts';
import {
  executeGetSubmittedExamReview,
  executeGetSubmittedScorecard,
  executeStartOfficialExam,
  executeSubmitOfficialExam,
  type ExamStoreAdapter
} from './examEngineService.ts';
import {
  executeGetTestStanding,
  executeGetTestStandingsPage
} from './testStandingService.ts';
import {
  createExamBurstLimiter,
  type ExamBurstEndpoint,
  type ExamBurstLimiter
} from './examBurstLimiter.ts';
import {
  createVerifiedSparkExamStore,
  resolveSparkPreviewMode,
  verifySparkExamStoreReadiness
} from './sparkExamStore.ts';

export interface ApiAppDependencies {
  verifyIdToken?: (idToken: string) => Promise<VerifiedCallerToken>;
  createRoleStore?: (callerIdToken: string) => RoleStoreAdapter | Promise<RoleStoreAdapter>;
  createExamStore?: () => ExamStoreAdapter | null | Promise<ExamStoreAdapter | null>;
  isAdminSdkConfigured?: () => boolean | Promise<boolean>;
  examBurstLimiter?: ExamBurstLimiter;
}

function defaultCreateExamStore(): Promise<ExamStoreAdapter | null> {
  const sparkMode = resolveSparkPreviewMode();
  if (sparkMode.mode === 'active') {
    return createVerifiedSparkExamStore();
  }
  if (sparkMode.mode === 'blocked') {
    return Promise.resolve(null);
  }
  return createVerifiedAdminExamStore();
}

function defaultIsAdminSdkConfigured(): Promise<boolean> {
  const sparkMode = resolveSparkPreviewMode();
  if (sparkMode.mode === 'active') {
    return verifySparkExamStoreReadiness();
  }
  if (sparkMode.mode === 'blocked') {
    return Promise.resolve(false);
  }
  return verifyAdminSdkReadiness();
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token || null;
}

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'Server Gateway';
}

function sanitizeAuthVerificationError(err: unknown): string {
  const raw = err instanceof Error ? err.message : '';
  if (/failed to fetch|public keys|network|timeout|econn/i.test(raw)) {
    return 'Unauthorized: Unable to verify sign-in session right now. Please try again.';
  }
  if (/expired/i.test(raw)) {
    return 'Unauthorized: Your sign-in session has expired. Please sign in again.';
  }
  return 'Unauthorized: Invalid or expired sign-in token.';
}

async function authenticateRequest(
  req: Request,
  verifyIdTokenFn: (idToken: string) => Promise<VerifiedCallerToken>,
  createRoleStoreFn: (callerIdToken: string) => RoleStoreAdapter | Promise<RoleStoreAdapter>
) {
  const token = extractBearerToken(req);
  if (!token) {
    throw new RoleServiceHttpError(401, 'Unauthorized: Missing Bearer Firebase ID token.');
  }
  try {
    const callerToken = await verifyIdTokenFn(token);
    const store = await createRoleStoreFn(token);
    return { callerToken, store };
  } catch (err) {
    throw new RoleServiceHttpError(401, sanitizeAuthVerificationError(err));
  }
}

async function authenticateExamToken(
  req: Request,
  verifyIdTokenFn: (idToken: string) => Promise<VerifiedCallerToken>
): Promise<VerifiedCallerToken> {
  const token = extractBearerToken(req);
  if (!token) {
    throw new RoleServiceHttpError(401, 'Unauthorized: Missing Bearer Firebase ID token.');
  }
  try {
    return await verifyIdTokenFn(token);
  } catch (err) {
    throw new RoleServiceHttpError(401, sanitizeAuthVerificationError(err));
  }
}

function enforceExamBurstLimit(
  res: Response,
  limiter: ExamBurstLimiter,
  endpoint: ExamBurstEndpoint,
  uid: string
): boolean {
  const result = limiter.consume(endpoint, uid);
  if (result.allowed) return true;
  res.set('Retry-After', String(result.retryAfterSeconds));
  res.status(429).json({
    error: `Too many requests for this action. Please wait ${result.retryAfterSeconds} second(s) and retry.`
  });
  return false;
}

export function createApiApp(deps?: ApiAppDependencies): Express {
  const app = express();
  const verifyIdTokenFn = deps?.verifyIdToken ?? verifyCallerFirebaseIdToken;
  const createRoleStoreFn = deps?.createRoleStore ?? createVerifiedRoleStoreForCaller;
  const createExamStoreFn = deps?.createExamStore ?? defaultCreateExamStore;
  const isAdminSdkConfiguredFn = deps?.isAdminSdkConfigured ?? defaultIsAdminSdkConfigured;
  const examBurstLimiter = deps?.examBurstLimiter ?? createExamBurstLimiter();

  app.use('/api/questions/parse-file', express.json({ limit: '12mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      if (req.body !== undefined && (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body))) {
        res.status(400).json({ error: 'Request body must be a JSON object.' });
        return;
      }
    }
    next();
  });

  app.get('/api/health', async (_req: Request, res: Response) => {
    let adminReady = false;
    try {
      adminReady = Boolean(await isAdminSdkConfiguredFn());
    } catch {
      adminReady = false;
    }
    const cfg = loadFirebaseConfig();
    res.json({
      ok: true,
      service: 'Sanskar-X-NarutoQuiz Auth & Role API',
      adminSdkConfigured: adminReady,
      projectId: cfg.projectId,
      firestoreDatabaseId: cfg.firestoreDatabaseId
    });
  });

  app.post('/api/contact', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const token = extractBearerToken(req);
      let callerUid: string | undefined;
      if (token) {
        try {
          const verified = await verifyIdTokenFn(token);
          callerUid = verified.uid;
        } catch {
          // Allow submission to proceed even if stale client token expired, without attaching callerUid
        }
      }
      const result = await executeSubmitContactMessage({
        body: req.body || {},
        callerUid,
        callerIdToken: callerUid && token ? token : undefined
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/exams/:testId/standings', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { callerToken } = await authenticateRequest(req, verifyIdTokenFn, createRoleStoreFn);
      const examStore = await createExamStoreFn();
      const cfg = loadFirebaseConfig();
      const rawPage = Number(req.query.page);
      const rawPageSize = Number(req.query.pageSize);
      const result = await executeGetTestStandingsPage({
        callerToken,
        examStore,
        testId: String(req.params.testId || ''),
        scopeKey: `${cfg.projectId}|${cfg.firestoreDatabaseId}`,
        page: Number.isFinite(rawPage) ? rawPage : undefined,
        pageSize: Number.isFinite(rawPageSize) ? rawPageSize : undefined
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/ai/generate-questions', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { callerToken, store } = await authenticateRequest(req, verifyIdTokenFn, createRoleStoreFn);
      const result = await executeGenerateQuestions({
        callerToken,
        store,
        body: req.body || {}
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/questions/parse-file', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { callerToken, store } = await authenticateRequest(req, verifyIdTokenFn, createRoleStoreFn);
      const result = await executeParseQuestionFile({
        callerToken,
        store,
        body: req.body || {}
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/admin/users/auth-metadata', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { callerToken, store } = await authenticateRequest(req, verifyIdTokenFn, createRoleStoreFn);
      const result = await executeGetAuthMetadata({ callerToken, store });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/users/change-role', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { callerToken, store } = await authenticateRequest(req, verifyIdTokenFn, createRoleStoreFn);
      const result = await executeChangeRole({
        callerToken,
        store,
        body: req.body || {},
        ipAddress: getClientIp(req)
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/users/change-status', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { callerToken, store } = await authenticateRequest(req, verifyIdTokenFn, createRoleStoreFn);
      const result = await executeChangeStatus({
        callerToken,
        store,
        body: req.body || {},
        ipAddress: getClientIp(req)
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post(
    '/api/admin/users/review-teacher-request',
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { callerToken, store } = await authenticateRequest(req, verifyIdTokenFn, createRoleStoreFn);
        const result = await executeReviewTeacherRequest({
          callerToken,
          store,
          body: req.body || {},
          ipAddress: getClientIp(req)
        });
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  app.post('/api/exams/:testId/start', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const callerToken = await authenticateExamToken(req, verifyIdTokenFn);
      if (!enforceExamBurstLimit(res, examBurstLimiter, 'start', callerToken.uid)) return;
      const examStore = await createExamStoreFn();
      const result = await executeStartOfficialExam({
        callerToken,
        examStore,
        testId: String(req.params.testId || '')
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/exams/:testId/submit', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const callerToken = await authenticateExamToken(req, verifyIdTokenFn);
      if (!enforceExamBurstLimit(res, examBurstLimiter, 'submit', callerToken.uid)) return;
      const examStore = await createExamStoreFn();
      const result = await executeSubmitOfficialExam({
        callerToken,
        examStore,
        testId: String(req.params.testId || ''),
        body: req.body || {}
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/exams/:testId/review', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const callerToken = await authenticateExamToken(req, verifyIdTokenFn);
      if (!enforceExamBurstLimit(res, examBurstLimiter, 'review', callerToken.uid)) return;
      const examStore = await createExamStoreFn();
      const result = await executeGetSubmittedExamReview({
        callerToken,
        examStore,
        testId: String(req.params.testId || '')
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/exams/:testId/scorecard', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const callerToken = await authenticateExamToken(req, verifyIdTokenFn);
      if (!enforceExamBurstLimit(res, examBurstLimiter, 'scorecard', callerToken.uid)) return;
      const examStore = await createExamStoreFn();
      const result = await executeGetSubmittedScorecard({
        callerToken,
        examStore,
        testId: String(req.params.testId || '')
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/exams/:testId/standing', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { callerToken } = await authenticateRequest(req, verifyIdTokenFn, createRoleStoreFn);
      const examStore = await createExamStoreFn();
      const cfg = loadFirebaseConfig();
      const result = await executeGetTestStanding({
        callerToken,
        examStore,
        testId: String(req.params.testId || ''),
        scopeKey: `${cfg.projectId}|${cfg.firestoreDatabaseId}`
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/users/delete-account', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { callerToken, store } = await authenticateRequest(req, verifyIdTokenFn, createRoleStoreFn);
      const result = await executeDeleteUserAccount({
        callerToken,
        store,
        body: req.body || {},
        ipAddress: getClientIp(req)
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (req.path !== '/api' && !req.path.startsWith('/api/')) {
      next(err);
      return;
    }
    if (err instanceof RoleServiceHttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err && typeof err === 'object') {
      const errType = (err as { type?: string }).type;
      const errStatus = (err as { status?: number }).status;
      if (errType === 'entity.too.large' || errStatus === 413) {
        res.status(413).json({ error: 'Request payload exceeds the maximum allowed size limit.' });
        return;
      }
      if (errType === 'entity.parse.failed' || (err instanceof SyntaxError && errStatus === 400)) {
        res.status(400).json({ error: 'Invalid JSON request body.' });
        return;
      }
    }
    const errSummary = err instanceof Error ? err.message : 'Unexpected error';
    console.error('API route error:', req.method, req.path, errSummary);
    res.status(500).json({ error: 'Internal server error. Please try again shortly.' });
  });

  return app;
}
