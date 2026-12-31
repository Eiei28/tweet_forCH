import { defineConfig } from 'vite';

export default defineConfig({
  root: '.',
  // サブディレクトリ (https://eimemo.com/tweet-app/) での配置に完全対応
  base: './',
  server: {
    port: 5173,
    proxy: {
      '/wp-json': {
        target: 'https://eimemo.com',
        changeOrigin: true,
        secure: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
