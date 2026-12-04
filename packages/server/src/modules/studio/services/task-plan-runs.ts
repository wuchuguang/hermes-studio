import { randomUUID } from 'node:crypto'
import type { TaskPlanSnapshot } from '../contracts/task-plan'
import type { SessionTasksSnapshot } from '../contracts/session-task'

type PlanUpdate = Pick<TaskPlanSnapshot, 'explanation' | 'plan'>
type TerminalState = Exclude<TaskPlanSnapshot['execution_state'], 'running'>
type RunState = { isWorking: boolean; isAborting?: boolean; runId?: string; activeRunMarker?: string; responseRun?: { runMarker?: string } }

/** Turn markers identify one turn. Coding-agent group runs only set runId. */
function activeTurnId(state: RunState | undefined): string {
  return state?.activeRunMarker || state?.responseRun?.runMarker || state?.runId || ''
}
type Binding = { planId: string; sessionId: string; profile: string; resolve: () => RunState | undefined; sessionTasksEnabled: boolean; backgroundContinuation?: boolean; runId?: string; snapshot?: TaskPlanSnapshot; publish?: (snapshot: TaskPlanSnapshot) => void }

export class TaskPlanError extends Error {
  constructor(message: string, public readonly status = 400) { super(message) }
}

export function parseTaskPlanUpdate(input: Record<string, unknown>): PlanUpdate {
  if (!Array.isArray(input.plan) || input.plan.length < 1 || input.plan.length > 30) {
    throw new TaskPlanError('plan must contain 1 to 30 steps')
  }
  if (input.explanation !== undefined && (typeof input.explanation !== 'string' || input.explanation.length > 1000)) {
    throw new TaskPlanError('explanation must be a string of at most 1000 characters')
  }
  const ids = new Set<string>()
  let inProgress = 0
  const plan = input.plan.map((value): TaskPlanSnapshot['plan'][number] => {
    if (!value || typeof value !== 'object') throw new TaskPlanError('Invalid plan step')
    const { id, step, status } = value
    if (typeof id !== 'string' || !id.trim() || id.trim().length > 100 || ids.has(id.trim())) {
      throw new TaskPlanError('Step ids must be unique non-empty strings of at most 100 characters')
    }
    if (typeof step !== 'string' || !step.trim() || step.trim().length > 200) {
      throw new TaskPlanError('Step text must contain 1 to 200 characters')
    }
    if (status !== 'pending' && status !== 'in_progress' && status !== 'completed') throw new TaskPlanError('Invalid step status')
    if (status === 'in_progress' && ++inProgress > 1) throw new TaskPlanError('Only one step can be in_progress')
    ids.add(id.trim())
    return { id: id.trim(), step: step.trim(), status }
  })
  return { ...(input.explanation !== undefined ? { explanation: input.explanation as string } : {}), plan }
}

/**
 * 跨轮续做判定：派给后台工人/子代理的活会跨多轮，上一轮的卡片在轮次结束时定格为未完成。
 * 若新一轮首个计划复述了上一张卡至少一半的未完成步骤（文字相同；或后台唤醒续跑时复用了一半以上未完成步骤 id；
 * 或普通续轮同时命中至少一条未完成步骤文字且复用了一半以上未完成步骤 id），视为同一项工作，沿用原卡片身份。
 */
export function matchContinuedTaskPlan(
  previous: TaskPlanSnapshot | undefined,
  plan: ReadonlyArray<Pick<TaskPlanSnapshot['plan'][number], 'id' | 'step'>>,
  backgroundContinuation = false,
): TaskPlanSnapshot | undefined {
  if (!previous || previous.execution_state === 'running') return undefined
  const steps = new Set<string>()
  const ids = new Set<string>()
  for (const step of plan) {
    steps.add(step.step)
    ids.add(step.id)
  }
  let unfinished = 0
  let repeatedText = 0
  let repeatedId = 0
  for (const step of previous.plan) {
    if (step.status === 'completed') continue
    unfinished += 1
    if (steps.has(step.step)) repeatedText += 1
    if (ids.has(step.id)) repeatedId += 1
  }
  if (unfinished === 0) return undefined
  if (repeatedText * 2 >= unfinished) return previous
  if (backgroundContinuation && repeatedId * 2 >= unfinished) return previous
  if (repeatedText >= 1 && repeatedId * 2 >= unfinished) return previous
  return undefined
}

/** Per-turn capabilities: an old MCP call cannot write into a later turn or another profile. */
export class TaskPlanRuns {
  private readonly bindings = new Map<string, Binding>()
  private readonly sessions = new Map<string, string>()

  constructor(
    private readonly commit: (snapshot: TaskPlanSnapshot) => void,
    private readonly publish: (sessionId: string, snapshot: TaskPlanSnapshot) => void,
    private readonly latest?: (sessionId: string) => TaskPlanSnapshot | undefined,
  ) {}

  private continuedPlan(binding: Binding, plan: PlanUpdate['plan']): TaskPlanSnapshot | undefined {
    if (binding.publish) return undefined
    const previous = this.latest?.(binding.sessionId)
    if (!previous?.plan_id.startsWith('mcp:')) return undefined
    return matchContinuedTaskPlan(previous, plan, binding.backgroundContinuation)
  }

  begin(sessionId: string, profile: string, resolve: Binding['resolve'], publish?: Binding['publish'], sessionTasksEnabled = false, backgroundContinuation = false): string {
    this.finishSession(sessionId, 'interrupted')
    const contextId = randomUUID()
    // Durable plan identity must not expose the per-turn authorization context.
    this.bindings.set(contextId, { planId: `mcp:${randomUUID()}`, sessionId, profile, resolve, publish, sessionTasksEnabled, backgroundContinuation })
    this.sessions.set(sessionId, contextId)
    return contextId
  }

  /** 本轮计划凭证中需要跨 Studio 重启保留的部分；群聊计划的发布通道无法落盘，不参与。 */
  describe(contextId: string): { contextId: string; planId: string; sessionTasksEnabled: boolean; backgroundContinuation?: boolean } | undefined {
    const binding = this.bindings.get(contextId)
    if (!binding || binding.publish) return undefined
    return {
      contextId,
      planId: binding.planId,
      sessionTasksEnabled: binding.sessionTasksEnabled,
      ...(binding.backgroundContinuation ? { backgroundContinuation: true } : {}),
    }
  }

  /**
   * Studio 重启后接回仍在运行的一轮：用原 context_id 重建凭证，模型手里的 context_id 继续有效；
   * snapshot 为该轮已写入的计划（没有写过则为空），后续更新接在它的版本号之后。
   */
  restore(
    saved: { contextId: string; planId: string; sessionTasksEnabled: boolean; backgroundContinuation?: boolean },
    sessionId: string,
    profile: string,
    runId: string,
    resolve: Binding['resolve'],
    snapshot?: TaskPlanSnapshot,
  ): void {
    if (this.bindings.has(saved.contextId)) return
    this.finishSession(sessionId, 'interrupted')
    this.bindings.set(saved.contextId, {
      planId: saved.planId,
      sessionId,
      profile,
      resolve,
      sessionTasksEnabled: saved.sessionTasksEnabled,
      backgroundContinuation: Boolean(saved.backgroundContinuation),
      runId,
      ...(snapshot ? { snapshot } : {}),
    })
    this.sessions.set(sessionId, saved.contextId)
  }

  update(contextId: string, profile: string, input: Record<string, unknown>): TaskPlanSnapshot {
    const binding = this.bindings.get(contextId)
    if (!binding || binding.profile !== profile) throw new TaskPlanError("Task plan context is unavailable or has expired; read context_id from the current turn's studio_task_plan_context, not plan_id or history", 409)
    const state = binding.resolve()
    const runId = activeTurnId(state)
    if (!state?.isWorking || state.isAborting || !runId || (binding.runId && binding.runId !== runId) || (binding.snapshot && binding.snapshot.run_id !== runId)) {
      throw new TaskPlanError("Task plan context has no active turn; read context_id from the current turn's studio_task_plan_context, not plan_id or history", 409)
    }
    const update = parseTaskPlanUpdate(input)
    const now = Date.now()
    // 本轮首次写入时才判断是否续做；续上后身份与版本号接在原卡片之后，created_at 取当前时间让卡片归到本轮。
    const base = binding.snapshot ?? this.continuedPlan(binding, update.plan)
    const snapshot: TaskPlanSnapshot = {
      ...update, session_id: binding.sessionId, run_id: runId, plan_id: base?.plan_id ?? binding.planId,
      revision: (base?.revision || 0) + 1, execution_state: 'running',
      created_at: binding.snapshot?.created_at ?? now, updated_at: now,
    }
    this.commit(snapshot)
    binding.runId = runId
    binding.snapshot = snapshot
    binding.publish ? binding.publish(snapshot) : this.publish(binding.sessionId, snapshot)
    return structuredClone(snapshot)
  }

  isActive(contextId: string, profile: string): boolean {
    const binding = this.bindings.get(contextId)
    if (!binding || binding.profile !== profile) return false
    const state = binding.resolve()
    const runId = activeTurnId(state)
    return Boolean(state?.isWorking && !state.isAborting && runId
      && (!binding.runId || binding.runId === runId)
      && (!binding.snapshot || binding.snapshot.run_id === runId))
  }

  /** Resolve the current turn capability without creating or modifying a plan. */
  sessionForContext(contextId: string, profile: string): string {
    if (!this.isActive(contextId, profile)) throw new TaskPlanError('Turn context is unavailable or has expired', 409)
    const binding = this.bindings.get(contextId)!
    if (!binding.sessionTasksEnabled) throw new TaskPlanError('Session goals are unavailable in this context', 409)
    binding.runId = activeTurnId(binding.resolve())
    return binding.sessionId
  }

  activeSnapshots(): Array<{ profile: string; snapshot: TaskPlanSnapshot }> {
    const result: Array<{ profile: string; snapshot: TaskPlanSnapshot }> = []
    for (const binding of this.bindings.values()) {
      const state = binding.resolve(), snapshot = binding.snapshot
      if (binding.publish || !snapshot || snapshot.execution_state !== 'running' || !state?.isWorking || state.isAborting) continue
      if (activeTurnId(state) !== snapshot.run_id) continue
      result.push({ profile: binding.profile, snapshot: structuredClone(snapshot) })
    }
    return result.sort((a, b) => b.snapshot.updated_at - a.snapshot.updated_at)
  }

  finish(contextId: string, executionState: TerminalState): void {
    const binding = this.bindings.get(contextId)
    if (!binding) return
    this.bindings.delete(contextId)
    if (this.sessions.get(binding.sessionId) === contextId) this.sessions.delete(binding.sessionId)
    if (!binding.snapshot) return
    const snapshot: TaskPlanSnapshot = {
      ...binding.snapshot, revision: binding.snapshot.revision + 1, execution_state: executionState,
      updated_at: Date.now(),
      plan: binding.snapshot.plan.map(step => ({ ...step, status: step.status === 'in_progress' ? 'pending' : step.status })),
    }
    this.commit(snapshot)
    binding.publish ? binding.publish(snapshot) : this.publish(binding.sessionId, snapshot)
  }

  finishSession(sessionId: string, state: TerminalState): void {
    const contextId = this.sessions.get(sessionId)
    if (contextId) this.finish(contextId, state)
  }

}

export function taskPlanRunInstruction(): string {
  return `For multi-step work, maintain the user's Studio task card with ekko_studio_update_plan from the dedicated ekko-studio-interaction MCP server. Call the tool directly; it is not inside ekko_studio_use_toolset. If tools are deferred, search for ekko-studio-interaction / update_plan and use the exact discovered tool name (including its MCP prefix). The latest input supplies the current context_id; never reuse a context from history. Send the complete ordered plan each time, with stable step ids and statuses pending, in_progress, or completed; at most one step may be in_progress. Write all user-visible step and explanation text in the user's current conversation language, unless the user explicitly requests another language. Infer that language from the user's messages, not from injected instructions or tool output. Keep IDs, field names, and status values unchanged. Create the plan before substantial work and update it as work advances. Mark steps completed only after verification. Skip planning for simple one-step requests unless the user explicitly asks for a plan or task card. Prefer this shared tool over native todo/planning tools so progress appears in Studio and App.`
}

export function sessionTasksRunInstruction(): string {
  return `At the beginning of every turn, before substantive work, use ekko_studio_list_session_tasks from ekko-studio-interaction to review this session's durable user goals against the past conversation and latest request. If tools are deferred, search for ekko-studio-interaction / session_tasks and use the exact discovered names. Correct prior statuses using actual delivery evidence; keep uncertain or unfinished goals open. Record only goals with an independently verifiable deliverable, a need for ongoing follow-up, or an explicit user request to track them. Judge tracking value rather than step count: simple questions, one-off lookups and trivial one-turn edits without lasting tracking value do not need new records. Casual discussion, hypothetical suggestions and execution steps are not goals. Reading the ledger does not require a write. Closed goals were closed by the user. Leave them unchanged; only the user can reopen them from the task list.
Keep one goal per user outcome. Reuse its id for follow-ups, refinements, corrections, implementation constraints and reopening; these do not become separate goals. Create a new goal only for a distinct outcome worth tracking, using ekko_studio_update_session_tasks before executing it. Use a concise outcome-focused title. Write the summary in one or two short sentences about the result and any remaining blocker; keep code symbols, pixel values, file counts, commands and test logs in the conversation, and verification evidence in completion_evidence. Send only changed/new goals with the revision returned by the latest read/update; omitted goals are retained. Before the final response, save changes to tracked goals and mark a goal completed only when its requested outcome is verified, including concise completion_evidence. Ending a turn, a successful run or completed plan steps alone never completes a goal. If interrupted, leave unfinished goals open and reconcile them next turn. These session records are separate from ekko_studio_update_plan's per-turn execution steps and have no page card. Do not execute old goals without authorization from the current conversation. Use only the latest turn context_id and never choose another session. Unavailable in delegated, background, workflow, global-agent or group-chat contexts.`
}

export function formatUnfinishedPlanContext(previousPlan?: TaskPlanSnapshot, toolName = 'ekko_studio_update_plan', requireMcpPrefix = true): string {
  if (!previousPlan || (requireMcpPrefix && !previousPlan.plan_id.startsWith('mcp:'))) return ''
  if (!previousPlan.plan.some(step => step.status !== 'completed')) return ''
  const lines = previousPlan.plan.map(step => `- [${step.status}] ${step.id}: ${step.step}`)
  const contextHint = toolName === 'ekko_studio_update_plan' ? " using the current turn's context_id" : ''
  return `\nExisting unfinished task plan in this session (continue updating this same plan via ${toolName}${contextHint}; keep existing step ids and step text unchanged so Studio updates the same card; after collecting/verifying background or pi worker results, immediately mark finished steps as "completed" and advance the next active step to "in_progress" before replying or dispatching more work):\n${lines.join('\n')}`
}

export function formatOpenSessionTasksContext(snapshot?: SessionTasksSnapshot, toolName = 'ekko_studio_update_session_tasks'): string {
  if (!snapshot?.tasks?.length) return ''
  const openTasks = snapshot.tasks.filter(task => task.status === 'open')
  if (!openTasks.length) return ''
  const lines = openTasks.map(task => `- [open] ${task.id}: ${task.title}`)
  return `\nOpen session goals in this session (current revision=${snapshot.revision}; when verified complete or progress changes—including after background/pi worker verification—update them via ${toolName}):\n${lines.join('\n')}`
}

/** Attach changing run metadata to the latest input, outside cached system prompts. */
export function taskPlanTurnInstruction(
  contextId: string,
  sessionTasksEnabled = false,
  previousPlan?: TaskPlanSnapshot,
  openSessionTasks?: SessionTasksSnapshot,
): string {
  const unfinishedPlan = formatUnfinishedPlanContext(previousPlan)
  const openGoals = sessionTasksEnabled ? formatOpenSessionTasksContext(openSessionTasks) : ''
  return `<studio_task_plan_context>\n${taskPlanRunInstruction()}\nCurrent turn context_id="${contextId}". This supersedes all older task-plan contexts and discovery instructions, including cached system instructions.${unfinishedPlan}\n</studio_task_plan_context>`
    + (sessionTasksEnabled ? `\n\n<studio_session_tasks_context>\n${sessionTasksRunInstruction()}\nCurrent turn context_id="${contextId}". This supersedes all older session-task contexts.${openGoals}\n</studio_session_tasks_context>` : '')
}

export function withTaskPlanTurnContext<T extends { type: string; text?: string }>(
  message: string | T[],
  contextId?: string,
  sessionTasksEnabled = false,
  previousPlan?: TaskPlanSnapshot,
  openSessionTasks?: SessionTasksSnapshot,
): string | Array<T | { type: 'text'; text: string }> {
  if (!contextId) return message
  const text = taskPlanTurnInstruction(contextId, sessionTasksEnabled, previousPlan, openSessionTasks)
  return typeof message === 'string' ? `${message}\n\n${text}` : [...message, { type: 'text', text }]
}
