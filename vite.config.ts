import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import type { ProxyOptions } from 'vite'
import { readdir, stat, writeFile } from 'fs/promises'
import { join, relative, resolve } from 'path'
import pkg from './package.json'

/**
 * Emits `asset-manifest.json` into the client build: every output file with its
 * byte size. This is the denominator for the real (byte-accurate) update
 * progress bar — the client downloads the new build file by file and advances
 * progress by bytes actually received over bytes declared here. Without it the
 * client cannot know how much a new version weighs, so progress would be fake.
 * `index.html` is the build id: it changes whenever any hashed asset changes.
 */
function assetManifestPlugin(): Plugin {
  return {
    name: 'hermes-asset-manifest',
    apply: 'build',
    // Measure on disk in writeBundle, NOT in generateBundle: bundle chunk sizes
    // are pre-minification and disagreed with the real files, which would make
    // the progress bar lie. index.html is included because it is the shell the
    // client must re-fetch first; copy-only `public/` files (boot.js, sw.js,
    // fonts…) are added too so the denominator covers the whole new shell.
    async writeBundle(opts) {
      const outDir = resolve(__dirname, opts.dir || 'dist/client')
      const entries = await readdir(outDir, { recursive: true, withFileTypes: true })
      const files: Record<string, number> = {}
      let total = 0
      for (const entry of entries) {
        if (!entry.isFile()) continue
        const rel = relative(outDir, join(entry.parentPath, entry.name)).replaceAll('\\', '/')
        if (rel === 'asset-manifest.json') continue
        const { size } = await stat(join(outDir, rel))
        files[rel] = size
        total += size
      }
      await writeFile(join(outDir, 'asset-manifest.json'), JSON.stringify({ total, files }))
    },
  }
}

const FRONTEND_PORT = Number(process.env.HERMES_WEB_UI_FRONTEND_PORT || 8649)
const BACKEND_PORT = process.env.HERMES_WEB_UI_BACKEND_PORT || '8648'
const BACKEND = `http://127.0.0.1:${BACKEND_PORT}`

function createProxyConfig(): ProxyOptions {
  return {
    target: BACKEND,
    changeOrigin: true,
    ws: true,
    configure: (proxy) => {
      proxy.on('proxyReq', (proxyReq) => {
        proxyReq.removeHeader('origin')
        proxyReq.removeHeader('referer')
      })
      proxy.on('proxyReqWs', (proxyReq) => {
        proxyReq.removeHeader('origin')
        proxyReq.removeHeader('referer')
      })
      proxy.on('proxyRes', (proxyRes) => {
        proxyRes.headers['cache-control'] = 'no-cache'
        proxyRes.headers['x-accel-buffering'] = 'no'
      })
    },
  }
}

export default defineConfig({
  root: 'packages/client',
  base: process.env.STUDIO_BASE_PATH || '/',
  // Concurrent test/dev servers must not replace each other's optimized Vue runtime.
  cacheDir: resolve(__dirname, process.env.HERMES_WEB_UI_VITE_CACHE_DIR || 'node_modules/.vite/client'),
  plugins: [vue(), assetManifestPlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'packages/client/src'),
    },
  },
  build: {
    outDir: '../../dist/client',
    emptyOutDir: true,
    // Use esbuild for minification (much faster than terser)
    minify: 'esbuild',
    // Disable sourcemap generation for faster builds
    sourcemap: false,
    target: 'es2020',
    // Increase chunk size warning limit (default: 500KB)
    chunkSizeWarningLimit: 1000,
    // CSS code splitting for better caching
    cssCodeSplit: true,
    rollupOptions: {
      input: {
        app: resolve(__dirname, 'packages/client/index.html'),
        plugin: resolve(__dirname, 'packages/client/plugin-frame.html'),
      },
      output: {
        // Optimize chunk file names for better caching
        chunkFileNames: 'assets/js/[name]-[hash].js',
        entryFileNames: 'assets/js/[name]-[hash].js',
        assetFileNames: 'assets/[ext]/[name]-[hash].[ext]',
      },
    },
  },
  optimizeDeps: {
    // Pre-bundle all large dependencies for faster builds
    include: [
      'monaco-editor',
      'mermaid',
      'vue',
      'vue-router',
      'pinia',
      'naive-ui',
      // Worker-only imports must be ready before opening a workbook, without a page reload.
      'read-excel-file/web-worker',
    ],
  },
  server: {
    port: FRONTEND_PORT,
    strictPort: true,
    proxy: {
      '/api': createProxyConfig(),
      '/v1': createProxyConfig(),
      '/health': createProxyConfig(),
      '/upload': createProxyConfig(),
      '/socket.io': {
        target: BACKEND,
        ws: true,
      },
    },
  },
})
