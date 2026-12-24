import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import {
  CONFIG_FILE_NAME,
  resolveSparkPreviewConfigIfRequested
} from './scripts/prepareSparkPreview.mjs';

const REPO_ROOT = path.dirname(fileURLToPath(import.meta.url));
const FIREBASE_CONFIG_PATH = path.resolve(REPO_ROOT, CONFIG_FILE_NAME);
const VIRTUAL_SPARK_CONFIG_ID = '\0spark-firebase-applet-config.mjs';

function createSparkPreviewConfigPlugin(
  sanitizedConfig: Readonly<{
    projectId: string;
    appId: string;
    apiKey: string;
    authDomain: string;
    firestoreDatabaseId: string;
    messagingSenderId: string;
    storageBucket?: string;
  }>
): Plugin {
  const serializedConfig = JSON.stringify(sanitizedConfig);
  return {
    name: 'spark-preview-in-memory-firebase-config',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (!source.includes(CONFIG_FILE_NAME)) {
        return null;
      }
      const resolved = await this.resolve(source, importer, { skipSelf: true });
      if (!resolved) {
        return null;
      }
      const cleanId = resolved.id.split('?')[0];
      if (path.resolve(cleanId) === FIREBASE_CONFIG_PATH) {
        return VIRTUAL_SPARK_CONFIG_ID;
      }
      return null;
    },
    load(id) {
      if (id === VIRTUAL_SPARK_CONFIG_ID) {
        return `export default ${serializedConfig};`;
      }
      return null;
    }
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ command }) => {
  const sparkOutcome = resolveSparkPreviewConfigIfRequested(process.env);
  const isVercelOrDisabledBuild = Boolean(
    process.env.VERCEL ||
    process.env.VERCEL_ENV ||
    process.env.VERCEL_URL ||
    process.env.VITE_DISABLE_DEMO_MODE === 'true'
  );
  const enableLocalDemo = command === 'serve' && !isVercelOrDisabledBuild;

  const plugins: Plugin[] = [react(), tailwindcss()];
  if (sparkOutcome.mode === 'spark') {
    plugins.unshift(createSparkPreviewConfigPlugin(sparkOutcome.config));
  }

  return {
    plugins,
    define: {
      __DISABLE_DEMO_MODE__: JSON.stringify(!enableLocalDemo),
      __ENABLE_LOCAL_DEMO__: JSON.stringify(enableLocalDemo),
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
    },
  };
});
