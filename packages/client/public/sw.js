// Ekko/Hermes Studio — offline shell service worker (2026-09-11 v1)
// 目标: 杀掉 PWA 后重开, 壳资源(入口/字体/图标)从 SW 缓存秒出, 不再等隧道 RTT。
// 策略:
//  - install: 立即接管(skipWaiting) + 后台预热缓存, 不阻塞安装
//  - index.html / boot.js / manifest: network-first, 但有缓存壳时最多等 500ms (隧道抖动不卡首屏),
//    超时先出缓存壳, 网络响应后台写回; 新壳与缓存不同时通知页面提示刷新
//  - assets/* (带 hash): cache-first (immutable, 永不重验)
//  - fonts|coding-agents|icons|logo.png: stale-while-revalidate (7天, 后台刷新)
//  - 其余非 /api 导航: 放行网络 (WebSocket/SSE 不经过 fetch handler)
const VERSION = 'ekko-shell-v4'
// 公网隧道（手机 → hermes.aiwzd.vip）经常超过 500ms。超时回旧壳后，
// 旧壳引用的 hash 资源已被新部署删除，Safari 会报 Importing a module script failed。
const NAV_NETWORK_TIMEOUT_MS = 8000
const SHELL_CACHE = VERSION + '-shell'
const STATIC_CACHE = VERSION + '-static'
// Startup reads served stale-while-revalidate so cold PWA launches paint
// instantly from cache and refresh in the background. Keyed per auth token
// (hash prefix) so multi-account caches never mix.
const API_CACHE = VERSION + '-api'
const API_SWR_PATHS = [
  '/api/studio/theme',
  '/api/studio/tts/settings',
  '/api/studio/session-categories',
  '/api/studio/pets/active',
  '/api/auth/me',
  '/api/hermes/profiles',
  '/api/hermes/config',
  '/api/hermes/available-models',
]
// 只精确匹配 (不带子路径): 会话列表秒出 + 后台刷新; /sessions/* 下的消息等接口不走缓存
const API_SWR_EXACT = ['/api/studio/sessions']

async function apiStaleWhileRevalidate(request) {
  const auth = request.headers.get('authorization') || ''
  const profile = request.headers.get('x-hermes-profile') || ''
  // tiny hash to keep cache keys bounded and avoid storing raw tokens
  const scope = (auth + '|' + profile).length + ':' + (auth + '|' + profile).slice(-8)
  const cache = await caches.open(API_CACHE)
  const key = new Request(request.url + (request.url.includes('?') ? '&' : '?') + '__swr=' + encodeURIComponent(scope))
  const cached = await cache.match(key)
  const refresh = fetch(request).then((fresh) => {
    if (fresh && fresh.ok) cache.put(key, fresh.clone())
    return fresh
  }).catch(() => null)
  if (cached) return cached
  const fresh = await refresh
  if (fresh) return fresh
  throw new Error('offline and not cached: ' + request.url)
}

const SHELL_URLS = [
  '/',
  '/boot.js',
  '/manifest.webmanifest',
  '/logo.png',
  '/favicon.ico',
]

self.addEventListener('install', (event) => {
  self.skipWaiting()
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => Promise.allSettled(SHELL_URLS.map((u) => cache.add(u))))
      .catch(() => {}),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    if (self.registration.navigationPreload) {
      try { await self.registration.navigationPreload.disable() } catch {}
    }
    // install 阶段的 cache.add 仍会被旧 Service Worker 拦截，可能把旧 index 写进新缓存。
    // 激活时清掉壳缓存，这次导航没有旧壳可回，只能等网络上的新页面。
    const keys = await caches.keys()
    await Promise.all(keys.filter((k) => k !== STATIC_CACHE).map((k) => caches.delete(k)))
    await self.clients.claim()
    // 新壳接管后把已打开的页面拉回当前地址。手机上卡在旧壳的那一页会因此再请求一次，
    // 此时旧缓存已删，导航会走网络拿到新 index。
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of windows) {
      if (typeof client.navigate !== 'function') continue
      try { await client.navigate(client.url) } catch { /* 浏览器不支持或页面已关闭 */ }
    }
  })())
})

async function networkFirst(request, cacheName, timeoutMs = 500) {
  const cache = await caches.open(cacheName)
  const cached = await cache.match(request, { ignoreSearch: true })
  const cachedCopy = cached ? cached.clone() : null
  const network = fetch(request).then(async (fresh) => {
    if (fresh && fresh.ok) await cache.put(request, fresh.clone())
    return fresh
  })
  if (!cached) {
    try {
      return await network
    } catch {
      throw new Error('offline and not cached: ' + request.url)
    }
  }
  // 有缓存壳: 最多等网络 timeoutMs, 超时先出缓存壳 (网络慢/隧道抖动不卡首屏)
  const fresh = await Promise.race([
    network.catch(() => null),
    new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs)),
  ])
  if (fresh) return fresh
  // 网络响应稍后到达: 已在上面写回缓存; 若与缓存壳不同, 通知页面 (旧壳可能引用已被
  // 新部署删除的 hash 资产), 由页面弹出"新版本可刷新"提示。
  network.then(async (late) => {
    if (!late || !late.ok || !cachedCopy) return
    const [a, b] = await Promise.all([late.clone().text(), cachedCopy.text()])
    if (a === b) return
    const list = await self.clients.matchAll({ type: 'window' })
    list.forEach((client) => client.postMessage({ type: 'ekko:shell-updated' }))
  }).catch(() => {})
  return cached
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName)
  const cached = await cache.match(request)
  if (cached) return cached
  const fresh = await fetch(request)
  if (fresh && fresh.ok) {
    cache.put(request, fresh.clone())
    return fresh
  }
  if (fresh && fresh.status === 404) {
    const windows = await self.clients.matchAll({ type: 'window' })
    for (const client of windows) {
      client.postMessage({ type: 'ekko:asset-missing', url: request.url })
    }
  }
  return fresh
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName)
  const cached = await cache.match(request)
  const refresh = fetch(request)
    .then((fresh) => {
      if (fresh && fresh.ok) cache.put(request, fresh.clone())
      return fresh
    })
    .catch(() => null)
  return cached || refresh.then((r) => {
    if (r) return r
    throw new Error('offline and not cached: ' + request.url)
  })
}

// 通知点击 (原 notification-sw.js 职责, 合并避免同 scope 抢注册)
function safeClickUrl(value) {
  return typeof value === 'string'
    && value.startsWith('/hermes/')
    && !value.includes('..')
    && !value.includes('\\')
    ? value
    : null
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil((async () => {
    const clickUrl = safeClickUrl(event.notification.data?.clickUrl)
    const target = clickUrl ? `/#${clickUrl}` : '/'
    const windows = await clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of windows) {
      if (clickUrl && 'navigate' in client) await client.navigate(target)
      if ('focus' in client) return client.focus()
    }
    if (clients.openWindow) return clients.openWindow(target)
  })())
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) {
    const bare = url.pathname
    if (API_SWR_EXACT.includes(bare) || API_SWR_PATHS.some((p) => bare === p || bare.startsWith(p + '/'))) {
      event.respondWith(apiStaleWhileRevalidate(request))
    }
    return
  }

  // SPA 导航请求: network-first (500ms 内网络优先, 在线且快时必拿最新壳); 超时/离线回缓存壳,
  // 新壳不同则通知页面提示刷新 —— 曾用纯 staleWhileRevalidate 秒回旧壳, 新部署删了旧 hash 资产后
  // 首开必白屏 MIME 错误, 所以保留 network-first 语义, 只给慢网络加上限。
  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, SHELL_CACHE, NAV_NETWORK_TIMEOUT_MS))
    return
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(request, STATIC_CACHE))
    return
  }

  if (/^\/(fonts|coding-agents|icons)\//.test(url.pathname) || url.pathname === '/logo.png') {
    event.respondWith(staleWhileRevalidate(request, STATIC_CACHE))
    return
  }

  if (url.pathname === '/boot.js' || url.pathname === '/manifest.webmanifest') {
    event.respondWith(networkFirst(request, SHELL_CACHE, NAV_NETWORK_TIMEOUT_MS))
  }
})
