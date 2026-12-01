import { personDb } from '../../repositories/person-store'

/** Same requirements failing this many times in a row stops automatic `continue` attempts. */
export const TASK_FAILURE_CIRCUIT = 3

/**
 * Failed executions of a task since its last finished one, counted per requirements revision so
 * that `update` (which bumps the revision) re-arms the task once the cause has been addressed.
 */
export function consecutiveTaskFailures(taskId: string, requirementsRevision: number): number {
  const row = personDb().prepare(`SELECT COUNT(*) AS n FROM person_executions WHERE task_id=? AND requirements_revision=? AND state='failed'
    AND created_at > COALESCE((SELECT MAX(created_at) FROM person_executions WHERE task_id=? AND requirements_revision=? AND state='finished'), 0)`)
    .get(taskId, requirementsRevision, taskId, requirementsRevision) as { n: number } | undefined
  return Number(row?.n || 0)
}
