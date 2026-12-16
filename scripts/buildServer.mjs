import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(rootDir, 'dist-server');
const outFile = path.join(outDir, 'apiApp.mjs');

export async function buildServerBundle() {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  await build({
    entryPoints: [path.join(rootDir, 'server', 'apiApp.ts')],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    packages: 'external',
    sourcemap: false,
    logLevel: 'info',
    define: {
      __DISABLE_DEMO_MODE__: 'true',
      __ENABLE_LOCAL_DEMO__: 'false'
    }
  });

  if (!fs.existsSync(outFile)) {
    throw new Error(`Expected server bundle was not produced at ${outFile}`);
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  buildServerBundle().catch(err => {
    console.error('Server bundle build failed:', err);
    process.exit(1);
  });
}
