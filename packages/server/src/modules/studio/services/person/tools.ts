import { open, realpath, stat } from 'node:fs/promises'
import { isUtf8 } from 'node:buffer'
import { resolve, relative, isAbsolute } from 'node:path'
import type { PersonRole } from '../../contracts/person'
import { personError, personRevision, personText } from '../../contracts/person'
import { randomUUID } from 'node:crypto'
import { normalizeDirectoryTarget, requireExistingWorkspaceDirectory } from '../workspace/directory'
import { defaultWorkspaceSearchRoots, findWorkspaceCandidates } from './workspace-search'
import { getAgentStatus } from './agent-status'
import { personExecutionAgents, validatePersonAgents } from './agents'
import { listPersonAvailableModels, personProfiles } from './catalog'
import type { PersonAgentPreset } from '../../contracts/person'
import { personTaskTools } from './task-tools'
import { personFlowTools } from './stage-tools'
import { applyPersonSchedule } from './schedules'
import type { PersonTool } from './model'
import { listAssignablePersonGoals, listPersonTasks, getPersonTask, taskPersonExecutions, personEvents, listPersonSchedules, getPersonExecution, personSettings, savePersonSettings, personInteractions } from '../../repositories/person-store'
import { openPersonContextStore } from '../../repositories/person-context-store'
import { personMemoryReadTools } from './memory'
import { personUpdated } from '../../repositories/person-updates'
import { listPersonSessions, requirePersonSession } from '../../repositories/person-session-store'
import { getFilePreviewDescriptor } from '../files/file-preview'
import { personTaskWaitState } from './task-wait'
import { getPersonRuntimeStatus, buildPersonProjectBrief, analyzeTaskChangeImpact } from './runtime-status'
import { readPersonProjectSpec, writePersonProjectSpec } from './project-spec'
import { readProjectQualityGate, writeProjectQualityGate, runProjectQualityGate } from './quality-gate'
import { getWorktreeStatus, mergeTaskWorktree, removeTaskWorktree } from './workspace-worktree'
import { personRequirements } from '../../contracts/person-flow'
import { replyPersonQuestion } from './runner'
import { applyPersonTask } from './tasks'
import { peekPersonWorkspace } from './workspace-peek'
import { memoryProject, notePreference, noteProjectCognition, readProjectMemoryContext, searchDeskMemory } from '../shared-memory/desk'
import type { DeskSearchTopic, ProjectCognitionTopic } from '../shared-memory/desk'

const string = { type: 'string' }
const integer = { type: 'integer', minimum: 0 }
export function personTool(name: string, description: string, properties: Record<string, unknown>, required: string[], execute: PersonTool['execute']): PersonTool {
  return { name, description, parameters: { type: 'object', properties, required, additionalProperties: false }, execute }
}
export async function readPersonArtifact(userId: number, executionId: string, path: string, offset = 0) {
  const execution = getPersonExecution(userId, executionId)
  getPersonTask(userId, execution.task_id)
  if (!path) return { content: execution.output.slice(offset, offset + 6000), next_offset: offset + 6000 < execution.output.length ? offset + 6000 : null }
  if (!execution.workspace) throw personError('Execution has no authorized workspace')
  const root = await realpath(execution.workspace)
  const target = await realpath(resolve(root, path))
  const local = relative(root, target)
  if (isAbsolute(local) || local === '..' || local.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)) throw personError('Artifact is outside the task workspace', 403)
  const info = await stat(target)
  if (!info.isFile()) throw personError('Artifact must be a file')
  const preview = getFilePreviewDescriptor(target)
  const reference = () => ({ path: local, absolute_path: target.replaceAll('\\', '/'),
    kind: preview?.kind || 'file', media_type: preview?.mime || 'application/octet-stream', size: info.size,
    version: `${info.size}:${info.mtimeMs}`, next_offset: null,
    instruction: 'File reference only; contents have not been inspected. Send images with ![description](<absolute_path>) and other files with [description](<absolute_path>). Do not read binary bytes as text.',
  })
  // A screenshot is an artifact to deliver, not a UTF-8 document. Known media
  // can be returned without reading it, even when larger than the text limit.
  if (preview && !['html', 'csv'].includes(preview.kind)) return reference()
  const file = await open(target, 'r')
  let bytes: Buffer
  try {
    const sample = Buffer.alloc(Math.min(info.size, 8192))
    const { bytesRead } = await file.read(sample, 0, sample.length, 0)
    if (sample.subarray(0, bytesRead).some(byte => byte < 32 && ![9, 10, 13].includes(byte))) return reference()
    if (info.size > 2_000_000) throw personError('Text artifact must be smaller than 2 MB')
    bytes = await file.readFile()
  } finally { await file.close() }
  // Check the complete buffer so a truncated multibyte character in the sample
  // does not misclassify a valid Unicode text file.
  if (!isUtf8(bytes) || bytes.some(byte => byte < 32 && ![9, 10, 13].includes(byte))) return reference()
  const content = bytes.toString('utf8')
  return { path: local, content: content.slice(offset, offset + 6000), next_offset: offset + 6000 < content.length ? offset + 6000 : null,
    version: `${info.size}:${info.mtimeMs}` }
}
export function personTools(userId: number, role: PersonRole, taskId?: string, sessionId?: string, boundAgentId?: string | null): PersonTool[] {
  const ensureTask = (id: unknown) => { const value = personText(id, 'task_id', 100); if (taskId && taskId !== value) throw personError('Task outside role scope', 403); return value }
  const taskTools = role === 'main' ? personTaskTools(userId, sessionId || '') : []
  const tools: PersonTool[] = [
    taskTools[0] || personTool('bot_tasks_query', 'Read task requirements and execution state. Set assignable=true to discover existing account-owned session goals that can be adopted. Results are paginated; details require a task ID.', { task_id: string, search: string, offset: integer, assignable: { type: 'boolean' } }, [], async args => {
      if (args.assignable && !taskId) return { tasks: listAssignablePersonGoals(userId,String(args.search || '').slice(0,200)).map((task: any) => ({...task,summary:task.summary.slice(0,300)})) }
      if (args.task_id || taskId) { const id = ensureTask(args.task_id || taskId); return { task: getPersonTask(userId, id), executions: taskPersonExecutions(userId, id).slice(0,5).map(({ output, ...run }) => ({ ...run, output_preview: output.slice(0,500) })) } }
      return { tasks: listPersonTasks(userId, String(args.search || '').slice(0,200), Math.min(10000, Number(args.offset) || 0)).map(task => ({ id: task.id, title: task.title, workspace: task.workspace, summary: task.summary.slice(0,250), status: task.status, revision: task.revision, execution_state: task.execution_state, execution_id: task.execution_id })) }
    }),
    personTool('bot_artifact_read', 'Read output (empty path) or workspace text. Binary/image files return metadata and absolute paths, never bytes.', { execution_id: string, path: string, offset: integer }, ['execution_id'], async args => {
      const execution = getPersonExecution(userId, personText(args.execution_id, 'execution_id', 100)); ensureTask(execution.task_id)
      return readPersonArtifact(userId, execution.id, String(args.path || ''), Math.max(0, Math.min(2_000_000, Number(args.offset) || 0)))
    }),
    personTool('bot_execution_events', 'Read persisted evidence from actual execution events, one page at a time.', { execution_id: string, after: integer }, ['execution_id'], async args => {
      const run = getPersonExecution(userId, personText(args.execution_id, 'execution_id', 100)); ensureTask(run.task_id)
      return personEvents(userId, run.id, Number(args.after) || 0).map((event: any) => ({ ...event, payload: event.payload.slice(0,1200) })).slice(0,8)
    }),
  ]
  if (role === 'main') tools.push(personTool('bot_tasks_wait', 'After dispatching all independent work, request a brief tool-free reply to the user, then yield to automatic task callbacks. Never poll task status or events just to wait. This does not complete tasks or stages. No pending callback means no wait.', {}, [], async (_args,origin) => {
    const pending = personTaskWaitState(userId,sessionId || '',origin?.returnExecutionId,origin?.stage)
    return {waiting:pending.length > 0,execution_ids:pending.map(target => target.executionId)}
  }))
  if (role !== 'main') tools.push(...personMemoryReadTools(userId))
  if (role === 'main') tools.push(personTool('bot_decision_request', 'Ask for missing user input only when it materially blocks or changes the outcome, including when you cannot complete the goal and cannot identify a capable worker. Explain the specific gap and wait for their reply through the chat before dispatching affected work. Use this tool instead of leaving a blocking question in ordinary reply text. Make routine implementation choices yourself. A timeout or empty response is not consent. This never grants authorization.', { question: string, choices: { type: 'array', items: string, maxItems: 5 } }, ['question'], async () => {
    // The single-chat Agent adapter binds this definition to requestUserClarification.
    throw personError('User decisions require the single-chat runtime')
  }))
  if (role !== 'main') return tools
  tools.push(
    ...personFlowTools(userId,sessionId || ''),
    personTool('bot_sessions_query', "Find account conversations by name/content; use returned session_id to target work. Follow next_offset.", { search: string, offset: integer }, [], async args => {
      const offset = Math.max(0, Number(args.offset) || 0)
      const sessions = listPersonSessions(userId, String(args.search || '').slice(0, 200), offset, 11)
      return { current_session_id: sessionId, sessions: sessions.slice(0, 10).map(session => ({ session_id: session.id, name: session.title, last_active: session.last_active })), next_offset: sessions.length > 10 ? offset + 10 : null }
    }),
    ...(!boundAgentId ? [
      personTool('bot_agents_list', 'List worker Agent IDs and purposes. Follow next_offset. Assess suitability from stated purposes or verified capabilities; if no capable worker is identifiable, use bot_decision_request before dispatching.', { offset: integer }, [], async args => {
        const agents = await personExecutionAgents(userId)
        const offset = Math.max(0, Math.min(agents.length, Math.floor(Number(args.offset) || 0)))
        return { agents: agents.slice(offset, offset + 5).map(agent => ({ ...agent, status: getAgentStatus(agent.selection) })), next_offset: offset + 5 < agents.length ? offset + 5 : null, revision: personSettings(userId).revision }
      }),
      personTool('bot_agent_propose', 'Add, change or remove ONE worker Agent preset for this Bot. Use only when the user asks for it, or when this Bot has no Agent yet and the user wants you to set one up; read bot_agents_list first for ids and revision. The user confirms through a question before anything is saved; an unanswered or non-approving reply changes nothing. profile must be an existing one, model must be in that profile catalog, runtime defaults to hermes.', {
        action: { type: 'string', enum: ['create', 'update', 'delete'] }, agent_id: string, name: string, description: string,
        runtime: string, profile: string, provider: string, model: string, reasoning_effort: string, expected_revision: integer,
      }, ['action', 'expected_revision'], async (args, origin) => {
        const current = personSettings(userId)
        if (Number(args.expected_revision) !== current.revision) throw personError('Agents changed; read bot_agents_list again before proposing', 409)
        const agents = JSON.parse(JSON.stringify(current.settings.agents)) as PersonAgentPreset[]
        const action = String(args.action)
        let change: string
        let agentId = ''
        if (action === 'delete') {
          agentId = personText(args.agent_id, 'agent_id', 100)
          const index = agents.findIndex(agent => agent.id === agentId)
          if (index < 0) throw personError('Agent not found', 404)
          const removed = agents[index]
          change = `删除智能体「${removed.name}」（${removed.selection.profile} · ${removed.selection.model || '默认模型'}）`
          agents.splice(index, 1)
        } else {
          const existing = action === 'update' ? agents.find(agent => agent.id === personText(args.agent_id, 'agent_id', 100)) : undefined
          if (action === 'update' && !existing) throw personError('Agent not found', 404)
          const profile = personText(args.profile ?? existing?.selection.profile, 'profile', 100)
          if (!personProfiles(userId).includes(profile)) throw personError('Execution resource is unavailable', 403)
          const model = String(args.model ?? existing?.selection.model ?? '').trim()
          if (!model) throw personError('model is required for this Agent')
          const preset: PersonAgentPreset = {
            id: existing?.id || `agent-${randomUUID().slice(0, 8)}`,
            name: personText(args.name ?? existing?.name, 'agent name', 100),
            description: personText(args.description ?? existing?.description, 'agent purpose', 1000),
            selection: { runtime: String(args.runtime ?? existing?.selection.runtime ?? 'hermes'), mode: 'scoped', profile,
              provider: String(args.provider ?? existing?.selection.provider ?? ''), model,
              reasoningEffort: String(args.reasoning_effort ?? existing?.selection.reasoningEffort ?? '') } as PersonAgentPreset['selection'],
          }
          agentId = preset.id
          change = `${existing ? '更新' : '新增'}智能体「${preset.name}」：${profile} · ${model}${preset.description ? `（${preset.description}）` : ''}`
          if (existing) agents.splice(agents.indexOf(existing), 1, preset)
          else agents.push(preset)
        }
        const validated = await validatePersonAgents(userId, agents)
        const answer = origin?.ask ? String(await origin.ask({ question: `${change}。是否为这个 Bot 应用此变更？`, choices: ['确认', '取消'] })).trim() : ''
        if (!answer || !/^(确认|应用|创建|保存|好的|yes|ok)/i.test(answer)) return { applied: false, agent_id: agentId, reason: 'Not applied: the user did not confirm.' }
        savePersonSettings(userId, { ...current.settings, agents: validated }, current.revision)
        return { applied: true, agent_id: agentId, revision: personSettings(userId).revision,
          agents: validated.map(agent => ({ id: agent.id, name: agent.name, profile: agent.selection.profile, model: agent.selection.model })) }
      }),
    ] : []),
    ...(role === 'main' ? [
      personTool('bot_models_list', 'List available execution profiles, installed worker runtimes, and selectable models (with provider, alias, and reasoning support) that can be assigned to worker Agents via bot_agent_propose or matched against existing Agents. Never exposes credentials. Use search and offset to paginate.', {
        profile: { type: 'string', description: 'Optional profile name; omit to inspect the current active profile' },
        runtime: { type: 'string', description: 'Optional runtime (e.g. hermes, ekko, codex, claude); defaults to hermes' },
        search: { type: 'string', description: 'Optional keyword filter matching provider, model id, or alias' },
        offset: integer,
        limit: { type: 'integer', minimum: 1, maximum: 40 },
      }, [], async args => listPersonAvailableModels(userId, {
        profile: typeof args.profile === 'string' ? args.profile : undefined,
        runtime: typeof args.runtime === 'string' ? args.runtime : undefined,
        search: typeof args.search === 'string' ? args.search : undefined,
        offset: typeof args.offset === 'number' ? args.offset : undefined,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
      })),
    ] : []),
    personTool('bot_runtime_status', 'Inspect this assistant\'s effective runtime settings (concurrency, timeout, maxSteps, workspace, timezone), live process capacity, active executions with stall diagnostics, failed callbacks, and execution Agent health.', {}, [], async () => (
      getPersonRuntimeStatus(userId, sessionId || '', boundAgentId)
    )),
    personTool('bot_settings_propose', 'Propose updating this assistant\'s runtime parameters (maxConcurrentTasks 1-12, taskTimeoutMinutes -1 or 1-35791, stallTimeoutMinutes 0 or 1-1440, maxTaskCostUsd 0 or 0.01-1000, maxSteps 2-30, compressionThreshold 0.05-0.95 or null, timezone). Always asks user confirmation before saving.', {
      expected_revision: integer,
      maxConcurrentTasks: { type: 'integer', minimum: 1, maximum: 12 },
      taskTimeoutMinutes: { type: 'integer', minimum: -1, maximum: 35791 },
      stallTimeoutMinutes: { type: 'integer', minimum: 0, maximum: 1440 },
      maxTaskCostUsd: { type: 'number', minimum: 0, maximum: 1000 },
      maxSteps: { type: 'integer', minimum: 2, maximum: 30 },
      compressionThreshold: { type: ['number', 'null'], minimum: 0.05, maximum: 0.95 },
      timezone: string,
    }, ['expected_revision'], async (args, origin) => {
      if (origin?.returnExecutionId) throw personError('Background callbacks cannot modify assistant settings', 403)
      const current = personSettings(userId, sessionId)
      if (Number(args.expected_revision) !== current.revision) throw personError('Settings changed; call bot_runtime_status again', 409)
      const next = { ...current.settings }
      const changes: string[] = []
      if (args.maxConcurrentTasks !== undefined) {
        const val = Number(args.maxConcurrentTasks)
        if (!Number.isSafeInteger(val) || val < 1 || val > 12) throw personError('Invalid maxConcurrentTasks')
        next.maxConcurrentTasks = val; changes.push(`最大并发任务数=${val}`)
      }
      if (args.taskTimeoutMinutes !== undefined) {
        const val = Number(args.taskTimeoutMinutes)
        if (!Number.isSafeInteger(val) || (val !== -1 && (val < 1 || val > 35791))) throw personError('Invalid taskTimeoutMinutes')
        next.taskTimeoutMinutes = val; changes.push(`任务超时=${val === -1 ? '不限' : `${val}分钟`}`)
      }
      if (args.stallTimeoutMinutes !== undefined) {
        const val = Number(args.stallTimeoutMinutes)
        if (!Number.isSafeInteger(val) || val < 0 || val > 1440) throw personError('Invalid stallTimeoutMinutes')
        next.stallTimeoutMinutes = val; changes.push(`停滞护栏=${val === 0 ? '关闭' : `${val}分钟`}`)
      }
      if (args.maxTaskCostUsd !== undefined) {
        const val = Number(args.maxTaskCostUsd)
        if (!Number.isFinite(val) || val < 0 || val > 1000) throw personError('Invalid maxTaskCostUsd')
        next.maxTaskCostUsd = val; changes.push(`单任务费用上限=${val === 0 ? '不限' : `$${val}`}`)
      }
      if (args.maxSteps !== undefined) {
        const val = Number(args.maxSteps)
        if (!Number.isSafeInteger(val) || val < 2 || val > 30) throw personError('Invalid maxSteps')
        next.maxSteps = val; changes.push(`最大步数=${val}`)
      }
      if (args.compressionThreshold !== undefined) {
        const val = args.compressionThreshold
        if (val !== null && (typeof val !== 'number' || !Number.isFinite(val) || val < 0.05 || val > 0.95)) throw personError('Invalid compressionThreshold')
        next.compressionThreshold = val as number | null; changes.push(`压缩阈值=${val === null ? '默认' : val}`)
      }
      if (args.timezone !== undefined) {
        const tz = personText(args.timezone, 'timezone', 100)
        new Intl.DateTimeFormat('en-US', { timeZone: tz })
        next.timezone = tz; changes.push(`时区=${tz}`)
      }
      if (!changes.length) throw personError('Provide at least one setting to update')
      const answer = origin?.ask ? String(await origin.ask({ question: `即将更新助理运行配置：${changes.join('，')}。确认应用吗？`, choices: ['确认', '取消'] })).trim() : ''
      if (!answer || !/^(确认|应用|保存|好的|yes|ok)/i.test(answer)) return { applied: false, reason: 'Not applied: the user did not confirm.' }
      const saved = savePersonSettings(userId, next, current.revision, undefined, sessionId)
      return { applied: true, revision: saved.revision, settings: { maxConcurrentTasks: saved.settings.maxConcurrentTasks, taskTimeoutMinutes: saved.settings.taskTimeoutMinutes, stallTimeoutMinutes: saved.settings.stallTimeoutMinutes ?? 0, maxTaskCostUsd: saved.settings.maxTaskCostUsd ?? 0, maxSteps: saved.settings.maxSteps, compressionThreshold: saved.settings.compressionThreshold, timezone: saved.settings.timezone } }
    }),
    personTool('bot_interactions_query', 'List pending worker questions or approval requests (waiting_user / waiting_approval) for this conversation\'s tasks.', {}, [], async () => {
      const pending = personInteractions(userId).filter(item => item.state === 'pending')
      const results = []
      for (const item of pending) {
        try {
          const task = getPersonTask(userId, item.task_id)
          if (sessionId && task.session_id !== sessionId) continue
          results.push({ interaction_id: item.id, revision: item.revision, task_id: item.task_id, task_title: task.title, kind: item.kind, question: item.question, choices: JSON.parse(item.choices_json || '[]'), created_at: item.created_at })
        } catch { /* ignore stale task */ }
      }
      return { interactions: results }
    }),
    personTool('bot_interaction_reply', 'Deliver the user\'s explicit answer from this turn to one or more pending worker questions/approvals (supports batch answers). Never call from a background callback or without explicit user instruction.', {
      interaction_id: string, revision: integer, answer: string,
      answers: {
        type: 'array', maxItems: 20,
        items: { type: 'object', properties: { interaction_id: string, revision: integer, answer: string }, required: ['interaction_id', 'revision', 'answer'], additionalProperties: false },
      },
    }, [], async (args, origin) => {
      if (origin?.returnExecutionId) throw personError('Background callbacks cannot answer user interactions', 403)
      if (Array.isArray(args.answers) && args.answers.length) {
        const results = []
        for (const item of args.answers as Array<Record<string, unknown>>) {
          try {
            await replyPersonQuestion(userId, personText(item.interaction_id, 'interaction_id', 100), personRevision(item.revision), personText(item.answer, 'answer', 4000))
            results.push({ interaction_id: item.interaction_id, delivered: true })
          } catch (error) {
            results.push({ interaction_id: item.interaction_id, delivered: false, error: error instanceof Error ? error.message : String(error) })
          }
        }
        return { batch: true, results }
      }
      return replyPersonQuestion(userId, personText(args.interaction_id, 'interaction_id', 100), personRevision(args.revision), personText(args.answer, 'answer', 4000))
    }),
    personTool('bot_task_impact', 'Analyze requirement-change impact: lists all downstream tasks transitively depending on task_id and/or tasks sharing a milestone, so you can redirect or pause affected work consistently.', {
      task_id: string, milestone: string,
    }, [], async args => (
      analyzeTaskChangeImpact(userId, sessionId || '', {
        taskId: typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : undefined,
        milestone: typeof args.milestone === 'string' && args.milestone.trim() ? args.milestone.trim() : undefined,
      })
    )),
    personTool('bot_worktree_manage', 'Inspect, merge, or clean up an isolated git worktree created for a parallel task (isolate_worktree=true). merge and cleanup require user confirmation.', {
      task_id: string, action: { type: 'string', enum: ['status', 'merge', 'cleanup'] },
    }, ['task_id', 'action'], async (args, origin) => {
      const task = getPersonTask(userId, personText(args.task_id, 'task_id', 100))
      const worktree = personRequirements(task).worktree
      if (!worktree) throw personError('This task does not use an isolated git worktree', 400)
      if (args.action === 'status') return getWorktreeStatus(worktree)
      if (origin?.returnExecutionId) throw personError('Background callbacks cannot merge or remove git worktrees', 403)
      const label = args.action === 'merge' ? `合并分支 ${worktree.branch} 到主仓库` : `删除工作树目录与分支 ${worktree.branch}`
      const answer = origin?.ask ? String(await origin.ask({ question: `任务「${task.title}」即将${label}。确认执行吗？`, choices: ['确认', '取消'] })).trim() : ''
      if (!answer || !/^(确认|合并|删除|好的|yes|ok)/i.test(answer)) return { applied: false, reason: 'Not applied: the user did not confirm.' }
      return args.action === 'merge' ? mergeTaskWorktree(worktree) : removeTaskWorktree(worktree)
    }),
    personTool('bot_quality_gate', 'Read, configure, or run L1 mechanical quality gate checks (.studio/project-gate.json) for this workspace. When configured, workers failing L1 checks are automatically returned for repair before notifying the user.', {
      action: { type: 'string', enum: ['read', 'configure', 'run'] },
      enabled: { type: 'boolean' },
      max_auto_retries: { type: 'integer', minimum: 0, maximum: 5 },
      commands: {
        type: 'array', maxItems: 10,
        items: {
          type: 'object',
          properties: { name: string, bin: string, args: { type: 'array', items: string }, timeout_seconds: { type: 'integer', minimum: 5, maximum: 600 } },
          required: ['name', 'bin', 'args'],
          additionalProperties: false,
        },
      },
    }, ['action'], async (args, origin) => {
      const workspace = personSettings(userId, sessionId).settings.workspace
      if (!workspace) throw personError('Bind a project workspace first')
      if (args.action === 'read') return readProjectQualityGate(workspace)
      if (args.action === 'run') return runProjectQualityGate(workspace)
      if (origin?.returnExecutionId) throw personError('Background callbacks cannot modify quality gate config', 403)
      return writeProjectQualityGate(workspace, { enabled: args.enabled !== false, commands: args.commands || [], max_auto_retries: args.max_auto_retries ?? 2 })
    }),
    personTool('bot_tasks_stop_all', 'Emergency stop all active/queued tasks in this conversation after asking user confirmation.', {}, [], async (_args, origin) => {
      if (origin?.returnExecutionId) throw personError('Background callbacks cannot bulk-stop tasks', 403)
      const active = listPersonTasks(userId, '', 0, { sessionId: sessionId || undefined, activeOnly: true, limit: 50 })
      if (!active.length) return { stopped: 0, message: 'No active tasks in this conversation.' }
      const preview = active.slice(0, 5).map(t => `「${t.title.slice(0, 40)}」`).join('、')
      const answer = origin?.ask ? String(await origin.ask({ question: `即将停止当前会话中全部 ${active.length} 个活跃任务（${preview}${active.length > 5 ? ' 等' : ''}）。确认停止吗？`, choices: ['确认停止', '取消'] })).trim() : ''
      if (!answer || !/^(确认|停止|好的|yes|ok)/i.test(answer)) return { stopped: 0, applied: false, reason: 'Not stopped: the user did not confirm.' }
      const stopped: string[] = []
      const errors: Array<{ task_id: string; error: string }> = []
      for (const task of active) {
        try {
          await applyPersonTask(userId, { action: 'stop', task_id: task.id, execution_id: task.execution_id, expected_revision: task.revision, expected_execution_id: task.execution_id || null, idempotency_key: `stop-all:${randomUUID()}` }, undefined, origin)
          stopped.push(task.id)
        } catch (error) {
          errors.push({ task_id: task.id, error: error instanceof Error ? error.message : String(error) })
        }
      }
      return { applied: true, stopped: stopped.length, stopped_task_ids: stopped, ...(errors.length ? { errors } : {}) }
    }),
    personTool('bot_project_brief', 'Generate a structured project standup rollup for this conversation: groups tasks by milestone and priority (needs_user_decision > failed_or_stalled > waiting_dependency > awaiting_acceptance > running > completed_recent).', {}, [], async () => (
      buildPersonProjectBrief(userId, sessionId || '')
    )),
    personTool('bot_project_spec', 'Read or update the project-wide decision log (.studio/project-spec.md in this Bot\'s workspace). Every dispatched worker automatically inherits this spec so architectural decisions and constraints persist across long projects.', {
      action: { type: 'string', enum: ['read', 'update'] },
      content: { type: 'string', description: 'Full markdown content when action=update (max 32000 bytes).' },
    }, ['action'], async (args, origin) => {
      const workspace = personSettings(userId, sessionId).settings.workspace
      if (!workspace) throw personError('Bind a project workspace first before using project spec')
      if (args.action === 'read') return readPersonProjectSpec(workspace)
      if (origin?.returnExecutionId) throw personError('Background callbacks cannot overwrite project spec without user request', 403)
      return writePersonProjectSpec(workspace, String(args.content ?? ''))
    }),
    ...(role === 'main' ? [
      personTool('bot_workspace_find', 'Locate a project directory on this machine by name. Use when the user names a project and this Bot\'s workspace is not that project. Searches common code roots (or the given absolute roots) up to depth 3 and returns candidates (path, exact match, project markers) plus the settings revision for bot_workspace_set.', {
        name: { type: 'string', description: 'Project or directory name as the user wrote it' },
        roots: { type: 'array', items: { type: 'string' }, description: 'Optional absolute directories to search instead of the default ones' },
      }, ['name'], async args => {
        // 工作区按助理会话存 (任务从这里读), 不是账号级; agents 才是账号共享
        const current = personSettings(userId, sessionId)
        const roots = Array.isArray(args.roots) && args.roots.length
          ? args.roots.map(root => requireExistingWorkspaceDirectory(String(root)))
          : await defaultWorkspaceSearchRoots()
        return { current: current.settings.workspace, revision: current.revision, roots, candidates: await findWorkspaceCandidates(personText(args.name, 'name', 100), roots) }
      }),
      personTool('bot_workspace_set', 'Bind this Bot\'s workspace to an existing absolute project directory. Worker Agents read and write files only inside it, so bind it before creating tasks for a project the user named. Reversible; tell the user which directory you bound.', {
        path: { type: 'string', description: 'Absolute directory path, ideally an exact candidate from bot_workspace_find' },
        expected_revision: { type: 'integer', description: 'Revision returned by bot_workspace_find; omit to use the current one' },
      }, ['path'], async args => {
        const current = personSettings(userId, sessionId)
        if (args.expected_revision != null && Number(args.expected_revision) !== current.revision) throw personError('Settings changed; call bot_workspace_find again', 409)
        let target = normalizeDirectoryTarget(personText(args.path, 'path', 4000).trim())
        if (!target || !isAbsolute(target)) throw personError('Workspace must be an absolute path')
        target = requireExistingWorkspaceDirectory(target)
        // 与设置页同一路径: 写会话行 + sessions.workspace; 没传 sessionId 时工作区不会生效
        const saved = savePersonSettings(userId, { ...current.settings, workspace: target }, current.revision, target, sessionId)
        return { applied: true, workspace: saved.settings.workspace, revision: saved.revision }
      }),
      personTool('bot_workspace_peek', 'Lightweight read-only inspection of the bound workspace. Omit path for top-level entries, project markers, git status, and README/manifest previews; pass a relative path to read one small text file (sensitive files and binaries are blocked). Use this before dispatching unfamiliar projects or to answer simple project questions directly.', {
        path: { type: 'string', description: 'Optional relative file path inside the bound workspace' },
        offset: integer,
      }, [], async args => {
        const workspace = personSettings(userId, sessionId).settings.workspace
        if (!workspace) throw personError('Bind a project workspace first before peeking')
        return peekPersonWorkspace(workspace, typeof args.path === 'string' ? args.path : undefined, Number(args.offset) || 0)
      }),
      personTool('bot_shared_memory_search', 'Search MCP shared memory for this assistant\'s own memories (owner:bot:<session>, preferences, past assignments/outcomes) or the current project\'s shared cognition (decision, convention, pitfall, fact, handoff).', {
        query: { type: 'string', description: 'Optional keyword query (Chinese or English)' },
        scope: { type: 'string', enum: ['project', 'global'], description: 'Defaults to project; use global for cross-project assistant preferences/lessons' },
        topic: { type: 'string', enum: ['preference', 'assignment', 'outcome', 'trace', 'decision', 'convention', 'pitfall', 'fact', 'handoff'] },
        mine_only: { type: 'boolean', description: 'When true, return only memories tagged with this assistant\'s owner:bot:<session> marker' },
        include_project_context: { type: 'boolean', description: 'When true, also include the full MCP project context summary' },
        limit: { type: 'integer', minimum: 1, maximum: 20 },
      }, [], async args => {
        const workspace = personSettings(userId, sessionId).settings.workspace
        const project = memoryProject(workspace || '')
        const owner = { kind: 'bot' as const, id: sessionId || `user-${userId}` }
        const scope = args.scope === 'global' ? 'global' : 'project'
        const topic = typeof args.topic === 'string' ? args.topic as DeskSearchTopic : undefined
        const hits = await searchDeskMemory({
          owner,
          project,
          query: typeof args.query === 'string' ? args.query : undefined,
          scope,
          topic,
          mineOnly: args.mine_only === true,
          limit: typeof args.limit === 'number' ? args.limit : 8,
        })
        const projectContext = args.include_project_context === true ? await readProjectMemoryContext(project) : undefined
        return { project, scope, hits, ...(projectContext !== undefined ? { project_context: projectContext } : {}) }
      }),
      personTool('bot_shared_memory_write', 'Proactively write to MCP shared memory with host-managed owner:bot:<session> and role:owner markers. Use topic=preference (scope=global or project) to record user corrections, durable preferences, and assistant self-reflection; use topic=decision/convention/pitfall/fact/handoff (scope=project) to update verified project cognition.', {
        topic: { type: 'string', enum: ['preference', 'decision', 'convention', 'pitfall', 'fact', 'handoff'] },
        scope: { type: 'string', enum: ['project', 'global'], description: 'global is allowed for topic=preference (cross-project habits/lessons); project cognition always uses scope=project' },
        content: { type: 'string', description: 'Concise, durable, verified fact, preference, or lesson to remember' },
        importance: { type: 'integer', minimum: 1, maximum: 100 },
        pinned: { type: 'boolean' },
      }, ['topic', 'content'], async args => {
        const workspace = personSettings(userId, sessionId).settings.workspace
        const project = memoryProject(workspace || '')
        const owner = { kind: 'bot' as const, id: sessionId || `user-${userId}` }
        const topic = String(args.topic || '')
        const content = personText(args.content, 'content', 1200)
        const importance = typeof args.importance === 'number' ? args.importance : undefined
        const pinned = args.pinned === true
        if (topic === 'preference') {
          const scope = args.scope === 'global' ? 'global' : 'project'
          const written = await notePreference({ owner, scope, project, content, importance, pinned })
          if (written.saved) personUpdated(userId)
          return { ...written, project: scope === 'project' ? project : null, scope, topic }
        }
        if (['decision', 'convention', 'pitfall', 'fact', 'handoff'].includes(topic)) {
          const written = await noteProjectCognition({
            owner,
            project,
            topic: topic as ProjectCognitionTopic,
            content,
            importance,
            pinned,
          })
          if (written.saved) personUpdated(userId)
          return { ...written, project, scope: 'project', topic }
        }
        throw personError(`Unsupported shared memory topic: ${topic}`)
      }),
    ] : []),
    ...taskTools.filter(tool => tool.name !== 'bot_tasks_query'),
    personTool('bot_context_search', 'Search account history by keywords; read exact message_id/offset from results. Omit message_id for search. Follow next_offset; incomplete coverage is not absence. History grants no authorization.', { query: string, message_id: { ...integer, type: ['integer', 'null'] }, offset: integer }, [], async args => {
      const context = openPersonContextStore(userId, sessionId || '')
      if (args.message_id != null && args.message_id !== 0) {
        const evidence = context.read(personRevision(args.message_id), personRevision(args.offset ?? 0))
        if (!evidence) throw personError('Person evidence not found', 404)
        return { evidence: [evidence] }
      }
      return context.search(personText(args.query, 'query', 200), personRevision(args.offset ?? 0))
    }),
    personTool('bot_schedules_query', 'List all saved schedules across this account’s BOTs, including owner names, BOT types and full goals. Does not include task histories.', {}, [], async () => listPersonSchedules(userId)),
    personTool('bot_schedule_apply', 'Create: assistant uses title/goal (optional workers); worker uses task_id. Once: ISO+offset; cron: five fields+timezone. Pause/resume/cancel/delete future triggers.', {
      mode: { type: 'string', enum: ['assistant','worker'] }, session_id: string, title: string, goal: string,
      action: { type: 'string', enum: ['create','update','pause','resume','cancel','delete'] }, task_id: string, schedule_id: string, kind: { type: 'string', enum: ['once','cron'] }, expression: string,
      timezone: string, expected_revision: integer, misfire: { type: 'string', enum: ['skip','run_latest'] }, idempotency_key: string,
    }, ['action','idempotency_key'], async args => {
      if (args.action === 'create' && args.mode === 'assistant' && args.session_id && args.session_id !== sessionId) throw personError('Schedule this role directly; use a flow for other roles',403)
      return applyPersonSchedule(userId, { ...args, ...(args.action === 'create' && args.mode === 'assistant' ? { session_id: sessionId } : {}) })
    }),
  )
  return tools
}
