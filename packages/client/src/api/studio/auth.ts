import { deploymentUrl } from '@/utils/deployment-url'
import { request } from '../client'
import type { UserThemeSettings } from './theme'

export interface AuthStatus {
  hasPasswordLogin: boolean
  hasUsers?: boolean
}

export async function fetchAuthStatus(): Promise<AuthStatus> {
  const res = await fetch(deploymentUrl('/api/auth/status'))
  if (!res.ok) throw new Error('Failed to fetch auth status')
  return res.json()
}

export interface LoginResponse {
  token: string
  refreshToken?: string
  userId: number
  sessionId?: string
  theme: UserThemeSettings
}

export interface LoginPending {
  pending: true
  challengeId: string
  pollToken: string
  expiresAt: number
}

export type PasswordLoginResult = LoginResponse | LoginPending

export function isLoginPending(result: PasswordLoginResult): result is LoginPending {
  return 'pending' in result && result.pending === true
}

export async function loginWithPassword(username: string, password: string): Promise<PasswordLoginResult> {
  const res = await fetch(deploymentUrl('/api/auth/login'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok && res.status !== 202) {
    const err: any = new Error(data.error || 'Login failed')
    err.status = res.status
    err.code = data.code
    throw err
  }
  return data as PasswordLoginResult
}

export async function pollLoginChallenge(challengeId: string, pollToken: string): Promise<PasswordLoginResult & { status?: string }> {
  const res = await fetch(deploymentUrl(`/api/auth/login-challenges/${encodeURIComponent(challengeId)}/poll`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pollToken }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err: any = new Error(data.error || 'Login confirmation failed')
    err.status = res.status
    throw err
  }
  return data
}

export interface CurrentUser {
  id: number
  username: string
  role: UserRole
  status: UserStatus
  created_at: number
  updated_at: number
  last_login_at: number | null
  avatar?: string
  requiresCredentialChange?: boolean
}

export interface UserAvatar {
  type: 'image' | 'default'
  dataUrl?: string
  seed?: string
}

export async function fetchCurrentUser(): Promise<CurrentUser> {
  const res = await request<{ user: CurrentUser }>('/api/auth/me')
  return res.user
}

export async function fetchMyAvatar(): Promise<UserAvatar | null> {
  const res = await request<{ avatar: string }>('/api/auth/avatar')
  if (!res.avatar) return null
  try {
    const parsed = JSON.parse(res.avatar) as UserAvatar
    if (parsed && (parsed.type === 'image' || parsed.type === 'default')) return parsed
    return null
  } catch {
    return null
  }
}

export async function updateMyAvatar(avatar: UserAvatar): Promise<void> {
  const payload = JSON.stringify(avatar)
  await request('/api/auth/avatar', {
    method: 'PUT',
    body: JSON.stringify({ avatar: payload }),
  })
}

export async function resetMyAvatar(): Promise<void> {
  await request('/api/auth/avatar', {
    method: 'PUT',
    body: JSON.stringify({ avatar: { type: 'default' } }),
  })
}

export async function setupPassword(username: string, password: string): Promise<void> {
  return request('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  })
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<LoginResponse> {
  return request('/api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  })
}

export async function changeUsername(currentPassword: string, newUsername: string): Promise<void> {
  return request('/api/auth/change-username', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newUsername }),
  })
}

export async function removePassword(): Promise<void> {
  return request('/api/auth/password', {
    method: 'DELETE',
  })
}

export type UserRole = 'super_admin' | 'admin'
export type UserStatus = 'active' | 'disabled'

export interface ManagedUser {
  id: number
  username: string
  role: UserRole
  status: UserStatus
  profiles: string[]
  default_profile: string | null
  created_at: number
  updated_at: number
  last_login_at: number | null
}

export interface ManagedUsersResponse {
  users: ManagedUser[]
  profiles: string[]
}

export async function fetchManagedUsers(): Promise<ManagedUsersResponse> {
  return request<ManagedUsersResponse>('/api/auth/users')
}

export async function createManagedUser(input: {
  username: string
  password: string
  role: UserRole
  status: UserStatus
  profiles: string[]
  defaultProfile?: string | null
}): Promise<ManagedUsersResponse> {
  const res = await request<{ users: ManagedUser[] }>('/api/auth/users', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  const current = await fetchManagedUsers()
  return { ...current, users: res.users }
}

export async function updateManagedUser(id: number, input: {
  username?: string
  password?: string
  role?: UserRole
  status?: UserStatus
  profiles?: string[]
  defaultProfile?: string | null
}): Promise<ManagedUsersResponse> {
  const res = await request<{ users: ManagedUser[] }>(`/api/auth/users/${id}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  })
  const current = await fetchManagedUsers()
  return { ...current, users: res.users }
}

export async function deleteManagedUser(id: number): Promise<ManagedUsersResponse> {
  const res = await request<{ users: ManagedUser[] }>(`/api/auth/users/${id}`, {
    method: 'DELETE',
  })
  const current = await fetchManagedUsers()
  return { ...current, users: res.users }
}

export interface LockedIp {
  ip: string
  type: 'password' | 'token' | 'pairing'
  failures: number
  lockedUntil: number
}

export async function fetchLockedIps(): Promise<LockedIp[]> {
  const res = await request<{ locks: LockedIp[] }>('/api/auth/locked-ips')
  return res.locks
}

export async function unlockSpecificIp(ip: string): Promise<void> {
  return request(`/api/auth/locked-ips?ip=${encodeURIComponent(ip)}`, {
    method: 'DELETE',
  })
}

export async function unlockAllIps(): Promise<number> {
  const res = await request<{ count: number }>('/api/auth/locked-ips', {
    method: 'DELETE',
  })
  return res.count
}

export interface RememberedLoginSession {
  id: string
  origin: 'local' | 'remote'
  ip: string
  label: string
  userAgent: string
  createdAt: number
  lastSeenAt: number
  expiresAt: number
  current: boolean
}

export interface PendingLoginChallenge {
  id: string
  ip: string
  host: string
  label: string
  createdAt: number
  expiresAt: number
}

export async function fetchRememberedSessions(): Promise<RememberedLoginSession[]> {
  const res = await request<{ sessions: RememberedLoginSession[] }>('/api/auth/sessions')
  return res.sessions
}

export async function kickRememberedSession(sessionId: string): Promise<{ current: boolean }> {
  return request(`/api/auth/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' })
}

export async function kickOtherRememberedSessions(): Promise<LoginResponse> {
  return request('/api/auth/sessions/revoke-others', { method: 'POST', body: '{}' })
}

export async function fetchPendingLoginChallenges(): Promise<PendingLoginChallenge[]> {
  const res = await request<{ challenges: PendingLoginChallenge[] }>('/api/auth/login-challenges')
  return res.challenges
}

export async function approvePendingLogin(challengeId: string): Promise<void> {
  await request(`/api/auth/login-challenges/${encodeURIComponent(challengeId)}/approve`, { method: 'POST', body: '{}' })
}

export async function denyPendingLogin(challengeId: string): Promise<void> {
  await request(`/api/auth/login-challenges/${encodeURIComponent(challengeId)}/deny`, { method: 'POST', body: '{}' })
}
