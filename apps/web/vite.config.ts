import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'crm-offline-shell',
      apply: 'build',
      enforce: 'post',
      generateBundle: {
        order: 'post',
        handler(_, bundle) {
          // Link unfurlers generally do not run the SPA. Nginx inserts this small,
          // workspace-wide metadata fragment before serving public pages.
          const index = bundle['index.html'];
          if (index?.type !== 'asset') throw new Error('Missing application shell');
          const publicPage = String(index.source)
            .replace(/<meta name="description"[^>]*>/, '')
            .replace(/<link rel="icon"[^>]*>/, '')
            .replace(
              '<title>CRM Studio</title>',
              '<!--# block name="defaultTitle" --><title>CRM Studio</title><!--# endblock --><!--# include virtual="/api/v1/public/site-branding/head" stub="defaultTitle" -->',
            );
          this.emitFile({ type: 'asset', fileName: 'share.html', source: publicPage });
          const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
          const shell = read('offline.html');
          const digest = createHash('sha256').update(shell).digest();
          const release = createHash('sha256')
            .update(Object.keys(bundle).sort().join('\n'))
            .update(read('index.html'))
            .update(shell)
            .update(read('sw.js'))
            .update(read('public/manifest.webmanifest'))
            .digest('hex');
          this.emitFile({ type: 'asset', fileName: 'assets/offline-' + digest.toString('hex') + '.html', source: shell });
          this.emitFile({
            type: 'asset',
            fileName: 'sw.js',
            source: read('sw.js')
              .replace('__RELEASE__', release)
              .replace('__DIGEST__', digest.toString('hex'))
              .replace('__INTEGRITY__', digest.toString('base64')),
          });
        },
      },
    },
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom'],
          'tanstack-vendor': ['@tanstack/react-query'],
          'lucide-vendor': ['lucide-react'],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/.well-known/oauth-': process.env.VITE_API_TARGET || 'http://localhost:4000',
      '/mcp': process.env.VITE_API_TARGET || 'http://localhost:4000',
      '/api': {
        target: process.env.VITE_API_TARGET || 'http://localhost:4000',
        changeOrigin: true,
      },
      '/health': {
        target: process.env.VITE_API_TARGET || 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
});
