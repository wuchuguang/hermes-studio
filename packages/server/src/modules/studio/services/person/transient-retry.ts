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

// shortcut: retry counts live in memory and reset on a server restart; a durable counter needs a schema migration
const attempts = new Map<string, number>()

export function isTransientProviderError(reason: string): boolean {
  return !NOT_TRANSIENT.test(reason) && TRANSIENT.test(reason)
}

/** attempt = 1..MAX get a retry_at; attempt MAX+1 means "transient but exhausted" (retry_at null). */
export function planTransientRetry(executionId: string, reason: string, now = Date.now()): TransientRetryPlan {
  if (!isTransientProviderError(reason)) return { transient: false }
  const attempt = (attempts.get(executionId) || 0) + 1
  if (attempt > TRANSIENT_RETRY_MAX) {
    attempts.delete(executionId)
    return { transient: true, attempt, retry_at: null }
  }
  attempts.set(executionId, attempt)
  return { transient: true, attempt, retry_at: now + TRANSIENT_RETRY_DELAYS_MS[attempt - 1] }
}

/** Call when an execution finishes so a later, unrelated failure starts from a clean count. */
export function forgetTransientRetries(executionId: string) {
  attempts.delete(executionId)
}
