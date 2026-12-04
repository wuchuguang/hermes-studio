import { isNativeCodingAgent } from '../../contracts/agents/native-coding-agents'
import {
  getSession,
  getSessionDetailPaginated,
  type PaginatedSessionDetailResult,
} from '../../repositories/session-store'
import { findSessionProfileFromDb, getSessionDetailPaginatedFromDbWithProfile } from '../../../hermes/services/history/sessions-db'
import { getRecordedUsageTotals, getUsage } from '../../repositories/usage-store'
import { logger } from '../../public/logging'
import { handleMessage } from './message-format'
import { estimateUsageTokensFromMessages } from './usage'
import { estimateSessionContextTokens } from './context-usage'
import { getSessionContextUsageEstimate } from '../../repositories/session-context-usage'
import type { ChatRunSource, SessionState } from './types'
import { historySessionSource, isBuiltinEkkoAgent } from '../../contracts/history-source'
import { enrichPiDispatchStartMessages, resolvePiTaskLifecycleStatus } from './pi-task-lifecycle'

function restoreBackgroundDelegations(
  messages: any[],
  profile = 'default',
): SessionState['backgroundDelegations'] {
  const delegations: NonNullable<SessionState['backgroundDelegations']> = {}
  const settledPiTaskStatus = new Map<string, 'completed' | 'interrupted' | 'failed'>()
  for (const message of messages) {
    if (message.role !== 'tool') continue
    if (message.tool_name !== 'pi_dispatch_collect' && message.tool_name !== 'pi_dispatch_stop') continue
    try {
      const payload = JSON.parse(String(message.content || '')) as Record<string, unknown>
      const taskId = String(payload.id || '').trim()
      if (payload.ok === true && taskId) {
        settledPiTaskStatus.set(`pi:${taskId}`, message.tool_name === 'pi_dispatch_stop' ? 'interrupted' : 'completed')
      }
    } catch {
      // ignore malformed tool output
    }
  }
  for (const message of messages) {
    if (message.role !== 'tool') continue
    if (message.tool_name === 'pi_dispatch_start') {
      try {
        const payload = JSON.parse(String(message.content || '')) as Record<string, unknown>
        const taskId = String(payload.id || '').trim()
        if (payload.ok !== true || !taskId) continue
        const delegationId = String(payload.subagent_id || '').trim() || `pi:${taskId}`
        let status: 'running' | 'completed' | 'failed' | 'interrupted' =
          settledPiTaskStatus.get(delegationId) || resolvePiTaskLifecycleStatus(taskId, profile)
        if (message.display_content) {
          const display = JSON.parse(String(message.display_content)) as Record<string, unknown>
          const displayStatus = String(display.status || display.lifecycle_status || '').toLowerCase()
          if (displayStatus === 'completed') status = 'completed'
          else if (displayStatus === 'failed' || displayStatus === 'error') status = 'failed'
          else if (displayStatus === 'interrupted' || displayStatus === 'cancelled' || displayStatus === 'stopped') status = 'interrupted'
          else if (displayStatus === 'running') status = resolvePiTaskLifecycleStatus(taskId, profile)
        }
        if (status === 'running') {
          status = resolvePiTaskLifecycleStatus(taskId, profile)
        }
        delegations[delegationId] = {
          delegationId,
          status,
          updatedAt: Number(message.timestamp || 0) * 1000 || Date.now(),
          toolCallId: String(message.tool_call_id || '').trim() || undefined,
          messageId: message.id,
          dispatchPayload: {
            ...payload,
            runtime: 'pi',
            mode: 'background',
            delegation_id: delegationId,
            subagent_id: delegationId,
            pi_task_id: taskId,
            status,
          },
        }
      } catch {
        // Non-JSON pi_dispatch_start results are ignored.
      }
      continue
    }
    if (message.tool_name !== 'delegate_task') continue
    try {
      const payload = JSON.parse(String(message.content || '')) as Record<string, unknown>
      const delegationId = String(payload.delegation_id || '').trim()
      if (payload.runtime === 'ekko' || payload.mode !== 'background' || !delegationId) continue
      let status: 'running' | 'completed' | 'failed' | 'interrupted' = 'running'
      if (message.display_content) {
        const display = JSON.parse(String(message.display_content)) as Record<string, unknown>
        const displayStatus = String(display.status || '').toLowerCase()
        if (displayStatus === 'completed') status = 'completed'
        else if (displayStatus === 'failed' || displayStatus === 'error') status = 'failed'
        else if (displayStatus === 'interrupted' || displayStatus === 'cancelled') status = 'interrupted'
      }
      delegations[delegationId] = {
        delegationId,
        status,
        updatedAt: Number(message.timestamp || 0) * 1000 || Date.now(),
        toolCallId: String(message.tool_call_id || '').trim() || undefined,
        messageId: message.id,
        dispatchPayload: payload,
      }
    } catch {
      // Non-JSON delegate results are not background dispatch records.
    }
  }
  return delegations
}

export function resolveRunSource(source?: string, sessionId?: string): ChatRunSource {
  if (source === 'builtin_agent' || source === 'coding_agent' || source === 'global_agent' || source === 'workflow' || source === 'group_chat' || source === 'cli') return source
  if (sessionId) {
    const storedSession = getSession(sessionId)
    const stored = historySessionSource(storedSession || {})
    if (stored === 'builtin_agent' || stored === 'coding_agent' || stored === 'global_agent' || stored === 'workflow' || stored === 'group_chat' || stored === 'cli') return stored
  }
  return 'cli'
}

export async function loadSessionStateFromDb(sid: string, _sessionMap: Map<string, SessionState>): Promise<SessionState> {
  // Await the real load: the sync placeholder below carries isWorking: true as a
  // loading lock, and resume used to emit that to clients as a finished-looking
  // run ("正在执行" forever) with an empty message page.
  return readSessionStateFromDbAsync(sid)
}

/** Synchronous-entry variant: fires the async hydration and returns an empty
 *  working state immediately. Cache admission treats it as "loading"; the
 *  async completion replaces the state via the session map. */
export function readSessionStateFromDb(sid: string): SessionState {
  const placeholder: SessionState = { messages: [], isWorking: true, events: [], queue: [] }
  void Promise.resolve(readSessionStateFromDbAsync(sid)).then((state) => {
    Object.assign(placeholder, state)
    placeholder.isWorking = state.isWorking
  })
  return placeholder
}
const readSessionStateFromDbAsync = async (sid: string): Promise<SessionState> => {
  try {
    const displayStartedAt = Date.now()
    let actualDetail = getSessionDetailPaginated(sid)

    // Desktop sessions live in a hermes state.db, not in the studio-local DB.
    // Desktop Bot Mode gives each bot profile its own db (profiles/<name>/
    // state.db), so locate the owning db by id instead of assuming the root one
    // — a hardcoded 'default' never sees sessions of profiles like dev/pm/qa.
    const stateDbProfile = (await findSessionProfileFromDb(sid)) ?? 'default'

    // Freshness probe: a stale local snapshot (source often mislabeled 'cli')
    // must not shadow a live state.db session that has grown past it — resume
    // would keep serving outdated messages. Compare cheap counts first.
    if (actualDetail) {
      try {
        const { getSessionMessageCountFromDbWithProfile } = await import('../../../hermes/services/history/sessions-db')
        const stateCount = await getSessionMessageCountFromDbWithProfile(sid, stateDbProfile)
        if (stateCount != null && stateCount > (actualDetail.total || 0)) {
          const freshDetail = await getSessionDetailPaginatedFromDbWithProfile(sid, stateDbProfile)
          if (freshDetail) {
            actualDetail = freshDetail as unknown as PaginatedSessionDetailResult
            logger.info('[chat-run-socket] session %s local snapshot stale (< %d), loaded from state.db', sid, stateCount)
          }
        }
      } catch (probeErr) {
        logger.warn(probeErr, '[chat-run-socket] state.db freshness probe failed for %s', sid)
      }
    }
    if (!actualDetail) {
      try {
        const fallbackDetail = await getSessionDetailPaginatedFromDbWithProfile(sid, stateDbProfile)
        if (fallbackDetail) {
          actualDetail = fallbackDetail as unknown as PaginatedSessionDetailResult
          logger.info('[chat-run-socket] session %s loaded from shared state.db fallback (%d messages)', sid, fallbackDetail.messages.length)
        }
      } catch (fallbackErr) {
        logger.warn(fallbackErr, '[chat-run-socket] state.db fallback failed for %s', sid)
      }
    }

    const messages = actualDetail?.messages ? handleMessage(actualDetail.messages, sid) : []
    // A session keeps the model it was created with or that the user explicitly
    // switched; state.db only learns a model once its own run starts, so copying
    // it back here reverted web-side switches on every refresh/resume.
    const displayElapsedMs = Date.now() - displayStartedAt
    const displayPayload = {
      sessionId: sid,
      rows: actualDetail?.messages.length || 0,
      total: actualDetail?.total || 0,
      elapsedMs: displayElapsedMs,
    }
    logger.info(displayPayload, '[chat-run-socket] display page loaded')
    if (displayElapsedMs > 1_000) logger.warn(displayPayload, '[chat-run-socket] slow display page load')

    let inputTokens: number
    let outputTokens: number
    let contextTokens: number | undefined
    const session = actualDetail?.session || getSession(sid)
    const usageSource = isBuiltinEkkoAgent(session?.agent)
      ? 'ekko_agent'
      : session?.source === 'coding_agent' || ['codex', 'pi', 'grok', 'opencode', 'dsh', 'claude', 'claude-code', 'claude_code', 'cursor', 'antigravity', 'qwen', 'kimi', 'codebuddy', 'qoder', 'copilot', 'zcode'].includes(session?.agent || '')
        ? 'coding_agent'
        : 'hermes'
    const totals = getRecordedUsageTotals(sid, usageSource)
    const latestUsage = getUsage(sid)
    const hasPersistedUsage = !!latestUsage || totals.inputTokens > 0 || totals.outputTokens > 0
    const pageUsage = hasPersistedUsage ? totals : estimateUsageTokensFromMessages(messages)
    inputTokens = hasPersistedUsage ? totals.inputTokens : pageUsage.inputTokens
    outputTokens = hasPersistedUsage ? totals.outputTokens : pageUsage.outputTokens
    // Cursor reports aggregate turn usage, not a current context snapshot.
    if (latestUsage && (!session?.history_cleared_at || latestUsage.created_at > session.history_cleared_at)
      && (session?.agent !== 'cursor' && (session?.agent !== 'antigravity' && !isNativeCodingAgent(session?.agent)))) {
      contextTokens = Number(latestUsage.input_tokens || 0) + Number(latestUsage.output_tokens || 0)
    }
    if (contextTokens == null && usageSource !== 'coding_agent') {
      contextTokens = getSessionContextUsageEstimate(sid)?.tokens ?? estimateSessionContextTokens(sid)
    }

    logger.info('[chat-run-socket] loaded session %s from DB (%d messages)', sid, messages.length)
    enrichPiDispatchStartMessages(messages, stateDbProfile)
    const resolvedProfile = session?.profile && session.profile !== 'default'
      ? session.profile
      : stateDbProfile
    return {
      profile: resolvedProfile,
      messages,
      messageTotal: actualDetail?.total || messages.length,
      messageLoadedCount: actualDetail?.messages.length || messages.length,
      messagePageLimit: actualDetail?.limit,
      messageStateBaselineCount: messages.length,
      hasMoreBefore: actualDetail?.hasMore || false,
      isWorking: false,
      events: [],
      inputTokens,
      outputTokens,
      cacheReadTokens: totals.cacheReadTokens || 0,
      cacheWriteTokens: totals.cacheWriteTokens || 0,
      contextTokens,
      queue: [],
      backgroundDelegations: restoreBackgroundDelegations(messages, stateDbProfile),
    }
  } catch (err) {
    logger.warn(err, '[chat-run-socket] failed to load session %s from DB', sid)
    return { messages: [], isWorking: false, events: [], queue: [] }
  }
}
