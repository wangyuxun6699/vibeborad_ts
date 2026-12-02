import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

import { boardPackagesPlugin } from './scripts/board-base-packages.mjs'
import { auraStorePlugin } from './scripts/aura-store.mjs'

import { localEditorPlugin } from './scripts/local-editor.mjs'
import { workbenchReferencesPlugin } from './scripts/workbench-references.mjs'

function platformOrigin(value) {
  const url = new URL(value || 'http://127.0.0.1:8080/api/v1/')
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (!(url.protocol === 'https:' || (local && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash || !/^\/api\/v1\/?$/.test(url.pathname)) {
    throw new Error('PLATFORM_PUBLIC_API_URL must be an HTTPS URL ending in /api/v1/ (HTTP is allowed on loopback).')
  }
  return url.origin
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), auraStorePlugin(), localEditorPlugin(), workbenchReferencesPlugin(), boardPackagesPlugin()],
  resolve: { alias: { 'esplink-blufi': fileURLToPath(new URL('./integrations/EspLink/esplink-app/utils/blufi.js', import.meta.url)) } },
  optimizeDeps: { include: ['esplink-blufi'] },
  build: {
    commonjsOptions: { include: [/node_modules/, /esplink-app[/\\]utils[/\\]blufi\.js$/] },
    rollupOptions: { input: ['index.html', 'wifi-scan.html'] },
  },
  server: {
    proxy: {
      '/ops/':        'http://127.0.0.1:8089',
      '/api/v1/ops/': 'http://127.0.0.1:8089',
      '/api/v1/':     { target: platformOrigin(loadEnv(mode, process.cwd(), 'PLATFORM_').PLATFORM_PUBLIC_API_URL), changeOrigin: true },
      '/api/':        'http://127.0.0.1:8760',
      '/compile':     'http://127.0.0.1:8760',
      '/health':      'http://127.0.0.1:8760',
      '/examples':    'http://127.0.0.1:8760',
      '/preview':     'http://127.0.0.1:8760',
      '/huangshan':   'http://127.0.0.1:8771',
      '/nordic':      'http://127.0.0.1:8772',
    },
  },
}))
