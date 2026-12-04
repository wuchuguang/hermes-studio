import Router from '@koa/router'
import { readFile } from 'fs/promises'
import { join, resolve } from 'path'
import * as ctrl from '../controllers/health'
import { getDesktopRuntimeHealth } from '../../../bootstrap/health'

export const healthRoutes = new Router()

healthRoutes.get('/livez', ctrl.livenessCheck)
healthRoutes.get('/health', ctrl.healthCheck)

// Anonymous boot-screen probe: is the local desktop-side Hermes runtime
// (agent bridge) reachable? Single-boolean payload, safe without auth.
// Web/PWA clients poll this while waiting for the first authed page so a
// shut-down Mac shows "desktop not running" instead of an endless spinner.
healthRoutes.get('/desktop-runtime', async (ctx) => {
  ctx.set('Cache-Control', 'no-store')
  ctx.body = await getDesktopRuntimeHealth()
})

// Client shell build id + asset manifest. PWA clients poll this and refresh
// when the build changes — the SW caches hashed assets cache-first, so a stale
// shell would otherwise keep running an old bundle until a manual kill/reopen.
// The manifest (file -> bytes, emitted by vite.config.ts) is the byte
// denominator of the real update progress bar: the client pre-fetches each
// listed file and advances progress by bytes actually received.
type BuildInfo = { at: number; id: string; manifest: { total: number; files: Record<string, number> } | null }
let buildInfoCache: BuildInfo | null = null

async function readBuildInfo(): Promise<BuildInfo> {
  const now = Date.now()
  if (buildInfoCache && now - buildInfoCache.at <= 5000) return buildInfoCache
  // Bundled server runs from dist/server (same __dirname as http.ts,
  // whose SPA fallback serves resolve(__dirname, '..', 'client')).
  const distDir = resolve(__dirname, '..', 'client')
  let id = 'unknown'
  let manifest: BuildInfo['manifest'] = null
  try {
    const html = await readFile(join(distDir, 'index.html'), 'utf8')
    const m = html.match(/assets\/js\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]+\.js/)
    if (m) id = m[0]
  } catch { /* fall through: id stays 'unknown' */ }
  try {
    const raw = JSON.parse(await readFile(join(distDir, 'asset-manifest.json'), 'utf8'))
    if (raw && typeof raw.total === 'number' && raw.files && typeof raw.files === 'object') {
      manifest = { total: raw.total, files: raw.files }
    }
  } catch { /* no manifest (old build / dev): progress falls back to indeterminate */ }
  buildInfoCache = { at: now, id, manifest }
  return buildInfoCache
}

healthRoutes.get('/client-build-id', async (ctx) => {
  try {
    const info = await readBuildInfo()
    ctx.set('Cache-Control', 'no-cache')
    ctx.body = { buildId: info.id, manifest: info.manifest }
  } catch {
    ctx.body = { buildId: 'unknown', manifest: null }
  }
})
