import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  // `@/` only: the tsconfig `hono` paths exist for types and must not reach the bundle.
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    // Keep the Host header so the API's origin check accepts http://localhost:5173.
    proxy: { '/api': { target: 'http://localhost:8080', changeOrigin: false } },
  },
  plugins: [tanstackStart(), viteReact(), tailwindcss()],
});
