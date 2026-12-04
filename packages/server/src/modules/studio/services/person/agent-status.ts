import { getDb } from '../../infrastructure/database'

/**
 * Runtime status per execution Agent, keyed by its selection (runtime|profile|provider|model).
 * `active` is process-local (resets on restart), while `cooldown_until`, `retries`, and error
 * history are persisted in SQLite (`person_agent_runtime_status`) so restarts never forget a
 * rate-limit cooldown.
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
function loadPersisted(key: string): AgentRuntimeStatus | null {
  try {
    const db = getDb()
    if (!db) return null
    const row = db.prepare('SELECT cooldown_until, retries, last_error, last_error_at, last_finished_at FROM person_agent_runtime_status WHERE agent_key=?').get(key) as {
      cooldown_until: number | null; retries: number; last_error: string; last_error_at: number | null; last_finished_at: number | null
    } | undefined
    if (!row) return null
    return {
      active: 0,
      cooldown_until: row.cooldown_until ?? null,
      retries: Number(row.retries || 0),
      last_error: String(row.last_error || ''),
      last_error_at: row.last_error_at ?? null,
      last_finished_at: row.last_finished_at ?? null,
    }
  } catch {
    return null
  }
}
function persistStatus(key: string, status: AgentRuntimeStatus) {
  try {
    const db = getDb()
    if (!db) return
    db.prepare(`INSERT INTO person_agent_runtime_status(agent_key, cooldown_until, retries, last_error, last_error_at, last_finished_at, updated_at)
      VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(agent_key) DO UPDATE SET cooldown_until=excluded.cooldown_until, retries=excluded.retries,
      last_error=excluded.last_error, last_error_at=excluded.last_error_at, last_finished_at=excluded.last_finished_at, updated_at=excluded.updated_at`)
      .run(key, status.cooldown_until, status.retries, status.last_error, status.last_error_at, status.last_finished_at, Date.now())
  } catch { /* ignore when SQLite table is absent in isolated unit tests */ }
}
function entry(selection: AgentSelectionLike): AgentRuntimeStatus {
  const key = agentStatusKey(selection)
  let status = statuses.get(key)
  if (!status) { status = loadPersisted(key) || { ...EMPTY }; statuses.set(key, status) }
  return status
}
const clip = (text: string) => text.slice(0, 300)

export function noteAgentRunStarted(selection: AgentSelectionLike) { entry(selection).active += 1 }
/** A run of this Agent ended (success or final failure). Pass error for failures. */
export function noteAgentRunEnded(selection: AgentSelectionLike, error = '') {
  const key = agentStatusKey(selection)
  const status = entry(selection)
  status.active = Math.max(0, status.active - 1)
  status.cooldown_until = null
  status.retries = 0
  status.last_finished_at = Date.now()
  // A clean run clears the failure history so the UI does not keep showing "recently failed".
  if (error) { status.last_error = clip(error); status.last_error_at = Date.now() } else { status.last_error = ''; status.last_error_at = null }
  persistStatus(key, status)
}
/** A transient provider failure re-queued this run: the Agent is cooling down until retryAt. */
export function noteAgentRetry(selection: AgentSelectionLike, retryAt: number, error: string) {
  const key = agentStatusKey(selection)
  const status = entry(selection)
  status.cooldown_until = retryAt
  status.retries += 1
  status.last_error = clip(error)
  status.last_error_at = Date.now()
  persistStatus(key, status)
}
export function getAgentStatus(selection: AgentSelectionLike): AgentRuntimeStatus {
  const key = agentStatusKey(selection)
  let status = statuses.get(key)
  if (!status) {
    const persisted = loadPersisted(key)
    if (persisted) { statuses.set(key, persisted); status = persisted }
  }
  return status ? { ...status } : { ...EMPTY }
}
