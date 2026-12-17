import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

const apiPort = Number(process.env.PORT || 4000);

export default defineConfig({
  root: path.resolve(__dirname, 'web'),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@shared': path.resolve(__dirname, 'shared') },
  },
  server: {
    port: 5173,
    fs: { allow: [path.resolve(__dirname)] },
    proxy: {
      '/api': { target: `http://localhost:${apiPort}`, changeOrigin: false },
      '/files': { target: `http://localhost:${apiPort}`, changeOrigin: false },
    },
  },
  build: {
    outDir: path.resolve(__dirname, 'dist/web'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
  },
});
