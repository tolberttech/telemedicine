import { defineConfig } from 'vite';

export default defineConfig({
  root: 'web',
  // Reaches Android phones from about 2018 on, including ones that never update past Chrome 70-something.
  build: { outDir: '../dist', emptyOutDir: true, target: ['chrome73', 'firefox78', 'safari13'], modulePreload: { polyfill: false }, assetsInlineLimit: 0 },
  server: { port: 5173, proxy: { '/api': { target: 'http://localhost:8080', ws: true } } },
});
