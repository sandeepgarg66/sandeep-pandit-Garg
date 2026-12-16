import path from 'node:path';
import express, { type Request, type Response } from 'express';
import { createApiApp } from './server/apiApp.ts';
import { verifyAdminSdkReadiness } from './server/firebaseAdmin.ts';

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = createApiApp();

  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get(/^(?!\/api(?:\/|$)).*/, (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const adminReady = await verifyAdminSdkReadiness().catch(() => false);

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Sanskar-X-NarutoQuiz server listening on http://0.0.0.0:${PORT} (AdminSDK: ${
        adminReady ? 'Configured' : 'Verified-Token REST mode'
      })`
    );
  });
}

startServer().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
