import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import {
  CONFIG_FILE_NAME,
  resolveSparkPreviewConfigIfRequested
} from './prepareSparkPreview.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const defaultOutDir = path.join(rootDir, 'dist-server');
const defaultOutFile = path.join(defaultOutDir, 'apiApp.mjs');
const firebaseConfigPath = path.resolve(rootDir, CONFIG_FILE_NAME);

function createSparkConfigEsbuildPlugin(sanitizedConfig) {
  const serializedConfig = JSON.stringify(sanitizedConfig);
  return {
    name: 'spark-preview-in-memory-firebase-config',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /firebase-applet-config\.json$/ }, args => {
        if (!args.resolveDir) {
          return null;
        }
        const candidate = path.resolve(args.resolveDir, args.path);
        if (candidate === firebaseConfigPath) {
          return {
            path: candidate,
            namespace: 'spark-firebase-config'
          };
        }
        return null;
      });
      pluginBuild.onLoad({ filter: /.*/, namespace: 'spark-firebase-config' }, () => ({
        contents: serializedConfig,
        loader: 'json'
      }));
    }
  };
}

export async function buildServerBundle(options = {}) {
  const env = options.env ?? process.env;
  const sparkOutcome = resolveSparkPreviewConfigIfRequested(env);

  const outFile = options.outFile ? path.resolve(options.outFile) : defaultOutFile;
  const outDir = options.outDir ? path.resolve(options.outDir) : path.dirname(outFile);

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const plugins =
    sparkOutcome.mode === 'spark'
      ? [createSparkConfigEsbuildPlugin(sparkOutcome.config)]
      : [];

  const sparkServerConfigDefine =
    sparkOutcome.mode === 'spark'
      ? JSON.stringify({
          projectId: sparkOutcome.config.projectId,
          firestoreDatabaseId: sparkOutcome.config.firestoreDatabaseId
        })
      : 'null';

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
    plugins,
    define: {
      __DISABLE_DEMO_MODE__: 'true',
      __ENABLE_LOCAL_DEMO__: 'false',
      __SPARK_FIREBASE_CONFIG__: sparkServerConfigDefine
    }
  });

  if (!fs.existsSync(outFile)) {
    throw new Error(`Expected server bundle was not produced at ${outFile}`);
  }

  return {
    outFile,
    mode: sparkOutcome.mode,
    target: sparkOutcome.mode === 'spark' ? sparkOutcome.target : null
  };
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
