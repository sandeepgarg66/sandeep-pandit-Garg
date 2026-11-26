import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
  ],
  server: {
    host: '0.0.0.0',
    port: 3000,
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalizedId = id.replace(/\\/g, '/');
          if (
            normalizedId.includes('/node_modules/react/') ||
            normalizedId.includes('/node_modules/react-dom/') ||
            normalizedId.includes('/node_modules/scheduler/')
          ) return 'react-vendor';
          if (normalizedId.includes('/node_modules/@firebase/firestore/node_modules/re2js/')) return 'firebase-regex';
          if (
            normalizedId.includes('/node_modules/@firebase/firestore/') ||
            normalizedId.includes('/node_modules/firebase/firestore/')
          ) return 'firebase-firestore';
          if (
            normalizedId.includes('/node_modules/@firebase/auth/') ||
            normalizedId.includes('/node_modules/firebase/auth/')
          ) return 'firebase-auth';
          if (normalizedId.includes('/node_modules/@firebase/')) return 'firebase-core';
        }
      }
    }
  },
});
