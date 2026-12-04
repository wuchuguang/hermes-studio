import { personMemories } from './memory'
import { readPersonSession, personChatBusy } from './chat-agent'
import { personError, personRevision, personText } from '../../contracts/person'
import { personSettings, savePersonSettings,
  listPersonTasks, listPersonSchedules, personInteractions } from '../../repositories/person-store'
import { effectivePersonSettings, personModelSelection, personUser, validatePersonSelection, PERSON_REASONING_EFFORTS } from './catalog'
import { validatePersonAgents } from './agents'
import { isAbsolute } from 'node:path'
import { normalizeDirectoryTarget, requireExistingWorkspaceDirectory } from '../workspace/directory'
import { personHasPendingWork } from '../../repositories/person-history-store'
import { personConversationFlows } from './flow-conversation'
import { personBackgroundTaskCount } from '../../repositories/person-presence-store'
import { getAgentStatus } from './agent-status'

export async function personSnapshot(userId: number, sessionId = '', options: { includeFlows?: boolean } = {}) {
  personUser(userId)
  const session = sessionId ? await readPersonSession(userId, sessionId) : { ...await effectivePersonSettings(userId), session: null }
  const busy = personChatBusy(userId, sessionId || undefined)
  const workspace = session.session?.workspace || (session as { settings?: { workspace?: string } }).settings?.workspace || ''
  return { ...session, tasks: sessionId ? listPersonTasks(userId, '', 0, { sessionId, limit: 100 }) : [],
    agent_statuses: Object.fromEntries(((session as { settings?: { agents?: Array<{ id: string; selection: Parameters<typeof getAgentStatus>[0] }> } }).settings?.agents || [])
      .map(agent => [agent.id, getAgentStatus(agent.selection)])),
    active_tasks: sessionId ? listPersonTasks(userId, '', 0, { sessionId, limit: 100, activeOnly: true }) : [],
    active_agent_task_count: sessionId ? personBackgroundTaskCount(userId, sessionId) : 0, memories: await personMemories(userId, sessionId, workspace),
    ...(options.includeFlows === false ? {} : sessionId ? personConversationFlows(userId,sessionId) : { flows:[],active_flow_count:0,active_flows:[] }),
    schedules: listPersonSchedules(userId), interactions: personInteractions(userId), busy,
    history_revision: session.session?.history_revision ?? 0, can_clear: !!session.session && !busy && !personHasPendingWork(userId, sessionId) }
}
export async function configurePerson(userId: number, input: Record<string, unknown>) {
  const sessionId = input.session_id === undefined ? undefined : personText(input.session_id, 'session_id', 100)
  const sessionChange = ['model', 'reasoning_effort', 'use_global_default', 'workspace', 'default_agent_id'].some(key => input[key] !== undefined)
  if (!sessionId && sessionChange)
    throw personError('session_id is required for Bot settings')
  const sharedChange = ['timezone', 'agents', 'compressionThreshold', 'maxSteps', 'maxConcurrentTasks', 'taskTimeoutMinutes', 'stallTimeoutMinutes', 'maxTaskCostUsd'].some(key => input[key] !== undefined)
  const checkBusy = sharedChange || sessionChange
  const busySession = sharedChange ? undefined : sessionId
  const old = personSettings(userId, sessionId)
  if (checkBusy && personChatBusy(userId, busySession)) throw personError('Wait for the current reply before changing settings', 409)
  if (input.contextTokens !== undefined) throw personError('Context capacity follows the selected model; set compressionThreshold instead')
  const settings = { ...old.settings }
  if (input.workspace !== undefined) {
    if (typeof input.workspace !== 'string' || input.workspace.length > 4000) throw personError('Invalid workspace')
    settings.workspace = normalizeDirectoryTarget(input.workspace.trim())
    if (settings.workspace && !isAbsolute(settings.workspace)) throw personError('Workspace must be an absolute path')
    settings.workspace = requireExistingWorkspaceDirectory(settings.workspace)
  }
  if (input.model && typeof input.model === 'object' && !Array.isArray(input.model)) {
    settings.model = await personModelSelection(userId, input.model as Record<string, unknown>)
    await validatePersonSelection(userId, settings.model)
  }
  if (input.use_global_default === true) settings.model = null
  if (input.reasoning_effort !== undefined) {
    if (typeof input.reasoning_effort !== 'string' || (input.reasoning_effort !== '' && !PERSON_REASONING_EFFORTS.includes(input.reasoning_effort as any))) throw personError('Invalid reasoning effort')
    settings.reasoningEffort = input.reasoning_effort
  }
  if (input.default_model !== undefined) {
    if (input.default_model === null) {
      settings.defaultModel = null
    } else if (typeof input.default_model === 'object' && !Array.isArray(input.default_model)) {
      settings.defaultModel = await personModelSelection(userId, input.default_model as Record<string, unknown>)
      await validatePersonSelection(userId, settings.defaultModel)
    } else {
      throw personError('Invalid default_model')
    }
  }
  if (input.default_reasoning_effort !== undefined) {
    if (typeof input.default_reasoning_effort !== 'string' || (input.default_reasoning_effort !== '' && !PERSON_REASONING_EFFORTS.includes(input.default_reasoning_effort as any))) throw personError('Invalid default reasoning effort')
    settings.defaultReasoningEffort = input.default_reasoning_effort
  }
  if (!sessionId) {
    settings.model = settings.defaultModel ?? null
    settings.reasoningEffort = settings.defaultReasoningEffort ?? ''
  }
  const effective = await effectivePersonSettings(userId, { ...old, settings })
  if (input.reasoning_effort && !effective.reasoning_efforts.includes(input.reasoning_effort as any)) throw personError('Model does not support this reasoning effort')
  settings.reasoningEffort = effective.settings.reasoningEffort
  if (input.default_reasoning_effort && !effective.default_reasoning_efforts.includes(input.default_reasoning_effort as any)) throw personError('Model does not support this reasoning effort')
  settings.defaultReasoningEffort = effective.settings.defaultReasoningEffort
  if (input.timezone !== undefined) { settings.timezone = personText(input.timezone, 'timezone', 100); new Intl.DateTimeFormat('en-US', { timeZone: settings.timezone }) }
  if (input.agents !== undefined) settings.agents = await validatePersonAgents(userId, input.agents)
  if (input.default_agent_id !== undefined) {
    if (input.default_agent_id === null || input.default_agent_id === '') {
      settings.defaultAgentId = null
    } else {
      const agentId = personText(input.default_agent_id, 'default_agent_id', 100)
      if (!settings.agents.some(agent => agent.id === agentId)) throw personError('Execution agent not found', 404)
      settings.defaultAgentId = agentId
    }
  } else if (settings.defaultAgentId && !settings.agents.some(agent => agent.id === settings.defaultAgentId)) {
    settings.defaultAgentId = null
  }
  if (input.default_bot_agent_id !== undefined) {
    if (input.default_bot_agent_id === null || input.default_bot_agent_id === '') {
      settings.defaultNewBotAgentId = null
    } else {
      const agentId = personText(input.default_bot_agent_id, 'default_bot_agent_id', 100)
      if (!settings.agents.some(agent => agent.id === agentId)) throw personError('Execution agent not found', 404)
      settings.defaultNewBotAgentId = agentId
    }
  } else if (settings.defaultNewBotAgentId && !settings.agents.some(agent => agent.id === settings.defaultNewBotAgentId)) {
    settings.defaultNewBotAgentId = null
  }
  if (!sessionId) settings.defaultAgentId = settings.defaultNewBotAgentId ?? null
  if (input.compressionThreshold !== undefined) {
    const value = input.compressionThreshold
    if (value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value < 0.05 || value > 0.95)) throw personError('Invalid compressionThreshold')
    settings.compressionThreshold = value as number | null
  }
  for (const [key, min, max] of [['maxSteps', 2, 30], ['maxConcurrentTasks', 1, 12]] as const) {
    if (input[key] !== undefined) {
      const value = input[key]
      if (!Number.isSafeInteger(value) || Number(value) < min || Number(value) > max) throw personError(`Invalid ${key}`)
      settings[key] = Number(value)
    }
  }
  if (input.taskTimeoutMinutes !== undefined) {
    const value = input.taskTimeoutMinutes
    // Node timers overflow above 2^31-1 ms; -1 deliberately omits the timer.
    if (!Number.isSafeInteger(value) || (value !== -1 && (Number(value) < 1 || Number(value) > 35_791))) throw personError('Invalid taskTimeoutMinutes: use -1 or 1–35791 minutes')
    settings.taskTimeoutMinutes = Number(value)
  }
  if (input.stallTimeoutMinutes !== undefined) {
    const value = input.stallTimeoutMinutes
    if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > 1440) throw personError('Invalid stallTimeoutMinutes: use 0 (off) or 1–1440 minutes')
    settings.stallTimeoutMinutes = Number(value)
  }
  if (input.maxTaskCostUsd !== undefined) {
    const value = input.maxTaskCostUsd
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1000) throw personError('Invalid maxTaskCostUsd: use 0 (off) or 0.01–1000 USD')
    settings.maxTaskCostUsd = Number(value)
  }
  if (checkBusy && personChatBusy(userId, busySession)) throw personError('Wait for the current reply before changing settings', 409)
  const workspace = input.workspace !== undefined ? requireExistingWorkspaceDirectory(settings.workspace) : undefined
  return effectivePersonSettings(userId, savePersonSettings(userId, settings, personRevision(input.expected_revision), workspace, sessionId))
}
// Service facade for the thin HTTP controller.
export { withPersonTaskReturns } from '../../repositories/person-return-store'
export { listPersonTasks, taskPersonExecutions, personEvents } from '../../repositories/person-store'

export { requirePersonSession } from '../../repositories/person-session-store'

export { getPersonFlow, listPersonFlows } from '../../repositories/person-stage-store'
