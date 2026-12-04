import { deploymentBasePath } from '@/utils/deployment-url'
import router from '@/router'
import { invalidateAuth } from './auth-invalidation'

const DEFAULT_BASE_URL = ''
const ACTIVE_PROFILE_STORAGE_KEY = 'hermes_active_profile_name'
const REFRESH_TOKEN_KEY = 'hermes_refresh_token'
let authGeneration = 0
let refreshPromise: Promise<boolean> | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null

function isDesktopShell(): boolean {
  return typeof window !== 'undefined' &&
    (window as typeof window & { hermesDesktop?: { isDesktop?: boolean } }).hermesDesktop?.isDesktop === true
}

export async function ensureDesktopAuthReady(): Promise<void> {
  if (typeof window === 'undefined' || getApiKey()) return
  const bridge = (window as typeof window & {
    hermesDesktop?: { isDesktop?: boolean; ensureAuth?: () => Promise<boolean> }
  }).hermesDesktop
  if (bridge?.isDesktop === true && bridge.ensureAuth) {
    await bridge.ensureAuth().catch(() => false)
  }
}

export function getBaseUrl(): string {
  if (import.meta.env.VITE_HERMES_PREVIEW === '1') return DEFAULT_BASE_URL
  if (isDesktopShell()) return DEFAULT_BASE_URL
  const deploymentBase = deploymentBasePath()
  return localStorage.getItem('hermes_server_url') ||
    (deploymentBase ? `${window.location.origin}${deploymentBase}` : DEFAULT_BASE_URL)
}

export function getApiKey(): string {
  return localStorage.getItem('hermes_api_key') || ''
}

export function getRefreshToken(): string {
  return localStorage.getItem(REFRESH_TOKEN_KEY) || ''
}

export function setServerUrl(url: string) {
  const previousBase = getBaseUrl()
  localStorage.setItem('hermes_server_url', url)
  if (getBaseUrl() !== previousBase) invalidateAuth()
}

export function setRefreshToken(token: string) {
  if (token) localStorage.setItem(REFRESH_TOKEN_KEY, token)
  else localStorage.removeItem(REFRESH_TOKEN_KEY)
}

export function rememberLoginTokens(token: string, refreshToken?: string) {
  if (refreshToken) setRefreshToken(refreshToken)
  setApiKey(token)
  scheduleAccessRefresh()
}

function replaceApiKey(key: string) {
  localStorage.setItem('hermes_api_key', key)
  scheduleAccessRefresh()
}

export function setApiKey(key: string) {
  const changed = getApiKey() !== key
  localStorage.setItem('hermes_api_key', key)
  scheduleAccessRefresh()
  if (changed) invalidateAuth()
}

export function clearApiKey() {
  authGeneration += 1
  localStorage.removeItem('hermes_api_key')
  localStorage.removeItem(REFRESH_TOKEN_KEY)
  if (refreshTimer) {
    clearTimeout(refreshTimer)
    refreshTimer = null
  }
  invalidateAuth()
}

export function socketAuth(extra?: () => Record<string, unknown>) {
  return (callback: (auth: Record<string, unknown>) => void) => {
    callback({ ...(extra ? extra() : {}), token: getApiKey() })
  }
}

function clearAuthSessionState() {
  clearApiKey()
  localStorage.removeItem(ACTIVE_PROFILE_STORAGE_KEY)
}

export function hasApiKey(): boolean {
  return !!getApiKey()
}

export type StoredUserRole = 'super_admin' | 'admin'

export function getStoredUserRole(): StoredUserRole | null {
  const token = getApiKey()
  const payload = token.split('.')[1]
  if (!payload) return null
  try {
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/')
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
    const data = JSON.parse(atob(padded)) as { role?: unknown }
    return data.role === 'super_admin' || data.role === 'admin' ? data.role : null
  } catch {
    return null
  }
}

export function isStoredSuperAdmin(): boolean {
  return getStoredUserRole() === 'super_admin'
}

export function getStoredUsername(): string | null {
  const token = getApiKey()
  const payload = token.split('.')[1]
  if (!payload) return null
  try {
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/')
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
    const data = JSON.parse(atob(padded)) as { username?: unknown }
    return typeof data.username === 'string' && data.username.length > 0 ? data.username : null
  } catch {
    return null
  }
}

export function getStoredUserId(): number | null {
  const token = getApiKey()
  const payload = token.split('.')[1]
  if (!payload) return null
  try {
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/')
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
    const data = JSON.parse(atob(padded)) as { sub?: unknown }
    const userId = Number(data.sub)
    return Number.isInteger(userId) && userId > 0 ? userId : null
  } catch {
    return null
  }
}

export function getActiveProfileName(): string | null {
  return localStorage.getItem(ACTIVE_PROFILE_STORAGE_KEY)
}

// The Models page keeps its filter in the URL; it never changes the active Profile.
export function getModelsPageProfile(): string | null {
  const route = router.currentRoute.value
  return route.name === 'hermes.models' && typeof route.query?.modelProfile === 'string'
    ? route.query.modelProfile.trim() || null
    : null
}

function modelSettingsRequestProfile(path: string): string | null {
  const pathname = path.split('?')[0]
  const isModelSettings = /^\/api\/hermes\/(?:config(?:\/|$)|auth\/|provider-models(?:\/|$)|model-alias$|model-visibility$|custom-model$)/.test(pathname)
    || /^\/api\/studio\/(?:stt|tts)\/(?:settings|local-model)(?:\/|$)/.test(pathname)
    || pathname === '/api/voice/providers/probe'
  return isModelSettings ? getModelsPageProfile() : null
}

function bodyHasProfileSelector(body: BodyInit | null | undefined): boolean {
  if (typeof body !== 'string') return false
  try {
    const parsed = JSON.parse(body) as { profile?: unknown }
    return typeof parsed?.profile === 'string' && parsed.profile.trim().length > 0
  } catch {
    return false
  }
}

function shouldAttachProfileHeader(path: string, options: RequestInit): boolean {
  try {
    const url = new URL(path, 'http://hermes.local')
    if (url.searchParams.has('profile')) return false
    if (url.pathname.startsWith('/api/hermes/profiles')) return false
    if (url.pathname.startsWith('/api/studio/person')) return false
    if (url.pathname.startsWith('/api/studio/jev/')) return false
    if (url.pathname.startsWith('/api/theme')) return false
    if (url.pathname === '/api/navigation') return false
    if (isProfileWideSessionCollection(url.pathname)) return false
  } catch {
    if (path.startsWith('/api/hermes/profiles')) return false
    if (path.startsWith('/api/theme')) return false
    if (path.split('?')[0] === '/api/navigation') return false
    if (isProfileWideSessionCollection(path.split('?')[0] || path)) return false
  }
  return !bodyHasProfileSelector(options.body)
}

function isProfileWideSessionCollection(pathname: string): boolean {
  return pathname === '/api/studio/sessions' ||
    pathname === '/api/studio/sessions/batch-delete' ||
    pathname === '/api/studio/search/sessions' ||
    pathname === '/api/studio/sessions/search' ||
    pathname === '/api/studio/sessions/conversations'
}

function emitAuthNotice(kind: 'expired' | 'forbidden') {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('hermes-auth-notice', { detail: { kind } }))
}

function messageFromErrorValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (value == null) return ''
  if (typeof value !== 'object') return String(value)

  const record = value as Record<string, unknown>
  for (const key of ['message', 'error', 'detail', 'description']) {
    const message = messageFromErrorValue(record[key])
    if (message) return message
  }

  if (Array.isArray(value)) {
    return value.map(messageFromErrorValue).filter(Boolean).join('\n')
  }

  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function responseErrorMessage(text: string, statusText: string): string {
  const trimmed = text.trim()
  if (!trimmed) return statusText
  try {
    const parsed = JSON.parse(trimmed)
    return messageFromErrorValue(parsed) || trimmed
  } catch {
    return trimmed
  }
}

function responseErrorCode(text: string): string | undefined {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  try {
    const parsed = JSON.parse(trimmed) as { code?: unknown }
    return typeof parsed?.code === 'string' && parsed.code ? parsed.code : undefined
  } catch {
    return undefined
  }
}

// In-flight GET dedupe. Startup fires several identical reads (profiles,
// config, auth/me, available-models) from independent stores/components;
// sharing the promise cuts duplicate tunnel round trips without touching
// call sites (upstream-merge friendly).
const inflightGets = new Map<string, Promise<unknown>>()

function dedupeInflightGet<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const existing = inflightGets.get(key)
  if (existing) return existing as Promise<T>
  const p = loader().finally(() => inflightGets.delete(key))
  inflightGets.set(key, p)
  return p
}

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const selectedProfile = modelSettingsRequestProfile(path)
  await ensureDesktopAuthReady()
  const base = getBaseUrl()
  const url = `${base}${path}`
  const isFormDataBody = typeof FormData !== 'undefined' && options.body instanceof FormData
  const headers: Record<string, string> = {
    ...(isFormDataBody ? {} : { 'Content-Type': 'application/json' }),
    ...options.headers as Record<string, string>,
  }

  const apiKey = getApiKey()
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`
  }

  // Inject active profile header for request-scoped endpoints. Explicit profile
  // selectors in the URL/body and profile-name routes are validated directly.
  const profileName = selectedProfile || getActiveProfileName()
  if (profileName && !new Headers(options.headers).has('X-Hermes-Profile') && shouldAttachProfileHeader(path, options)) {
    headers['X-Hermes-Profile'] = profileName
  }

  if (options.method === 'GET' || options.method === undefined) {
    return dedupeInflightGet(`${path}|${headers['Authorization'] ?? ''}`, () => doRequest<T>(url, path, options, headers))
  }
  return doRequest<T>(url, path, options, headers)
}

async function doRequest<T>(url: string, path: string, options: RequestInit, headers: Record<string, string>, retried = false): Promise<T> {
  const res = await fetch(url, { ...options, headers })

  // Global 401 handler — only redirect to login for local BFF endpoints
  // Proxied gateway requests should not trigger logout
  const isLocalBff = !path.startsWith('/api/hermes/v1/') &&
    !path.startsWith('/v1/')

  if (res.status === 401 && isLocalBff && !retried && path !== '/api/auth/refresh') {
    const refreshed = await refreshAccessToken()
    if (refreshed) {
      headers.Authorization = `Bearer ${getApiKey()}`
      return doRequest<T>(url, path, options, headers, true)
    }
    if (getRefreshToken()) throw Object.assign(new Error('Unauthorized'), { status: 401 })
  }

  if (res.status === 401 && isLocalBff) {
    clearAuthSessionState()
    emitAuthNotice('expired')
    if (router.currentRoute.value.name !== 'login') {
      router.replace({ name: 'login' })
    }
    throw new Error('Unauthorized')
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    if (res.status === 403 && isLocalBff) {
      if (text.includes('User is disabled or does not exist')) {
        clearAuthSessionState()
        emitAuthNotice('expired')
        if (router.currentRoute.value.name !== 'login') {
          router.replace({ name: 'login' })
        }
      } else {
        emitAuthNotice('forbidden')
      }
    }
    throw Object.assign(
      new Error(`API Error ${res.status}: ${responseErrorMessage(text, res.statusText)}`),
      { status: res.status, code: responseErrorCode(text) },
    )
  }

  return res.json()
}

export function getBaseUrlValue(): string {
  return getBaseUrl()
}

function decodeAccessPayload(token: string): { exp?: number } | null {
  const payload = token.split('.')[1]
  if (!payload) return null
  try {
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/')
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
    return JSON.parse(atob(padded)) as { exp?: number }
  } catch {
    return null
  }
}

function scheduleAccessRefresh(minimumDelay = 0) {
  if (typeof window === 'undefined') return
  if (refreshTimer) clearTimeout(refreshTimer)
  const token = getApiKey()
  const refreshToken = getRefreshToken()
  if (!token || !refreshToken) return
  const exp = decodeAccessPayload(token)?.exp
  const untilRefresh = typeof exp === 'number' ? exp * 1000 - Date.now() - 10 * 60 * 1000 : 60 * 1000
  const delay = Math.max(minimumDelay, untilRefresh, 0)
  refreshTimer = setTimeout(() => {
    void refreshAccessToken().then(ok => {
      if (!ok && getRefreshToken()) scheduleAccessRefresh(60 * 1000)
    })
  }, delay)
}

export async function refreshAccessToken(): Promise<boolean> {
  const refreshToken = getRefreshToken()
  if (!refreshToken) return false
  if (!refreshPromise) refreshPromise = performAccessRefresh(refreshToken).finally(() => { refreshPromise = null })
  return refreshPromise
}

async function performAccessRefresh(refreshToken: string): Promise<boolean> {
  const generation = authGeneration
  try {
    const res = await fetch(`${getBaseUrl()}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    })
    if (generation !== authGeneration) return false
    if (res.status === 401 || res.status === 403) {
      clearApiKey()
      return false
    }
    if (!res.ok) return false
    const data = await res.json() as { token?: string; refreshToken?: string }
    if (!data.token || !data.refreshToken || generation !== authGeneration) return false
    localStorage.setItem(REFRESH_TOKEN_KEY, data.refreshToken)
    replaceApiKey(data.token)
    return true
  } catch {
    return false
  }
}

if (typeof window !== 'undefined') scheduleAccessRefresh()
