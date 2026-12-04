import type { Context } from 'koa'
import { logger } from '../../public/logging'
import { issueSessionJwt } from '../../middleware/auth'
import { findUserById, bumpUserTokenEpoch, type UserRecord } from '../../repositories/users-store'
import {
  ACCESS_TTL_SECONDS,
  consumeApprovedChallenge,
  countPendingLoginChallenges,
  createLoginChallenge,
  insertWebLoginSession,
  isLoginChallengePending,
  listActiveWebSessions,
  listPendingLoginChallenges,
  resolveLoginChallenge,
  revokeAllWebSessions,
  revokeWebSession,
  rotateWebLoginSession,
  type LoginChallengeRecord,
  type WebLoginOrigin,
  type WebLoginSessionRecord,
} from '../../repositories/web-login-store'
import { notifyLocalLoginApproval } from './local-login-notice'
import { isLocalConsoleRequest } from './request-origin'

export interface RememberedLogin {
  sessionId: string
  accessToken: string
  refreshToken: string
}

export interface PendingLoginChallenge {
  challengeId: string
  pollToken: string
  expiresAt: number
}

export interface PublicWebSession {
  id: string
  origin: WebLoginOrigin
  ip: string
  label: string
  userAgent: string
  createdAt: number
  lastSeenAt: number
  expiresAt: number
  current: boolean
}

export interface PublicLoginChallenge {
  id: string
  ip: string
  host: string
  label: string
  createdAt: number
  expiresAt: number
}

function clientMeta(ctx: Context, origin: WebLoginOrigin) {
  const userAgent = String(ctx.get('user-agent') || '').slice(0, 300)
  return {
    origin,
    ip: String(ctx.ip || '').slice(0, 80) || 'unknown',
    userAgent,
    label: describeClient(userAgent),
    host: String(ctx.host || ctx.get('host') || '').slice(0, 200),
  }
}

export function describeClient(userAgent: string): string {
  const ua = userAgent || ''
  let os = '未知系统'
  if (/iPad/.test(ua)) os = 'iPad'
  else if (/iPhone/.test(ua)) os = 'iPhone'
  else if (/Android/.test(ua)) os = 'Android'
  else if (/Mac OS X|Macintosh/.test(ua)) os = 'Mac'
  else if (/Windows/.test(ua)) os = 'Windows'
  else if (/Linux/.test(ua)) os = 'Linux'
  let browser = '浏览器'
  if (/Edg\//.test(ua)) browser = 'Edge'
  else if (/Chrome\//.test(ua)) browser = 'Chrome'
  else if (/Firefox\//.test(ua)) browser = 'Firefox'
  else if (/Safari\//.test(ua)) browser = 'Safari'
  return `${os} · ${browser}`
}

async function issueForSession(user: UserRecord, session: WebLoginSessionRecord, refreshToken: string): Promise<RememberedLogin> {
  const accessToken = await issueSessionJwt(user, session.id, ACCESS_TTL_SECONDS)
  return { sessionId: session.id, accessToken, refreshToken }
}

export async function rememberLogin(user: UserRecord, ctx: Context): Promise<RememberedLogin | null> {
  const origin: WebLoginOrigin = isLocalConsoleRequest(ctx) ? 'local' : 'remote'
  const created = insertWebLoginSession(user.id, clientMeta(ctx, origin))
  if (!created) return null
  const fresh = findUserById(user.id) || user
  const issued = await issueForSession(fresh, created.record, created.refreshToken)
  logger.info(
    { userId: user.id, username: user.username, sessionId: issued.sessionId, origin, ip: created.record.ip, label: created.record.label },
    '已记住登录会话',
  )
  return issued
}

const DUPLICATE_REMOTE_LOGIN_MS = 15_000
const recentRemoteLogins = new Map<string, PendingLoginChallenge & { at: number }>()

function remoteLoginFingerprint(userId: number, meta: { ip: string; userAgent: string }): string {
  return `${userId}\n${meta.ip}\n${meta.userAgent}`
}

function reuseRecentRemoteLogin(key: string, now: number): PendingLoginChallenge | null {
  const recent = recentRemoteLogins.get(key)
  if (!recent) return null
  if (now - recent.at > DUPLICATE_REMOTE_LOGIN_MS || !isLoginChallengePending(recent.challengeId, now)) {
    recentRemoteLogins.delete(key)
    return null
  }
  return { challengeId: recent.challengeId, pollToken: recent.pollToken, expiresAt: recent.expiresAt }
}

export function beginRemoteLogin(user: UserRecord, ctx: Context): PendingLoginChallenge | 'limit' | null {
  const meta = clientMeta(ctx, 'remote')
  const now = Date.now()
  const fingerprint = remoteLoginFingerprint(user.id, meta)
  const reused = reuseRecentRemoteLogin(fingerprint, now)
  if (reused) {
    logger.info(
      { userId: user.id, username: user.username, challengeId: reused.challengeId, ip: meta.ip, label: meta.label, host: meta.host },
      '同一公网登录在短时间内重复提交，沿用待确认记录',
    )
    return reused
  }
  if (countPendingLoginChallenges(user.id) >= 3) return 'limit'
  const created = createLoginChallenge(user.id, meta)
  if (!created) return countPendingLoginChallenges(user.id) >= 3 ? 'limit' : null
  logger.info(
    { userId: user.id, username: user.username, challengeId: created.id, ip: meta.ip, label: meta.label, host: meta.host },
    '公网登录已通过密码校验，等待本机确认',
  )
  notifyLocalLoginApproval({ username: user.username, ip: meta.ip, label: meta.label, challengeId: created.id })
  const pending = { challengeId: created.id, pollToken: created.pollToken, expiresAt: created.expiresAt }
  recentRemoteLogins.set(fingerprint, { ...pending, at: now })
  return pending
}

export async function pollRemoteLogin(challengeId: string, pollToken: string): Promise<
  | { status: 'pending' | 'denied' | 'expired' | 'used' | 'invalid' }
  | { status: 'approved'; login: RememberedLogin; user: UserRecord }
> {
  const outcome = consumeApprovedChallenge(challengeId, pollToken)
  if (outcome === 'pending' || outcome === 'denied' || outcome === 'expired' || outcome === 'used' || outcome === 'invalid') {
    return { status: outcome }
  }
  const user = findUserById(outcome.user_id)
  if (!user || user.status !== 'active') return { status: 'invalid' }
  const created = insertWebLoginSession(user.id, {
    origin: 'remote',
    ip: outcome.ip,
    userAgent: outcome.user_agent,
    label: outcome.label,
    host: outcome.host,
  })
  if (!created) return { status: 'invalid' }
  const fresh = findUserById(user.id) || user
  const login = await issueForSession(fresh, created.record, created.refreshToken)
  logger.info(
    { userId: user.id, username: user.username, sessionId: login.sessionId, challengeId: outcome.id, ip: outcome.ip, label: outcome.label },
    '本机已同意公网登录，并记住该设备',
  )
  return { status: 'approved', login, user: fresh }
}

export function listVisibleChallenges(userId: number): PublicLoginChallenge[] {
  return listPendingLoginChallenges(userId).map(challenge => ({
    id: challenge.id,
    ip: challenge.ip,
    host: challenge.host,
    label: challenge.label,
    createdAt: challenge.created_at,
    expiresAt: challenge.expires_at,
  }))
}

export function decideLoginChallenge(user: UserRecord, challengeId: string, decision: 'approved' | 'denied'): LoginChallengeRecord | null {
  const challenge = resolveLoginChallenge(user.id, challengeId, decision)
  if (!challenge) return null
  logger.info(
    { userId: user.id, username: user.username, challengeId, decision, ip: challenge.ip, label: challenge.label },
    decision === 'approved' ? '本机已同意登录请求' : '本机已拒绝登录请求',
  )
  return challenge
}

export function listRememberedSessions(userId: number, currentSessionId?: string): PublicWebSession[] {
  return listActiveWebSessions(userId).map(session => ({
    id: session.id,
    origin: session.origin,
    ip: session.ip,
    label: session.label,
    userAgent: session.user_agent,
    createdAt: session.created_at,
    lastSeenAt: session.last_seen_at,
    expiresAt: session.refresh_expires_at,
    current: session.id === currentSessionId,
  }))
}

export function kickRememberedSession(userId: number, sessionId: string): boolean {
  const revoked = revokeWebSession(userId, sessionId)
  if (revoked) logger.info({ userId, sessionId }, '已踢下线登录会话')
  return revoked
}

export async function kickOtherRememberedSessions(user: UserRecord, ctx: Context): Promise<RememberedLogin | null> {
  bumpUserTokenEpoch(user.id)
  const removed = revokeAllWebSessions(user.id)
  const fresh = findUserById(user.id) || user
  const issued = await rememberLogin(fresh, ctx)
  logger.info(
    { userId: user.id, username: user.username, removed, sessionId: issued?.sessionId || '' },
    '已踢下线其余登录，并为当前设备签发新的记住会话',
  )
  return issued
}

export async function replaceRememberedLogin(userId: number, ctx: Context): Promise<RememberedLogin | null> {
  const user = findUserById(userId)
  if (!user || user.status !== 'active') return null
  revokeAllWebSessions(user.id)
  return rememberLogin(user, ctx)
}

export async function refreshRememberedLogin(refreshToken: string): Promise<{ login: RememberedLogin; user: UserRecord } | null> {
  const rotated = rotateWebLoginSession(refreshToken)
  if (!rotated) return null
  const user = findUserById(rotated.record.user_id)
  if (!user || user.status !== 'active') {
    revokeWebSession(rotated.record.user_id, rotated.record.id)
    return null
  }
  const login = await issueForSession(user, rotated.record, rotated.refreshToken)
  return { login, user }
}

export function revokeRememberedSessions(userId: number): number {
  const removed = revokeAllWebSessions(userId)
  if (removed > 0) logger.info({ userId, removed }, '已吊销该用户的全部已记住登录')
  return removed
}
