import { getDb } from '../../infrastructure/database'

/**
 * Transient provider failures (429 / rate limit / quota, 5xx, network resets) must not fail a
 * task outright: the execution is re-queued with backoff and the scheduler claims it again.
 * Billing-style outages (insufficient_quota / credit) are NOT transient — they need a human.
 */
const NOT_TRANSIENT = /insufficient_quota|billing|credit|balance|invalid.?api.?key|unauthorized|forbidden|\b40[13]\b/i
const TRANSIENT = /\b429\b|rate[\s_-]?limit|too many requests|quota|overload(?:ed)?|\b50[234]\b|service unavailable|econnreset|econnrefused|etimedout|socket hang up|fetch failed|network error|temporarily unavailable|gateway timeout/i
export const TRANSIENT_RETRY_DELAYS_MS = [30_000, 120_000, 480_000]
export const TRANSIENT_RETRY_MAX = TRANSIENT_RETRY_DELAYS_MS.length
export type TransientRetryPlan = { transient: false } | { transient: true; attempt: number; retry_at: number | null }

// Durable SQLite-backed retry counts with in-memory fallback when SQLite is absent in isolated unit tests.
const attempts = new Map<string, number>()

function readAttempts(executionId: string): number {
  const cached = attempts.get(executionId)
  if (cached !== undefined) return cached
  try {
    const db = getDb()
    if (!db) return 0
    const row = db.prepare('SELECT attempts FROM person_transient_retries WHERE execution_id=?').get(executionId) as { attempts?: number } | undefined
    const value = Number(row?.attempts || 0)
    if (value > 0) attempts.set(executionId, value)
    return value
  } catch {
    return 0
  }
}

function writeAttempts(executionId: string, count: number) {
  if (count <= 0) {
    attempts.delete(executionId)
    try { getDb()?.prepare('DELETE FROM person_transient_retries WHERE execution_id=?').run(executionId) } catch { /* ignore */ }
    return
  }
  attempts.set(executionId, count)
  try {
    getDb()?.prepare('INSERT INTO person_transient_retries(execution_id, attempts, updated_at) VALUES (?,?,?) ON CONFLICT(execution_id) DO UPDATE SET attempts=excluded.attempts, updated_at=excluded.updated_at')
      .run(executionId, count, Date.now())
  } catch { /* ignore */ }
}

export function isTransientProviderError(reason: string): boolean {
  return !NOT_TRANSIENT.test(reason) && TRANSIENT.test(reason)
}

/** attempt = 1..MAX get a retry_at; attempt MAX+1 means "transient but exhausted" (retry_at null). */
export function planTransientRetry(executionId: string, reason: string, now = Date.now()): TransientRetryPlan {
  if (!isTransientProviderError(reason)) return { transient: false }
  const attempt = readAttempts(executionId) + 1
  if (attempt > TRANSIENT_RETRY_MAX) {
    writeAttempts(executionId, 0)
    return { transient: true, attempt, retry_at: null }
  }
  writeAttempts(executionId, attempt)
  return { transient: true, attempt, retry_at: now + TRANSIENT_RETRY_DELAYS_MS[attempt - 1] }
}

/** Call when an execution finishes so a later, unrelated failure starts from a clean count. */
export function forgetTransientRetries(executionId: string) {
  writeAttempts(executionId, 0)
}
