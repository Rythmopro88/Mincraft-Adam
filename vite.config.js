// Configuration Vite : client dans ./client, build dans ./dist (servi par le serveur Node).
// En dev, /ws et /api sont relayés vers le serveur de salles (port 3000).
import { defineConfig } from 'vite';

const BACKEND = process.env.BACKEND_URL || 'http://localhost:3000';

export default defineConfig({
  root: 'client',
  publicDir: false,
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 1500
  },
  worker: { format: 'es' },
  server: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts: true,
    fs: { allow: ['..'] },
    proxy: {
      '/ws': { target: BACKEND, ws: true, changeOrigin: true },
      '/api': { target: BACKEND, changeOrigin: true }
    }
  },
  preview: { host: '0.0.0.0', port: 4173, allowedHosts: true }
});
