
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-ignore
import legacy from '@vitejs/plugin-legacy';
import { fileURLToPath, URL } from 'url';
// @ts-ignore: 零依赖的本地代理服务，开发模式直接复用其 handler
import { proxyHandler } from './scripts/douban-proxy.mjs';

const localProxyPlugin = {
  name: 'streamhub-local-proxy',
  configureServer(server: any) {
    server.middlewares.use((req: any, res: any, next: any) => {
      const pathname = (req.url || '').split('?')[0];
      if (pathname === '/api/proxy' || pathname === '/api/douban' || pathname === '/api/health') {
        proxyHandler(req, res);
        return;
      }
      next();
    });
  }
};

export default defineConfig({
  // 关键修改：Electron 环境下必须使用相对路径 './'，否则加载不到资源
  base: './', 
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./', import.meta.url))
    }
  },
  plugins: [
    localProxyPlugin,
    react(),
    legacy({
      targets: ['android >= 4.4', 'chrome >= 30', 'ios >= 9', 'ie >= 11'],
      additionalLegacyPolyfills: ['regenerator-runtime/runtime']
    })
  ],
  build: {
    outDir: 'dist',
    target: 'es2015',
    minify: 'terser',
    rollupOptions: {
      // 强制所有代码打进单一 chunk，配合 build-inline.mjs 内联后可 file:// 直接打开
      output: {
        inlineDynamicImports: true
      }
    }
  },
  server: {
    host: true
  }
});
