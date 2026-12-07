import path from 'node:path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
  },
  server: {
    port: 3000,
    // Fail instead of silently moving to another port: the MCID redirect URI is registered for 3000.
    strictPort: true,
    proxy: {
      // MCID sends the user back to http://localhost:3000/auth/mcdi/callback (as registered by Micro Club).
      // Forward it to the backend route that finishes the sign-in.
      '/auth/mcdi/callback': {
        target: 'http://localhost:5000',
        changeOrigin: true,
        rewrite: (p) => p.replace('/auth/mcdi/callback', '/api/auth/mcid/callback'),
      },
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
      '/uploads': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
  },
});
