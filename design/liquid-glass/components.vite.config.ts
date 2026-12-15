import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: resolve(__dirname, '../..'),
  plugins: [react(), {
    name: 'dashboard-preview-entry',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url !== '/') return next();
        response.writeHead(302, { Location: '/design/liquid-glass/components.html' });
        response.end();
      });
    },
  }],
  resolve: { dedupe: ['react', 'react-dom'] },
  server: {
    host: '127.0.0.1', port: 5227, strictPort: true, open: false,
    // 工作区和构建共用仓库根目录。生成的 HTML 不应触发整页重载并丢弃未保存的编辑。
    watch: { ignored: ['**/out/**', '**/dist/**', '**/.claude/**'] },
  },
  appType: 'mpa',
});
