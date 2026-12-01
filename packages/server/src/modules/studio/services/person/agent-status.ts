/**
 * In-memory runtime status per execution Agent, keyed by its selection (runtime|profile|provider|model).
 * Surfaced in the Person snapshot (agent_statuses) and bot_agents_list so both the user and the Bot
 * can see which worker is busy, cooling down after a rate limit, or recently failed.
 * shortcut: process-local; a restart clears it, which only loses the display, never the work.
 */
export type AgentSelectionLike = { runtime?: string; profile?: string; provider?: string; model?: string }
export type AgentRuntimeStatus = {
  active: number
  cooldown_until: number | null
  retries: number
  last_error: string
  last_error_at: number | null
  last_finished_at: number | null
}
const EMPTY: AgentRuntimeStatus = { active: 0, cooldown_until: null, retries: 0, last_error: '', last_error_at: null, last_finished_at: null }
const statuses = new Map<string, AgentRuntimeStatus>()

export function agentStatusKey(selection: AgentSelectionLike): string {
  return [selection.runtime, selection.profile, selection.provider, selection.model].map(value => String(value ?? '')).join('|')
}
function entry(selection: AgentSelectionLike): AgentRuntimeStatus {
  const key = agentStatusKey(selection)
  let status = statuses.get(key)
  if (!status) { status = { ...EMPTY }; statuses.set(key, status) }
  return status
}
const clip = (text: string) => text.slice(0, 300)

export function noteAgentRunStarted(selection: AgentSelectionLike) { entry(selection).active += 1 }
/** A run of this Agent ended (success or final failure). Pass error for failures. */
export function noteAgentRunEnded(selection: AgentSelectionLike, error = '') {
  const status = entry(selection)
  status.active = Math.max(0, status.active - 1)
  status.cooldown_until = null
  status.retries = 0
  status.last_finished_at = Date.now()
  // A clean run clears the failure history so the UI does not keep showing "recently failed".
  if (error) { status.last_error = clip(error); status.last_error_at = Date.now() } else { status.last_error = ''; status.last_error_at = null }
}
/** A transient provider failure re-queued this run: the Agent is cooling down until retryAt. */
export function noteAgentRetry(selection: AgentSelectionLike, retryAt: number, error: string) {
  const status = entry(selection)
  status.cooldown_until = retryAt
  status.retries += 1
  status.last_error = clip(error)
  status.last_error_at = Date.now()
}
export function getAgentStatus(selection: AgentSelectionLike): AgentRuntimeStatus {
  const status = statuses.get(agentStatusKey(selection))
  return status ? { ...status } : { ...EMPTY }
}
