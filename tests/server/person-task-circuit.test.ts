import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'

let db: DatabaseSync
beforeEach(async () => {
  vi.resetModules()
  db = new DatabaseSync(':memory:')
  vi.doMock('../../packages/server/src/modules/studio/infrastructure/database/index', () => ({ getDb: () => db }))
  vi.doMock('../../packages/server/src/modules/studio/public/config', () => ({ config: { appHome: '/tmp' }, getWebUiHome: () => '/tmp' }))
  db.exec(`CREATE TABLE person_executions (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, owner_user_id INTEGER NOT NULL, requirements_revision INTEGER NOT NULL,
    state TEXT NOT NULL, session_id TEXT NOT NULL, selection_json TEXT NOT NULL, created_at INTEGER NOT NULL)`)
})
afterEach(() => db.close())
const insert = (id: string, state: string, revision: number, createdAt: number) =>
  db.prepare('INSERT INTO person_executions VALUES (?,?,?,?,?,?,?,?)').run(id, 'task-1', 1, revision, state, 'person-task-x', '{}', createdAt)

it('counts consecutive failures per requirements revision and re-arms after a finished run or a requirements change', async () => {
  const { consecutiveTaskFailures, TASK_FAILURE_CIRCUIT } = await import('../../packages/server/src/modules/studio/services/person/task-circuit')
  insert('e1', 'finished', 1, 100); insert('e2', 'failed', 1, 200); insert('e3', 'failed', 1, 300)
  expect(consecutiveTaskFailures('task-1', 1)).toBe(2)
  insert('e4', 'finished', 1, 400); insert('e5', 'failed', 1, 500)
  expect(consecutiveTaskFailures('task-1', 1)).toBe(1)
  insert('e6', 'failed', 1, 600); insert('e7', 'failed', 1, 700)
  expect(consecutiveTaskFailures('task-1', 1)).toBe(TASK_FAILURE_CIRCUIT)
  // a new requirements revision starts from zero even though the old one tripped
  expect(consecutiveTaskFailures('task-1', 2)).toBe(0)
  expect(consecutiveTaskFailures('task-other', 1)).toBe(0)
})
