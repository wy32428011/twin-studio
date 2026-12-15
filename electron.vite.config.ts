import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

const developmentCsp: Plugin = {
  name: 'twin-development-csp',
  transformIndexHtml(html, context) {
    return context.server
      ? html
          .replace("script-src 'self' 'wasm-unsafe-eval';", "script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline';")
          .replace(
            "connect-src 'self' twin-asset: twin-history: blob: data:;",
            "connect-src 'self' twin-asset: twin-history: blob: data: ws://localhost:* ws://127.0.0.1:*;"
          )
      : html;
  }
};

const alias = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@engine': resolve(__dirname, 'src/engine'),
  '@renderer': resolve(__dirname, 'src/renderer/src')
};

export default defineConfig({
  main: {
    resolve: { alias },
    plugins: [externalizeDepsPlugin({ exclude: ['@linkiez/dxf-renew'] })],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          'history-worker': resolve(__dirname, 'src/main/services/history/worker.ts'),
          'dxf-validator': resolve(__dirname, 'src/main/services/export/dxf-validator.ts')
        }
      }
    }
  },
  preload: { resolve: { alias }, plugins: [externalizeDepsPlugin()] },
  renderer: { resolve: { alias }, plugins: [developmentCsp, react()] }
});
