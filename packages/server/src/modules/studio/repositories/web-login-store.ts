import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto'
import { getDb } from '../infrastructure/database'
import { LOGIN_CHALLENGES_TABLE, WEB_LOGIN_SESSIONS_TABLE } from '../infrastructure/database/schemas'

export const ACCESS_TTL_SECONDS = 12 * 60 * 60
export const REFRESH_TTL_SECONDS = 90 * 24 * 60 * 60
export const IDLE_TTL_SECONDS = 14 * 24 * 60 * 60
export const CHALLENGE_TTL_SECONDS = 5 * 60
const TOUCH_INTERVAL_MS = 5 * 60 * 1000
const MAX_PENDING_CHALLENGES = 3

export type WebLoginOrigin = 'local' | 'remote'
export type LoginChallengeStatus = 'pending' | 'approved' | 'denied' | 'expired' | 'consumed'

export interface WebLoginSessionRecord {
  id: string
  user_id: number
  refresh_hash: string
  origin: WebLoginOrigin
  ip: string
  user_agent: string
  label: string
  created_at: number
  last_seen_at: number
  refresh_expires_at: number
  idle_expires_at: number
  revoked_at: number | null
}

export interface LoginChallengeRecord {
  id: string
  user_id: number
  poll_hash: string
  status: LoginChallengeStatus
  ip: string
  user_agent: string
  host: string
  label: string
  created_at: number
  expires_at: number
  resolved_at: number | null
}

export interface LoginClientMeta {
  origin: WebLoginOrigin
  ip: string
  userAgent: string
  label: string
  host?: string
}

function hashSecret(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function secretsMatch(storedHash: string, raw: string): boolean {
  const actual = Buffer.from(hashSecret(raw), 'utf8')
  const expected = Buffer.from(storedHash, 'utf8')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

function newSecret(): string {
  return randomBytes(32).toString('base64url')
}

function sessionFromRow(row: WebLoginSessionRecord | undefined): WebLoginSessionRecord | null {
  if (!row) return null
  return {
    ...row,
    user_id: Number(row.user_id),
    created_at: Number(row.created_at),
    last_seen_at: Number(row.last_seen_at),
    refresh_expires_at: Number(row.refresh_expires_at),
    idle_expires_at: Number(row.idle_expires_at),
    revoked_at: row.revoked_at == null ? null : Number(row.revoked_at),
    origin: row.origin === 'remote' ? 'remote' : 'local',
  }
}

function challengeFromRow(row: LoginChallengeRecord | undefined): LoginChallengeRecord | null {
  if (!row) return null
  return {
    ...row,
    user_id: Number(row.user_id),
    created_at: Number(row.created_at),
    expires_at: Number(row.expires_at),
    resolved_at: row.resolved_at == null ? null : Number(row.resolved_at),
  }
}

function sessionUsable(row: WebLoginSessionRecord, now: number): boolean {
  return row.revoked_at == null && now < row.refresh_expires_at && now < row.idle_expires_at
}

export function pruneWebLoginRows(now = Date.now()): void {
  const db = getDb()
  if (!db) return
  const day = 24 * 60 * 60 * 1000
  db.prepare(
    `DELETE FROM ${LOGIN_CHALLENGES_TABLE}
     WHERE expires_at < ? AND status != 'pending'`,
  ).run(now - day)
  db.prepare(
    `UPDATE ${LOGIN_CHALLENGES_TABLE}
     SET status = 'expired', resolved_at = ?
     WHERE status = 'pending' AND expires_at <= ?`,
  ).run(now, now)
  db.prepare(
    `DELETE FROM ${WEB_LOGIN_SESSIONS_TABLE}
     WHERE (revoked_at IS NOT NULL AND revoked_at < ?)
        OR refresh_expires_at < ?`,
  ).run(now - 30 * day, now - day)
}

export function countPendingLoginChallenges(userId: number, now = Date.now()): number {
  const db = getDb()
  if (!db) return 0
  const row = db.prepare(
    `SELECT COUNT(*) AS count FROM ${LOGIN_CHALLENGES_TABLE}
     WHERE user_id = ? AND status = 'pending' AND expires_at > ?`,
  ).get(userId, now) as { count?: number } | undefined
  return Number(row?.count || 0)
}

export function createLoginChallenge(userId: number, meta: LoginClientMeta, now = Date.now()): { id: string; pollToken: string; expiresAt: number } | null {
  const db = getDb()
  if (!db) return null
  pruneWebLoginRows(now)
  if (countPendingLoginChallenges(userId, now) >= MAX_PENDING_CHALLENGES) return null
  const id = randomUUID()
  const pollToken = newSecret()
  const expiresAt = now + CHALLENGE_TTL_SECONDS * 1000
  db.prepare(
    `INSERT INTO ${LOGIN_CHALLENGES_TABLE}
      (id, user_id, poll_hash, status, ip, user_agent, host, label, created_at, expires_at)
     VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
  ).run(id, userId, hashSecret(pollToken), meta.ip, meta.userAgent.slice(0, 300), (meta.host || '').slice(0, 200), meta.label, now, expiresAt)
  return { id, pollToken, expiresAt }
}

export function listPendingLoginChallenges(userId: number, now = Date.now()): LoginChallengeRecord[] {
  const db = getDb()
  if (!db) return []
  pruneWebLoginRows(now)
  const rows = db.prepare(
    `SELECT * FROM ${LOGIN_CHALLENGES_TABLE}
     WHERE user_id = ? AND status = 'pending' AND expires_at > ?
     ORDER BY created_at ASC`,
  ).all(userId, now) as unknown as LoginChallengeRecord[]
  const challenges: LoginChallengeRecord[] = []
  for (const row of rows) {
    const challenge = challengeFromRow(row)
    if (challenge) challenges.push(challenge)
  }
  return challenges
}

export function isLoginChallengePending(challengeId: string, now = Date.now()): boolean {
  const db = getDb()
  if (!db) return false
  const row = db.prepare(
    `SELECT status, expires_at FROM ${LOGIN_CHALLENGES_TABLE} WHERE id = ?`,
  ).get(challengeId) as { status?: string; expires_at?: number } | undefined
  return row?.status === 'pending' && Number(row.expires_at) > now
}

export function resolveLoginChallenge(userId: number, challengeId: string, status: 'approved' | 'denied', now = Date.now()): LoginChallengeRecord | null {
  const db = getDb()
  if (!db) return null
  const current = challengeFromRow(db.prepare(
    `SELECT * FROM ${LOGIN_CHALLENGES_TABLE} WHERE id = ? AND user_id = ?`,
  ).get(challengeId, userId) as LoginChallengeRecord | undefined)
  if (!current || current.status !== 'pending' || current.expires_at <= now) return null
  db.prepare(
    `UPDATE ${LOGIN_CHALLENGES_TABLE} SET status = ?, resolved_at = ? WHERE id = ? AND status = 'pending'`,
  ).run(status, now, challengeId)
  return challengeFromRow(db.prepare(`SELECT * FROM ${LOGIN_CHALLENGES_TABLE} WHERE id = ?`).get(challengeId) as LoginChallengeRecord | undefined)
}

export function consumeApprovedChallenge(challengeId: string, pollToken: string, now = Date.now()): LoginChallengeRecord | 'pending' | 'denied' | 'expired' | 'used' | 'invalid' {
  const db = getDb()
  if (!db) return 'invalid'
  db.exec('BEGIN IMMEDIATE')
  try {
    const current = challengeFromRow(db.prepare(
      `SELECT * FROM ${LOGIN_CHALLENGES_TABLE} WHERE id = ?`,
    ).get(challengeId) as LoginChallengeRecord | undefined)
    if (!current || !secretsMatch(current.poll_hash, pollToken)) {
      db.exec('COMMIT')
      return 'invalid'
    }
    if (current.status === 'consumed') {
      db.exec('COMMIT')
      return 'used'
    }
    if (current.status === 'denied') {
      db.exec('COMMIT')
      return 'denied'
    }
    if (current.status === 'expired' || (current.status === 'pending' && current.expires_at <= now)) {
      db.prepare(
        `UPDATE ${LOGIN_CHALLENGES_TABLE} SET status = 'expired', resolved_at = ? WHERE id = ? AND status = 'pending'`,
      ).run(now, challengeId)
      db.exec('COMMIT')
      return 'expired'
    }
    if (current.status !== 'approved') {
      db.exec('COMMIT')
      return 'pending'
    }
    const result = db.prepare(
      `UPDATE ${LOGIN_CHALLENGES_TABLE} SET status = 'consumed', resolved_at = ? WHERE id = ? AND status = 'approved'`,
    ).run(now, challengeId)
    db.exec('COMMIT')
    return result.changes > 0 ? current : 'used'
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

export function insertWebLoginSession(userId: number, meta: LoginClientMeta, now = Date.now()): { record: WebLoginSessionRecord; refreshToken: string } | null {
  const db = getDb()
  if (!db) return null
  const id = randomUUID()
  const refreshToken = newSecret()
  const refreshExpiresAt = now + REFRESH_TTL_SECONDS * 1000
  const idleExpiresAt = Math.min(refreshExpiresAt, now + IDLE_TTL_SECONDS * 1000)
  db.prepare(
    `INSERT INTO ${WEB_LOGIN_SESSIONS_TABLE}
      (id, user_id, refresh_hash, origin, ip, user_agent, label, created_at, last_seen_at, refresh_expires_at, idle_expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    userId,
    hashSecret(refreshToken),
    meta.origin,
    meta.ip.slice(0, 80),
    meta.userAgent.slice(0, 300),
    meta.label.slice(0, 80),
    now,
    now,
    refreshExpiresAt,
    idleExpiresAt,
  )
  const record = sessionFromRow(db.prepare(`SELECT * FROM ${WEB_LOGIN_SESSIONS_TABLE} WHERE id = ?`).get(id) as WebLoginSessionRecord | undefined)
  return record ? { record, refreshToken } : null
}

export function rotateWebLoginSession(refreshToken: string, now = Date.now()): { record: WebLoginSessionRecord; refreshToken: string } | null {
  const db = getDb()
  if (!db) return null
  const currentHash = hashSecret(refreshToken)
  const matched = sessionFromRow(db.prepare(
    `SELECT * FROM ${WEB_LOGIN_SESSIONS_TABLE} WHERE refresh_hash = ?`,
  ).get(currentHash) as WebLoginSessionRecord | undefined)
  if (!matched || !sessionUsable(matched, now)) return null
  const nextToken = newSecret()
  const idleExpiresAt = Math.min(matched.refresh_expires_at, now + IDLE_TTL_SECONDS * 1000)
  const result = db.prepare(
    `UPDATE ${WEB_LOGIN_SESSIONS_TABLE}
     SET refresh_hash = ?, last_seen_at = ?, idle_expires_at = ?
     WHERE id = ? AND refresh_hash = ? AND revoked_at IS NULL`,
  ).run(hashSecret(nextToken), now, idleExpiresAt, matched.id, currentHash)
  if (result.changes < 1) return null
  const record = sessionFromRow(db.prepare(`SELECT * FROM ${WEB_LOGIN_SESSIONS_TABLE} WHERE id = ?`).get(matched.id) as WebLoginSessionRecord | undefined)
  return record ? { record, refreshToken: nextToken } : null
}

export function isWebSessionActive(sessionId: string, userId: number, now = Date.now()): boolean {
  const db = getDb()
  if (!db) return false
  try {
    const row = sessionFromRow(db.prepare(
      `SELECT * FROM ${WEB_LOGIN_SESSIONS_TABLE} WHERE id = ? AND user_id = ?`,
    ).get(sessionId, userId) as WebLoginSessionRecord | undefined)
    if (!row || !sessionUsable(row, now)) return false
    if (now - row.last_seen_at >= TOUCH_INTERVAL_MS) {
      const idleExpiresAt = Math.min(row.refresh_expires_at, now + IDLE_TTL_SECONDS * 1000)
      db.prepare(
        `UPDATE ${WEB_LOGIN_SESSIONS_TABLE} SET last_seen_at = ?, idle_expires_at = ? WHERE id = ? AND revoked_at IS NULL`,
      ).run(now, idleExpiresAt, row.id)
    }
    return true
  } catch {
    return false
  }
}

export function listActiveWebSessions(userId: number, now = Date.now()): WebLoginSessionRecord[] {
  const db = getDb()
  if (!db) return []
  const rows = db.prepare(
    `SELECT * FROM ${WEB_LOGIN_SESSIONS_TABLE}
     WHERE user_id = ? AND revoked_at IS NULL AND refresh_expires_at > ? AND idle_expires_at > ?
     ORDER BY last_seen_at DESC`,
  ).all(userId, now, now) as unknown as WebLoginSessionRecord[]
  const sessions: WebLoginSessionRecord[] = []
  for (const row of rows) {
    const session = sessionFromRow(row)
    if (session) sessions.push(session)
  }
  return sessions
}

export function revokeWebSession(userId: number, sessionId: string, now = Date.now()): boolean {
  const db = getDb()
  if (!db) return false
  const result = db.prepare(
    `UPDATE ${WEB_LOGIN_SESSIONS_TABLE} SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
  ).run(now, sessionId, userId)
  return result.changes > 0
}

export function revokeAllWebSessions(userId: number, now = Date.now()): number {
  const db = getDb()
  if (!db) return 0
  const result = db.prepare(
    `UPDATE ${WEB_LOGIN_SESSIONS_TABLE} SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`,
  ).run(now, userId)
  return Number(result.changes)
}
