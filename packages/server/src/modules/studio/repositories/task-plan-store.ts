import { getDb, isSqliteAvailable } from '../infrastructure/database'
import { TASK_PLANS_TABLE } from '../infrastructure/database/schemas'
import type { TaskPlanSnapshot } from '../contracts/task-plan'

export function saveTaskPlan(plan: TaskPlanSnapshot): void {
  if (!isSqliteAvailable()) throw new Error('Task plan storage is unavailable.')
  const result = getDb()!.prepare(`
    INSERT INTO ${TASK_PLANS_TABLE} (session_id, plan_id, run_id, revision, execution_state, snapshot, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id, plan_id) DO UPDATE SET
      run_id = excluded.run_id, revision = excluded.revision, execution_state = excluded.execution_state,
      snapshot = excluded.snapshot, created_at = excluded.created_at
    WHERE excluded.revision > ${TASK_PLANS_TABLE}.revision
  `).run(plan.session_id, plan.plan_id, plan.run_id, plan.revision, plan.execution_state, JSON.stringify(plan), plan.created_at)
  if (!result.changes) throw new Error('Task plan update has an outdated revision.')
}

/** 会话最近一张计划卡。跨轮沿用卡片时，索引列 run_id / created_at 随快照一起迁到新一轮。 */
export function latestTaskPlan(sessionId: string): TaskPlanSnapshot | undefined {
  if (!isSqliteAvailable()) return undefined
  const row = getDb()!.prepare(`SELECT snapshot FROM ${TASK_PLANS_TABLE} WHERE session_id = ? ORDER BY created_at DESC, plan_id DESC LIMIT 1`)
    .get(sessionId) as { snapshot: string } | undefined
  return row ? JSON.parse(row.snapshot) : undefined
}

export function listTaskPlansForPage(
  sessionId: string,
  messages: Array<{ run_marker?: string | null; runMarker?: string | null }>,
  includeLatest = false,
  activeRunId?: string,
): TaskPlanSnapshot[] {
  if (!isSqliteAvailable()) return []
  const runs = new Set(messages.map(message => message.run_marker || message.runMarker).filter((run): run is string => !!run))
  if (activeRunId) runs.add(activeRunId)
  const db = getDb()!
  const snapshots: TaskPlanSnapshot[] = []
  const byRun = db.prepare(`SELECT snapshot FROM ${TASK_PLANS_TABLE} WHERE session_id = ? AND run_id = ?`)
  for (const run of runs) {
    for (const row of byRun.all(sessionId, run) as Array<{ snapshot: string }>) snapshots.push(JSON.parse(row.snapshot))
  }
  if (includeLatest) {
    const latest = latestTaskPlan(sessionId)
    if (latest && !snapshots.some(plan => plan.plan_id === latest.plan_id)) snapshots.push(latest)
  }
  return snapshots.sort((a, b) => a.created_at - b.created_at)
}

/** 某一轮写入的计划卡。Studio 重启后接回运行时，用它恢复该轮的计划凭证。 */
export function findTaskPlanForRun(sessionId: string, runId: string): TaskPlanSnapshot | undefined {
  if (!isSqliteAvailable()) return undefined
  const row = getDb()!.prepare(`SELECT snapshot FROM ${TASK_PLANS_TABLE} WHERE session_id = ? AND run_id = ? ORDER BY created_at DESC LIMIT 1`)
    .get(sessionId, runId) as { snapshot: string } | undefined
  return row ? JSON.parse(row.snapshot) : undefined
}

/**
 * Native runs and MCP plan contexts cannot survive a Studio process restart. Bootstrap only.
 * survivingRuns 是登记在册、等待接回的 Hermes Bridge 运行（会话 + 本轮标记）：这些运行还在跑，
 * 计划保持进行中；接回失败时由接回流程把它们收尾。
 */
export function interruptOrphanedTaskPlans(survivingRuns: Array<{ sessionId: string; runMarker: string }> = []): void {
  if (!isSqliteAvailable()) return
  const surviving = new Set<string>()
  for (const run of survivingRuns) surviving.add(`${run.sessionId}\0${run.runMarker}`)
  const db = getDb()!
  db.exec('BEGIN')
  try {
    const rows = db.prepare(`SELECT snapshot FROM ${TASK_PLANS_TABLE} WHERE execution_state = 'running'`).all() as Array<{ snapshot: string }>
    for (const row of rows) {
      const plan: TaskPlanSnapshot = JSON.parse(row.snapshot)
      if (surviving.has(`${plan.session_id}\0${plan.run_id}`)) continue
      saveTaskPlan({
        ...plan, revision: plan.revision + 1, execution_state: 'interrupted', updated_at: Date.now(),
        plan: plan.plan.map(step => ({ ...step, status: step.status === 'in_progress' ? 'pending' : step.status })),
      })
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
