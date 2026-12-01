import { expect, it } from 'vitest'
import {
  agentStatusKey, getAgentStatus, noteAgentRetry, noteAgentRunEnded, noteAgentRunStarted,
} from '../../packages/server/src/modules/studio/services/person/agent-status'

const dev = { runtime: 'hermes', profile: 'dev', provider: 'custom:magpie', model: 'auto/glm-5.4' }
const other = { runtime: 'hermes', profile: 'pm', provider: 'custom:magpie', model: 'auto/glm-5.4' }

it('keys status by the full selection so the same model under another profile is a different Agent', () => {
  expect(agentStatusKey(dev)).not.toBe(agentStatusKey(other))
  expect(agentStatusKey(dev)).toBe(agentStatusKey({ ...dev }))
})

it('tracks active runs, rate-limit cooldown and final outcome per Agent', () => {
  const id = `${Date.now()}-${Math.random()}`
  const selection = { ...dev, model: `auto/test-${id}` }
  noteAgentRunStarted(selection)
  noteAgentRunStarted(selection)
  expect(getAgentStatus(selection)).toMatchObject({ active: 2, cooldown_until: null, retries: 0 })
  // one run hits a 429: it ends, the Agent cools down and records the error
  noteAgentRunEnded(selection)
  noteAgentRetry(selection, 1_700_000_000_000, 'HTTP 429 Too Many Requests')
  expect(getAgentStatus(selection)).toMatchObject({ active: 1, cooldown_until: 1_700_000_000_000, retries: 1, last_error: 'HTTP 429 Too Many Requests' })
  // the other run finishes cleanly: cooldown and error history reset
  noteAgentRunEnded(selection)
  expect(getAgentStatus(selection)).toMatchObject({ active: 0, cooldown_until: null, retries: 0, last_error: '' })
  // never below zero even if an end is reported without a start
  noteAgentRunEnded(selection, 'boom')
  expect(getAgentStatus(selection)).toMatchObject({ active: 0, last_error: 'boom' })
})

it('returns an idle status for Agents that never ran', () => {
  expect(getAgentStatus({ ...other, model: 'auto/never' })).toEqual({ active: 0, cooldown_until: null, retries: 0, last_error: '', last_error_at: null, last_finished_at: null })
})
