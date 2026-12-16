import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// https://vitejs.dev/config/
export default defineConfig(({ command }) => {
  const isVercelOrDisabledBuild = Boolean(
    process.env.VERCEL ||
    process.env.VERCEL_ENV ||
    process.env.VERCEL_URL ||
    process.env.VITE_DISABLE_DEMO_MODE === 'true'
  );
  const enableLocalDemo = command === 'serve' && !isVercelOrDisabledBuild;

  return {
    plugins: [
      react(),
      tailwindcss(),
    ],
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
