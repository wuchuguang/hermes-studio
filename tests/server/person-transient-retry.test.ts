import { expect, it } from 'vitest'
import {
  TRANSIENT_RETRY_DELAYS_MS, TRANSIENT_RETRY_MAX, forgetTransientRetries, isTransientProviderError, planTransientRetry,
} from '../../packages/server/src/modules/studio/services/person/transient-retry'

it('treats 429 / rate limit / 5xx / network errors as transient but billing and auth errors as final', () => {
  for (const reason of ['HTTP 429 Too Many Requests', 'rate_limit_error: RPM exceeded', 'Provider overloaded', 'status 503 Service Unavailable', 'fetch failed: ECONNRESET', 'quota exceeded for this minute']) {
    expect(isTransientProviderError(reason), reason).toBe(true)
  }
  for (const reason of ['insufficient_quota: check your billing', '401 Unauthorized', 'Invalid API key', 'Model unavailable or changed']) {
    expect(isTransientProviderError(reason), reason).toBe(false)
  }
})

it('re-queues with increasing backoff, then reports exhausted instead of looping forever', () => {
  const id = 'exec-retry-test'
  const now = 1_000_000
  const first = planTransientRetry(id, 'HTTP 429', now)
  const second = planTransientRetry(id, 'HTTP 429', now)
  const third = planTransientRetry(id, 'HTTP 429', now)
  expect([first, second, third].map(plan => plan.transient && plan.retry_at)).toEqual(TRANSIENT_RETRY_DELAYS_MS.map(delay => now + delay))
  const exhausted = planTransientRetry(id, 'HTTP 429', now)
  expect(exhausted).toEqual({ transient: true, attempt: TRANSIENT_RETRY_MAX + 1, retry_at: null })
  // exhausted clears the counter, so a later failure starts over instead of being instantly final
  expect(planTransientRetry(id, 'HTTP 429', now)).toMatchObject({ transient: true, attempt: 1 })
})

it('never retries non-transient failures and forgets finished executions', () => {
  expect(planTransientRetry('exec-other', 'Model unavailable or changed')).toEqual({ transient: false })
  planTransientRetry('exec-forget', 'HTTP 429')
  forgetTransientRetries('exec-forget')
  expect(planTransientRetry('exec-forget', 'HTTP 429')).toMatchObject({ transient: true, attempt: 1 })
})
