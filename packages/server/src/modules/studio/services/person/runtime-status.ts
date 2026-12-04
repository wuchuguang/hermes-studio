import { personDb, personSettings, listPersonTasks, personInteractions, listPersonSchedules } from '../../repositories/person-store'
import { getAgentStatus } from './agent-status'
import { personRequirements } from '../../contracts/person-flow'
import type { PersonTask } from '../../contracts/person'

const ACTIVE_STATES = ['starting', 'running', 'waiting_person', 'waiting_user', 'waiting_approval', 'stopping'] as const
const STALL_THRESHOLD_SECONDS = 300

export interface ExecutionDiagnostics {
  execution_id: string
  state: string
  elapsed_seconds: number
  last_event_kind: string | null
  last_event_at: number | null
  stall_seconds: number
  stalled: boolean
}

export function getExecutionDiagnostics(userId: number, executionId: string, now = Date.now()): ExecutionDiagnostics | null {
  const db = personDb()
  const run = db.prepare('SELECT id, state, created_at, updated_at FROM person_executions WHERE owner_user_id=? AND id=?')
    .get(userId, executionId) as { id: string; state: string; created_at: number; updated_at: number } | undefined
  if (!run) return null
  const lastEvent = db.prepare('SELECT kind, created_at FROM person_events WHERE owner_user_id=? AND execution_id=? ORDER BY id DESC LIMIT 1')
    .get(userId, executionId) as { kind: string; created_at: number } | undefined
  const active = ACTIVE_STATES.includes(run.state as typeof ACTIVE_STATES[number])
  const lastActivityAt = lastEvent?.created_at || run.updated_at || run.created_at
  const elapsedSeconds = Math.max(0, Math.floor((now - run.created_at) / 1000))
  const stallSeconds = active ? Math.max(0, Math.floor((now - lastActivityAt) / 1000)) : 0
  return {
    execution_id: run.id,
    state: run.state,
    elapsed_seconds: elapsedSeconds,
    last_event_kind: lastEvent?.kind || null,
    last_event_at: lastEvent?.created_at || null,
    stall_seconds: stallSeconds,
    stalled: active && run.state === 'running' && stallSeconds >= STALL_THRESHOLD_SECONDS,
  }
}

export function unresolvedTaskDependencies(userId: number, task: Pick<PersonTask, 'requirements_json'>): Array<{ task_id: string; status: string; execution_state: string }> {
  const deps = personRequirements(task).depends_on
  if (!Array.isArray(deps) || !deps.length) return []
  const db = personDb()
  const unresolved: Array<{ task_id: string; status: string; execution_state: string }> = []
  for (const depId of deps) {
    const row = db.prepare(`SELECT t.status, COALESCE((SELECT e.state FROM person_executions e WHERE e.owner_user_id=t.owner_user_id AND e.task_id=t.id ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1),'idle') AS execution_state
      FROM session_tasks t WHERE t.id=? AND t.owner_user_id=? AND t.bot_id=?`).get(depId, userId, `person:${userId}`) as { status: string; execution_state: string } | undefined
    if (!row) {
      unresolved.push({ task_id: depId, status: 'missing', execution_state: 'missing' })
    } else if (row.status !== 'completed') {
      unresolved.push({ task_id: depId, status: row.status, execution_state: row.execution_state })
    }
  }
  return unresolved
}

export function getPersonRuntimeStatus(userId: number, sessionId: string, boundAgentId?: string | null) {
  const now = Date.now()
  const db = personDb()
  const { settings, revision } = personSettings(userId, sessionId)
  const activeRuns = db.prepare(`SELECT e.id, e.task_id, e.state, e.selection_json, e.created_at, e.updated_at, e.lease_until, t.title, t.session_id
    FROM person_executions e JOIN session_tasks t ON t.id=e.task_id
    WHERE e.owner_user_id=? AND e.state IN ('starting','running','waiting_person','waiting_user','waiting_approval','stopping')
    ORDER BY e.created_at ASC`).all(userId) as Array<{
      id: string; task_id: string; state: string; selection_json: string; created_at: number; updated_at: number; lease_until: number; title: string; session_id: string
    }>
  const queuedCount = Number((db.prepare("SELECT COUNT(*) AS n FROM person_executions WHERE owner_user_id=? AND state='queued'").get(userId) as { n: number }).n)
  const pendingInteractions = personInteractions(userId).filter(item => item.state === 'pending')
  const failedDeliveries = db.prepare(`SELECT d.execution_id, d.error, d.retry_count, d.updated_at, e.task_id, t.title
    FROM person_deliveries d JOIN person_executions e ON e.id=d.execution_id JOIN session_tasks t ON t.id=e.task_id
    WHERE d.owner_user_id=? AND d.state='failed' AND t.session_id=? ORDER BY d.updated_at DESC LIMIT 10`).all(userId, sessionId) as Array<{
      execution_id: string; error: string; retry_count: number; updated_at: number; task_id: string; title: string
    }>
  const visibleAgents = boundAgentId
    ? settings.agents.filter(agent => agent.id === boundAgentId)
    : settings.agents
  return {
    settings_revision: revision,
    settings: {
      workspace: settings.workspace,
      timezone: settings.timezone,
      maxConcurrentTasks: settings.maxConcurrentTasks,
      taskTimeoutMinutes: settings.taskTimeoutMinutes,
      stallTimeoutMinutes: settings.stallTimeoutMinutes ?? 0,
      maxTaskCostUsd: settings.maxTaskCostUsd ?? 0,
      maxSteps: settings.maxSteps,
      compressionThreshold: settings.compressionThreshold,
      bound_agent_id: settings.defaultAgentId,
      model: settings.model ? { profile: settings.model.profile, provider: settings.model.provider, model: settings.model.model } : null,
    },
    capacity: {
      global_active: activeRuns.length,
      max_concurrent_tasks: settings.maxConcurrentTasks,
      queued: queuedCount,
      pending_user_interactions: pendingInteractions.length,
      failed_deliveries: failedDeliveries.length,
    },
    active_executions: activeRuns.map(run => {
      const diag = getExecutionDiagnostics(userId, run.id, now)
      let agentName = ''
      try { agentName = String(JSON.parse(run.selection_json).agentName || JSON.parse(run.selection_json).model || '') } catch { /* ignore */ }
      return {
        execution_id: run.id,
        task_id: run.task_id,
        title: run.title.slice(0, 120),
        same_conversation: run.session_id === sessionId,
        state: run.state,
        agent: agentName,
        elapsed_seconds: diag?.elapsed_seconds ?? 0,
        stall_seconds: diag?.stall_seconds ?? 0,
        stalled: diag?.stalled ?? false,
        last_event_kind: diag?.last_event_kind ?? null,
        cost_usd: Number(getExecutionCostUsd(run.id ? `person-task-${run.id}` : '').toFixed(4)),
      }
    }),
    agents: visibleAgents.map(agent => ({
      id: agent.id,
      name: agent.name,
      runtime: agent.selection.runtime,
      model: agent.selection.model,
      status: getAgentStatus(agent.selection),
    })),
    failed_deliveries: failedDeliveries.map(row => ({
      execution_id: row.execution_id,
      task_id: row.task_id,
      title: row.title.slice(0, 100),
      retry_count: row.retry_count,
      error: row.error.slice(0, 300),
    })),
  }
}

export function getExecutionCostUsd(sessionId: string): number {
  try {
    const row = personDb().prepare('SELECT COALESCE(SUM(cost_usd), 0) AS total FROM run_usage WHERE session_id=?').get(sessionId) as { total?: number } | undefined
    return Number(row?.total || 0)
  } catch {
    return 0
  }
}

export function analyzeTaskChangeImpact(userId: number, sessionId: string, options: { taskId?: string; milestone?: string }) {
  const tasks = listPersonTasks(userId, '', 0, { sessionId, limit: 100 })
  const byId = new Map(tasks.map(t => [t.id, t]))
  const downstream = new Set<string>()
  if (options.taskId) {
    const queue = [options.taskId]
    while (queue.length) {
      const current = queue.shift()!
      for (const task of tasks) {
        if (downstream.has(task.id) || task.id === options.taskId) continue
        const deps = personRequirements(task).depends_on || []
        if (deps.includes(current)) {
          downstream.add(task.id)
          queue.push(task.id)
        }
      }
    }
  }
  const milestoneMatches = options.milestone
    ? tasks.filter(t => personRequirements(t).milestone === options.milestone && t.id !== options.taskId)
    : []
  const impactedIds = new Set<string>([...downstream, ...milestoneMatches.map(t => t.id)])
  const impacted = [...impactedIds].map(id => byId.get(id)!).filter(Boolean).map(task => {
    const req = personRequirements(task)
    return {
      task_id: task.id,
      title: task.title.slice(0, 120),
      status: task.status,
      execution_state: task.execution_state,
      running: Boolean(task.running),
      reason: downstream.has(task.id) ? 'depends_on' : 'same_milestone',
      ...(req.milestone ? { milestone: req.milestone } : {}),
      ...(req.worktree ? { worktree_branch: req.worktree.branch } : {}),
    }
  })
  return {
    source_task_id: options.taskId || null,
    milestone: options.milestone || null,
    impacted_count: impacted.length,
    active_impacted_count: impacted.filter(t => t.running || t.status === 'open').length,
    impacted_tasks: impacted,
  }
}

export function buildPersonProjectBrief(userId: number, sessionId: string) {
  const now = Date.now()
  const tasks = listPersonTasks(userId, '', 0, { sessionId, limit: 100 })
  const interactions = personInteractions(userId).filter(item => item.state === 'pending')
  const schedules = listPersonSchedules(userId).filter(item => item.session_id === sessionId && item.state === 'active')

  const needsDecision: unknown[] = []
  const failedOrStalled: unknown[] = []
  const running: unknown[] = []
  const waitingDependency: unknown[] = []
  const awaitingAcceptance: unknown[] = []
  const completedRecent: unknown[] = []
  const milestones = new Map<string, { total: number; completed: number; active: number; failed: number }>()

  for (const task of tasks) {
    const req = personRequirements(task)
    const milestone = req.milestone || ''
    if (milestone) {
      const m = milestones.get(milestone) || { total: 0, completed: 0, active: 0, failed: 0 }
      m.total += 1
      if (task.status === 'completed') m.completed += 1
      else if (task.execution_state === 'failed') m.failed += 1
      else if (task.running) m.active += 1
      milestones.set(milestone, m)
    }
    const diag = task.execution_id ? getExecutionDiagnostics(userId, task.execution_id, now) : null
    const deps = unresolvedTaskDependencies(userId, task)
    const base = {
      task_id: task.id,
      title: task.title.slice(0, 120),
      status: task.status,
      execution_state: task.execution_state,
      ...(milestone ? { milestone } : {}),
      ...(req.worktree ? { worktree_branch: req.worktree.branch } : {}),
    }

    if (task.execution_state === 'waiting_user' || task.execution_state === 'waiting_approval') {
      needsDecision.push(base)
    } else if (task.status !== 'closed' && (task.execution_state === 'failed' || task.execution_state === 'interrupted' || diag?.stalled)) {
      failedOrStalled.push({ ...base, stalled: diag?.stalled ?? false, stall_seconds: diag?.stall_seconds ?? 0 })
    } else if (task.status === 'open' && deps.length > 0) {
      waitingDependency.push({ ...base, blocked_by: deps })
    } else if (task.acceptance_state && !['passed', 'failed', 'blocked', 'interrupted'].includes(task.acceptance_state)) {
      awaitingAcceptance.push({ ...base, acceptance_state: task.acceptance_state })
    } else if (task.running) {
      running.push({ ...base, elapsed_seconds: diag?.elapsed_seconds ?? 0, last_event_kind: diag?.last_event_kind ?? null })
    } else if (task.status === 'completed' && completedRecent.length < 10) {
      completedRecent.push(base)
    }
  }

  return {
    generated_at: new Date(now).toISOString(),
    summary: {
      total_tasks: tasks.length,
      needs_user_decision: needsDecision.length + interactions.length,
      failed_or_stalled: failedOrStalled.length,
      running: running.length,
      waiting_dependency: waitingDependency.length,
      awaiting_acceptance: awaitingAcceptance.length,
      active_schedules: schedules.length,
    },
    milestones: [...milestones.entries()].map(([name, stats]) => ({ name, ...stats })),
    needs_user_decision: needsDecision.slice(0, 10),
    pending_interactions: interactions.slice(0, 10).map(item => ({
      interaction_id: item.id,
      revision: item.revision,
      task_id: item.task_id,
      kind: item.kind,
      question: item.question.slice(0, 400),
      choices: JSON.parse(item.choices_json || '[]'),
    })),
    failed_or_stalled: failedOrStalled.slice(0, 10),
    running: running.slice(0, 10),
    waiting_dependency: waitingDependency.slice(0, 10),
    awaiting_acceptance: awaitingAcceptance.slice(0, 10),
    completed_recent: completedRecent,
  }
}
