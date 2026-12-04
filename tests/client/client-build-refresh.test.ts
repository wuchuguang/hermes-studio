import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../packages/client/src/api/client', () => ({
  request: vi.fn(),
}))

import {
  dismissUpdateError,
  extractEntryAssetsFromHtml,
  formatBytes,
  resetClientBuildRefreshState,
  startClientUpdate,
  startServerUpdate,
  useClientBuildRefresh,
} from '../../packages/client/src/composables/useClientBuildRefresh'

function makeStreamResponse(chunks: Uint8Array[], status = 200): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
  return new Response(stream, { status })
}

afterEach(() => {
  resetClientBuildRefreshState()
})

describe('client build refresh & update progress', () => {
  it('extracts entry scripts, modulepreloads, stylesheets and shell files from index.html', () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <script type="module" src="/assets/js/app-ABC123.js"></script>
          <link rel="modulepreload" href="/assets/js/vendor-DEF456.js?v=1">
          <link rel="modulepreload" href="/assets/js/app-ABC123.js">
          <link rel="stylesheet" href="/assets/css/app-GHI789.css">
        </head>
      </html>
    `
    expect(extractEntryAssetsFromHtml(html, '/')).toEqual([
      'assets/js/app-ABC123.js',
      'assets/js/vendor-DEF456.js',
      'assets/css/app-GHI789.css',
      'boot.js',
      'manifest.webmanifest',
    ])

    const prefixedHtml = `
      <script type="module" src="/studio/assets/js/app-XYZ.js"></script>
    `
    expect(extractEntryAssetsFromHtml(prefixedHtml, '/studio')).toEqual([
      'assets/js/app-XYZ.js',
      'boot.js',
      'manifest.webmanifest',
    ])
  })

  it('formats byte sizes cleanly', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(1.5 * 1024 * 1024)).toBe('1.50 MB')
  })

  it('streams entry assets with byte-accurate progress from asset-manifest and reloads at 100%', async () => {
    const state = useClientBuildRefresh()
    const html = `
      <script type="module" src="/assets/js/app-new.js"></script>
      <link rel="stylesheet" href="/assets/css/app-new.css">
    `
    const manifest = {
      total: 5000,
      files: {
        'index.html': 200,
        'assets/js/app-new.js': 1000,
        'assets/css/app-new.css': 500,
        'boot.js': 200,
        'manifest.webmanifest': 100,
      },
    }

    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/') return new Response(html, { status: 200 })
      if (url === '/assets/js/app-new.js') {
        return makeStreamResponse([new Uint8Array(400), new Uint8Array(600)])
      }
      if (url === '/assets/css/app-new.css') {
        return makeStreamResponse([new Uint8Array(500)])
      }
      if (url === '/boot.js') {
        return makeStreamResponse([new Uint8Array(200)])
      }
      if (url === '/manifest.webmanifest') {
        return makeStreamResponse([new Uint8Array(100)])
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const reloadFn = vi.fn()

    const ok = await startClientUpdate({
      fetchFn,
      fetchBuildInfoFn: async () => ({ buildId: 'assets/js/app-new.js', manifest }),
      reloadFn,
      completeDelayMs: 0,
    })

    expect(ok).toBe(true)
    expect(state.phase.value).toBe('applying')
    expect(state.progress.value).toBe(100)
    // Entry shell denominator = 200 + 1000 + 500 + 200 + 100 = 2000 (not 5000 full dist)
    expect(state.totalBytes.value).toBe(2000)
    expect(state.loadedBytes.value).toBe(2000)
    expect(state.completedFiles.value).toBe(5)
    expect(state.totalFiles.value).toBe(5)
    expect(reloadFn).toHaveBeenCalledTimes(1)
  })

  it('falls back to file-count progress when manifest is unavailable', async () => {
    const state = useClientBuildRefresh()
    const html = `<script type="module" src="/assets/js/app-dev.js"></script>`
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/') return new Response(html, { status: 200 })
      return makeStreamResponse([new Uint8Array(128)])
    }) as unknown as typeof fetch
    const reloadFn = vi.fn()

    const ok = await startClientUpdate({
      fetchFn,
      fetchBuildInfoFn: async () => ({ buildId: 'assets/js/app-dev.js', manifest: null }),
      reloadFn,
      completeDelayMs: 0,
    })

    expect(ok).toBe(true)
    expect(state.progress.value).toBe(100)
    expect(state.totalBytes.value).toBe(0)
    expect(state.completedFiles.value).toBe(4)
    expect(state.totalFiles.value).toBe(4)
    expect(reloadFn).toHaveBeenCalledTimes(1)
  })

  it('surfaces errors cleanly and allows dismissing back to available state', async () => {
    const state = useClientBuildRefresh()
    state.newBuildAvailable.value = true

    const fetchFn = vi.fn(async () => new Response('boom', { status: 500 })) as unknown as typeof fetch
    const reloadFn = vi.fn()

    const ok = await startClientUpdate({
      fetchFn,
      fetchBuildInfoFn: async () => ({ buildId: 'assets/js/x.js', manifest: null }),
      reloadFn,
      completeDelayMs: 0,
    })

    expect(ok).toBe(false)
    expect(state.phase.value).toBe('error')
    expect(state.errorMessage.value).toContain('500')
    expect(reloadFn).not.toHaveBeenCalled()

    dismissUpdateError()
    expect(state.phase.value).toBe('available')
    expect(state.errorMessage.value).toBe('')
  })

  it('runs server update through installing -> restarting -> downloading -> applying', async () => {
    const state = useClientBuildRefresh()
    const html = `<script type="module" src="/assets/js/app-v2.js"></script>`
    const reloadFn = vi.fn()
    let healthCalls = 0

    const ok = await startServerUpdate({
      targetVersion: '0.8.37',
      triggerUpdateFn: async () => ({ success: true, message: 'ok' }),
      checkHealthFn: async () => {
        healthCalls += 1
        if (healthCalls === 1) throw new Error('restarting')
        return { status: 'ok', webui_version: '0.8.37' }
      },
      restartPollIntervalMs: 1,
      restartTimeoutMs: 2000,
      updateOptions: {
        fetchFn: vi.fn(async (input: RequestInfo | URL) => {
          if (String(input) === '/') return new Response(html, { status: 200 })
          return makeStreamResponse([new Uint8Array(64)])
        }) as unknown as typeof fetch,
        fetchBuildInfoFn: async () => ({
          buildId: 'assets/js/app-v2.js',
          manifest: {
            total: 400,
            files: {
              'index.html': 100,
              'assets/js/app-v2.js': 100,
              'boot.js': 100,
              'manifest.webmanifest': 100,
            },
          },
        }),
        reloadFn,
        completeDelayMs: 0,
      },
    })

    expect(ok).toBe(true)
    expect(state.targetVersion.value).toBe('0.8.37')
    expect(state.progress.value).toBe(100)
    expect(state.phase.value).toBe('applying')
    expect(reloadFn).toHaveBeenCalledTimes(1)
  })
})
