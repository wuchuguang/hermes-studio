import { computed, getCurrentInstance, onBeforeUnmount, onMounted, ref } from 'vue'
import { request } from '@/api/client'
import { deploymentBasePath, deploymentUrl } from '@/utils/deployment-url'

export interface AssetManifest {
  total: number
  files: Record<string, number>
}

export interface ClientBuildInfo {
  buildId?: string
  manifest?: AssetManifest | null
}

export type UpdatePhase =
  | 'idle'
  | 'available'
  | 'installing'
  | 'restarting'
  | 'preparing'
  | 'downloading'
  | 'applying'
  | 'error'

export interface StartUpdateOptions {
  /** Starting progress percentage (used when chained after server update). */
  baseProgress?: number
  /** Optional target version label shown in the progress header. */
  targetVersion?: string
  /** Optional override for reload behavior (used in tests). */
  reloadFn?: () => void
  /** Optional delay in ms to hold at 100% before reloading (default 380). */
  completeDelayMs?: number
  /** Optional fetch implementation override (used in tests). */
  fetchFn?: typeof fetch
  /** Optional build-info fetcher override (used in tests). */
  fetchBuildInfoFn?: () => Promise<ClientBuildInfo | null>
}

export interface ServerUpdateOptions {
  targetVersion?: string
  triggerUpdateFn: () => Promise<{ success: boolean; message?: string }>
  checkHealthFn: () => Promise<{ status?: string; webui_version?: string }>
  restartPollIntervalMs?: number
  restartTimeoutMs?: number
  updateOptions?: Omit<StartUpdateOptions, 'baseProgress' | 'targetVersion'>
}

const DOWNLOAD_CONCURRENCY = 4
const VISIBILITY_CHECK_THROTTLE_MS = 10_000
const SHELL_EXTRA_FILES = ['boot.js', 'manifest.webmanifest']

// Shared singleton state so App.vue, SidebarAccountControls, AppUpdateProgress,
// and Pinia stores all drive and observe the exact same update progress bar.
const newBuildAvailable = ref(false)
const phase = ref<UpdatePhase>('idle')
const progress = ref(0)
const loadedBytes = ref(0)
const totalBytes = ref(0)
const completedFiles = ref(0)
const totalFiles = ref(0)
const errorMessage = ref('')
const targetVersion = ref('')
const latestManifest = ref<AssetManifest | null>(null)

const isUpdating = computed(() =>
  phase.value === 'installing'
  || phase.value === 'restarting'
  || phase.value === 'preparing'
  || phase.value === 'downloading'
  || phase.value === 'applying',
)

let currentBuildId: string | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null
let activeSubscribers = 0
let lastCheckAt = 0
let activeUpdatePromise: Promise<boolean> | null = null

/**
 * Extract entry-shell asset paths (scripts, modulepreloads, stylesheets) from
 * the freshly fetched index.html so the updater pre-fetches only what is needed
 * to boot the new version cleanly (typically ~1.5-2 MB) rather than every lazy
 * media asset in dist/client.
 */
export function extractEntryAssetsFromHtml(html: string, basePath = deploymentBasePath()): string[] {
  const normalizedBase = basePath && basePath !== '/' ? basePath.replace(/\/$/, '') : ''
  const seen = new Set<string>()
  const result: string[] = []

  const addPath = (raw: string) => {
    let cleaned = raw.split('?')[0].split('#')[0].trim()
    if (!cleaned) return
    if (normalizedBase && cleaned.startsWith(`${normalizedBase}/`)) {
      cleaned = cleaned.slice(normalizedBase.length)
    }
    cleaned = cleaned.replace(/^\/+/, '')
    if (!cleaned || seen.has(cleaned)) return
    seen.add(cleaned)
    result.push(cleaned)
  }

  const assetRegex = /(?:src|href)=["']([^"']*assets\/[^"']+)["']/gi
  let match: RegExpExecArray | null
  while ((match = assetRegex.exec(html)) !== null) {
    addPath(match[1])
  }

  for (const extra of SHELL_EXTRA_FILES) {
    addPath(extra)
  }

  return result
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

async function defaultFetchBuildInfo(): Promise<ClientBuildInfo | null> {
  try {
    return await request<ClientBuildInfo>('/client-build-id')
  } catch {
    return null
  }
}

function setProgressMonotonic(next: number) {
  const clamped = Math.max(0, Math.min(100, Math.round(next)))
  if (clamped > progress.value) {
    progress.value = clamped
  }
}

async function updateSwShellCache(freshResponse: Response): Promise<void> {
  if (typeof caches === 'undefined') return
  try {
    const keys = await caches.keys()
    const shellKeys = keys.filter((k) => k.endsWith('-shell'))
    await Promise.all(
      shellKeys.map(async (key) => {
        const cache = await caches.open(key)
        await cache.put(deploymentUrl('/'), freshResponse.clone())
      }),
    )
  } catch {
    // CacheStorage may be unavailable in private browsing or test environments.
  }
}

async function streamResponseBytes(
  response: Response,
  onChunk: (chunkBytes: number) => void,
): Promise<number> {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value && value.byteLength > 0) {
          total += value.byteLength
          onChunk(value.byteLength)
        }
      }
    } finally {
      reader.releaseLock()
    }
    return total
  }
  const buf = await response.arrayBuffer()
  if (buf.byteLength > 0) onChunk(buf.byteLength)
  return buf.byteLength
}

function defaultReload() {
  if (typeof window !== 'undefined') {
    window.location.reload()
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function checkBuildId(force = false): Promise<void> {
  const now = Date.now()
  if (!force && now - lastCheckAt < VISIBILITY_CHECK_THROTTLE_MS) return
  lastCheckAt = now
  if (isUpdating.value) return

  const res = await defaultFetchBuildInfo()
  const id = res?.buildId
  if (res?.manifest) latestManifest.value = res.manifest
  if (!id || id === 'unknown') return
  if (currentBuildId === null) {
    currentBuildId = id
    return
  }
  if (id !== currentBuildId) {
    currentBuildId = id
    newBuildAvailable.value = true
    if (phase.value === 'idle') phase.value = 'available'
    stopPolling()
  }
}

// SW 在导航超时回了缓存壳、且后台拿到的新壳与之不同时发此消息 (见 public/sw.js)
function onServiceWorkerMessage(event: MessageEvent) {
  if (event.data?.type === 'ekko:shell-updated') {
    newBuildAvailable.value = true
    if (phase.value === 'idle') phase.value = 'available'
    stopPolling()
  }
}

function onVisibilityChange() {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
    void checkBuildId(false)
  }
}

function startPolling(intervalMs: number) {
  if (pollTimer) return
  if (typeof navigator !== 'undefined') {
    navigator.serviceWorker?.addEventListener('message', onServiceWorkerMessage)
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }
  void checkBuildId(true)
  pollTimer = setInterval(() => void checkBuildId(true), intervalMs)
}

function stopPolling() {
  if (typeof navigator !== 'undefined') {
    navigator.serviceWorker?.removeEventListener('message', onServiceWorkerMessage)
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

/**
 * Download and warm the new client/PWA shell with real byte-accurate progress,
 * then reload seamlessly into the updated version.
 */
export async function startClientUpdate(options: StartUpdateOptions = {}): Promise<boolean> {
  if (activeUpdatePromise) return activeUpdatePromise

  const run = async (): Promise<boolean> => {
    const baseProgress = Math.max(0, Math.min(85, options.baseProgress ?? 0))
    const fetchFn = options.fetchFn ?? fetch
    const fetchBuildInfoFn = options.fetchBuildInfoFn ?? defaultFetchBuildInfo
    const reloadFn = options.reloadFn ?? defaultReload
    const completeDelayMs = options.completeDelayMs ?? 380

    if (options.targetVersion !== undefined) {
      targetVersion.value = options.targetVersion
    }

    errorMessage.value = ''
    phase.value = 'preparing'
    progress.value = baseProgress
    loadedBytes.value = 0
    totalBytes.value = 0
    completedFiles.value = 0
    totalFiles.value = 0

    try {
      const buildInfo = await fetchBuildInfoFn()
      const manifest = buildInfo?.manifest ?? latestManifest.value
      if (manifest) latestManifest.value = manifest

      const progressSpan = 98 - baseProgress
      setProgressMonotonic(baseProgress + Math.round(progressSpan * 0.04))

      // Fetch the fresh entry HTML first so we know the exact hashed assets for this build.
      const indexUrl = deploymentUrl('/')
      const htmlRes = await fetchFn(indexUrl, { cache: 'reload' })
      if (!htmlRes.ok) {
        throw new Error(`Failed to fetch entry shell (${htmlRes.status})`)
      }
      await updateSwShellCache(htmlRes)
      const htmlText = await htmlRes.text()
      const htmlBytes = manifest?.files?.['index.html']
        ?? new TextEncoder().encode(htmlText).byteLength

      const assets = extractEntryAssetsFromHtml(htmlText)
      const manifestFiles = manifest?.files ?? null

      // Compute exact byte denominator for the entry shell from asset-manifest.json.
      let knownTotalBytes = htmlBytes
      const fileExpectedBytes = new Map<string, number>()
      let hasManifestSizes = Boolean(manifestFiles)

      for (const relPath of assets) {
        const size = manifestFiles?.[relPath]
        if (typeof size === 'number' && size > 0) {
          fileExpectedBytes.set(relPath, size)
          knownTotalBytes += size
        } else if (manifestFiles) {
          // Some optional public files (e.g. dev mode) may not be in manifest.
          fileExpectedBytes.set(relPath, 0)
        }
      }

      if (knownTotalBytes <= htmlBytes) {
        hasManifestSizes = false
      }

      totalFiles.value = assets.length + 1
      completedFiles.value = 1
      loadedBytes.value = htmlBytes
      totalBytes.value = hasManifestSizes ? knownTotalBytes : 0
      phase.value = 'downloading'

      const updateDownloadProgress = () => {
        if (hasManifestSizes && totalBytes.value > 0) {
          const ratio = Math.min(1, loadedBytes.value / totalBytes.value)
          setProgressMonotonic(baseProgress + Math.round(ratio * progressSpan))
        } else if (totalFiles.value > 0) {
          const ratio = Math.min(1, completedFiles.value / totalFiles.value)
          setProgressMonotonic(baseProgress + Math.round(ratio * progressSpan))
        }
      }

      updateDownloadProgress()

      // Download assets with bounded concurrency, streaming bytes for real-time progress.
      let cursor = 0
      const worker = async () => {
        while (cursor < assets.length) {
          const idx = cursor++
          const relPath = assets[idx]
          const url = deploymentUrl(`/${relPath}`)
          const cacheMode: RequestCache = relPath.startsWith('assets/') ? 'default' : 'reload'
          const res = await fetchFn(url, { cache: cacheMode })
          if (!res.ok) {
            throw new Error(`Failed to download ${relPath} (${res.status})`)
          }

          const expected = fileExpectedBytes.get(relPath) ?? 0
          let fileReceived = 0

          await streamResponseBytes(res, (chunkLen) => {
            if (hasManifestSizes && expected > 0) {
              const remaining = Math.max(0, expected - fileReceived)
              const credited = Math.min(chunkLen, remaining)
              fileReceived += credited
              loadedBytes.value += credited
            } else {
              fileReceived += chunkLen
              loadedBytes.value += chunkLen
            }
            updateDownloadProgress()
          })

          // Reconcile exact expected bytes on file completion (e.g. if stream ended slightly short).
          if (hasManifestSizes && expected > 0 && fileReceived < expected) {
            loadedBytes.value += expected - fileReceived
          }
          completedFiles.value += 1
          updateDownloadProgress()
        }
      }

      const workerCount = Math.min(DOWNLOAD_CONCURRENCY, Math.max(1, assets.length))
      await Promise.all(Array.from({ length: workerCount }, () => worker()))

      phase.value = 'applying'
      if (totalBytes.value > 0) loadedBytes.value = totalBytes.value
      progress.value = 100
      newBuildAvailable.value = false

      // Trigger Service Worker update check only after assets are warmed so a
      // newly activating SW never cuts off the download progress bar mid-flight.
      if (typeof navigator !== 'undefined' && navigator.serviceWorker?.getRegistration) {
        navigator.serviceWorker.getRegistration()
          .then((reg) => reg?.update())
          .catch(() => {})
      }

      if (completeDelayMs > 0) {
        await sleep(completeDelayMs)
      }
      reloadFn()
      return true
    } catch (err) {
      phase.value = 'error'
      errorMessage.value = err instanceof Error ? err.message : String(err || 'Update failed')
      return false
    } finally {
      activeUpdatePromise = null
    }
  }

  activeUpdatePromise = run()
  return activeUpdatePromise
}

/**
 * Orchestrate a full Studio server + client update with unified animated progress:
 * installing (0-62%) -> restarting (65-78%) -> downloading new client assets (80-100%) -> reload.
 */
export async function startServerUpdate(options: ServerUpdateOptions): Promise<boolean> {
  if (activeUpdatePromise) return activeUpdatePromise

  const run = async (): Promise<boolean> => {
    const restartPollIntervalMs = options.restartPollIntervalMs ?? 1500
    const restartTimeoutMs = options.restartTimeoutMs ?? 45_000

    targetVersion.value = options.targetVersion || ''
    errorMessage.value = ''
    phase.value = 'installing'
    progress.value = 5
    loadedBytes.value = 0
    totalBytes.value = 0
    completedFiles.value = 0
    totalFiles.value = 0

    // Asymptotic progress ticker during server npm install (5% -> 62%).
    const installTicker = setInterval(() => {
      if (phase.value !== 'installing') return
      const remaining = 62 - progress.value
      if (remaining > 1) {
        setProgressMonotonic(progress.value + Math.max(1, Math.round(remaining * 0.14)))
      }
    }, 900)

    try {
      const res = await options.triggerUpdateFn()
      clearInterval(installTicker)
      if (!res?.success) {
        phase.value = 'error'
        errorMessage.value = res?.message || 'Server update failed'
        return false
      }

      // Server schedules a restart ~3s after responding; wait until it comes back online.
      phase.value = 'restarting'
      setProgressMonotonic(65)

      const deadline = Date.now() + restartTimeoutMs
      let sawDisconnect = false
      let polls = 0
      while (Date.now() < deadline) {
        await sleep(restartPollIntervalMs)
        polls += 1
        setProgressMonotonic(Math.min(78, 65 + Math.round(polls * 1.5)))
        try {
          const health = await options.checkHealthFn()
          if (health?.status === 'ok') {
            const versionUpdated = Boolean(
              options.targetVersion && health.webui_version === options.targetVersion,
            )
            if (sawDisconnect || versionUpdated || polls >= 4) {
              break
            }
          }
        } catch {
          sawDisconnect = true
        }
      }

      // Release lock before chaining into startClientUpdate.
      activeUpdatePromise = null
      return await startClientUpdate({
        ...options.updateOptions,
        baseProgress: 80,
        targetVersion: options.targetVersion,
      })
    } catch (err) {
      clearInterval(installTicker)
      phase.value = 'error'
      errorMessage.value = err instanceof Error ? err.message : String(err || 'Server update failed')
      return false
    } finally {
      clearInterval(installTicker)
      if (activeUpdatePromise === currentPromise) {
        activeUpdatePromise = null
      }
    }
  }

  const currentPromise = run()
  activeUpdatePromise = currentPromise
  return currentPromise
}

export async function forceReloadClient(reloadFn: () => void = defaultReload): Promise<void> {
  if (typeof caches !== 'undefined') {
    try {
      const keys = await caches.keys()
      await Promise.all(keys.filter((k) => k.endsWith('-shell')).map((k) => caches.delete(k)))
    } catch {
      // Ignore cache clear failures and still reload.
    }
  }
  reloadFn()
}

export function dismissUpdateError(): void {
  if (phase.value !== 'error') return
  errorMessage.value = ''
  phase.value = newBuildAvailable.value ? 'available' : 'idle'
  progress.value = 0
}

/** Reset singleton state between unit tests. */
export function resetClientBuildRefreshState(): void {
  stopPolling()
  activeSubscribers = 0
  currentBuildId = null
  lastCheckAt = 0
  activeUpdatePromise = null
  newBuildAvailable.value = false
  phase.value = 'idle'
  progress.value = 0
  loadedBytes.value = 0
  totalBytes.value = 0
  completedFiles.value = 0
  totalFiles.value = 0
  errorMessage.value = ''
  targetVersion.value = ''
  latestManifest.value = null
}

/**
 * Poll the server's client shell build id and surface an animated progress bar
 * when updating in either a regular browser or an installed PWA.
 */
export function useClientBuildRefresh(intervalMs = 120_000) {
  if (getCurrentInstance()) {
    onMounted(() => {
      activeSubscribers += 1
      startPolling(intervalMs)
    })

    onBeforeUnmount(() => {
      activeSubscribers = Math.max(0, activeSubscribers - 1)
      if (activeSubscribers === 0) {
        stopPolling()
      }
    })
  }

  return {
    newBuildAvailable,
    phase,
    progress,
    loadedBytes,
    totalBytes,
    completedFiles,
    totalFiles,
    errorMessage,
    targetVersion,
    isUpdating,
    startUpdate: startClientUpdate,
    startServerUpdate,
    forceReload: forceReloadClient,
    dismissError: dismissUpdateError,
    reload: () => startClientUpdate(),
  }
}
