import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev: `npm run dev` proxies the API and realtime to a running server (FC_DEV_API, default http://localhost:3000).
const api = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.FC_DEV_API ?? 'http://localhost:3000';
export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false, assetsDir: 'assets', chunkSizeWarningLimit: 600 },
  server: { proxy: { '/api': { target: api, ws: true, changeOrigin: false } } },
});
