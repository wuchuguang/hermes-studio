import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let root: string
let db: DatabaseSync
let updatedUsers: number[]
let conversations: typeof import('../../packages/server/src/modules/studio/services/person/conversations')
let schedules: typeof import('../../packages/server/src/modules/studio/services/person/schedules')
let store: typeof import('../../packages/server/src/modules/studio/repositories/person-store')

describe('person schedule closed loop', () => {
  beforeEach(async () => {
    vi.resetModules()
    updatedUsers = []
    root = realpathSync(mkdtempSync(join(tmpdir(), 'person-schedule-loop-')))
    db = new DatabaseSync(join(root, 'state.db'))

    vi.doMock('../../packages/server/src/modules/studio/infrastructure/database/index', () => ({ getDb: () => db, isSqliteAvailable: () => true }))
    vi.doMock('../../packages/server/src/modules/studio/public/config', () => ({ config: { appHome: root }, getWebUiHome: () => root }))
    vi.doMock('../../packages/server/src/modules/studio/public/provider-runtime', () => ({ getModelContextLength: () => 16000 }))
    vi.doMock('../../packages/server/src/modules/studio/public/chat-run', () => ({ getChatRunServer: () => ({ isSessionRunning: () => false, disposeSession: vi.fn(async () => {}), clearSessionHistory: vi.fn() }) }))
    vi.doMock('../../packages/server/src/modules/studio/repositories/users-store', () => ({ findUserById: (id: number) => ({ id, status: 'active', role: 'super_admin', username: `user-${id}` }), listUserProfiles: () => [{ profile_name: 'default' }], userCanAccessProfile: () => true }))
    vi.doMock('../../packages/server/src/modules/studio/public/profile-config', () => ({ listProfileNamesFromDisk: () => ['default'], getActiveProfileName: () => 'default', readConfigYamlForProfile: async () => ({}) }))
    vi.doMock('../../packages/server/src/modules/studio/repositories/person-updates', () => ({
      personUpdated: (userId: number) => { updatedUsers.push(userId) },
    }))

    const schema = await import('../../packages/server/src/modules/studio/infrastructure/database/schemas')
    schema.initAllHermesTables()
    const { configurePersonRuntime } = await import('../../packages/server/src/modules/studio/public/person-runtime')
    const { createPersonDefaultWorkspace } = await import('../../packages/server/src/bootstrap/person-workspace')
    configurePersonRuntime({
      createDefaultWorkspace: vi.fn(createPersonDefaultWorkspace),
      modelConfig: vi.fn(async () => ({ default: 'test-model', default_provider: 'fixture', groups: [] })),
      chatAgent: vi.fn() as any,
      model: vi.fn(async () => 'unused'),
      runTask: vi.fn() as any,
      stopTask: vi.fn() as any,
    })

    conversations = await import('../../packages/server/src/modules/studio/services/person/conversations')
    schedules = await import('../../packages/server/src/modules/studio/services/person/schedules')
    store = await import('../../packages/server/src/modules/studio/repositories/person-store')
  })

  afterEach(() => {
    try { db.close() } catch {}
    rmSync(root, { recursive: true, force: true })
  })

  it('supports create, run_now, overlap guard, occurrence history, and misfire update', async () => {
    const userId = 1
    const conv = await conversations.createPersonConversation(userId, 'Daily Bot', root)

    const created = schedules.applyPersonSchedule(userId, {
      action: 'create',
      mode: 'assistant',
      session_id: conv.id,
      title: 'Morning brief',
      goal: 'Summarize overnight changes',
      kind: 'cron',
      expression: '0 9 * * *',
      timezone: 'Asia/Shanghai',
      misfire: 'run_latest',
      idempotency_key: 'k-create-1',
    }) as any

    expect(created.id).toBeTruthy()
    expect(created.run_count).toBe(0)
    expect(created.last_state).toBeNull()
    expect(created.recent_occurrences).toEqual([])

    // Trigger immediate closed-loop run
    const ran = schedules.applyPersonSchedule(userId, {
      action: 'run_now',
      schedule_id: created.id,
      expected_revision: created.revision,
      idempotency_key: 'k-run-1',
    }) as any

    expect(ran.run_count).toBe(1)
    expect(ran.last_state).toBe('queued')
    expect(ran.recent_occurrences).toHaveLength(1)
    expect(ran.recent_occurrences[0].flow_id).toBeTruthy()

    // Overlapping run_now while flow is active must be rejected with 409
    expect(() => schedules.applyPersonSchedule(userId, {
      action: 'run_now',
      schedule_id: created.id,
      expected_revision: created.revision,
      idempotency_key: 'k-run-2',
    })).toThrow(/active run/i)

    // Update misfire policy & expression
    const updated = schedules.applyPersonSchedule(userId, {
      action: 'update',
      schedule_id: created.id,
      expected_revision: created.revision,
      kind: 'cron',
      expression: '30 8 * * 1-5',
      timezone: 'Asia/Shanghai',
      misfire: 'skip',
      idempotency_key: 'k-update-1',
    }) as any

    expect(updated.misfire).toBe('skip')
    expect(updated.expression).toBe('30 8 * * 1-5')
  })

  it('notifies connected UIs on tick and isolates a broken schedule from healthy ones', async () => {
    const userId = 1
    const conv = await conversations.createPersonConversation(userId, 'Healthy Bot', root)

    const good = schedules.applyPersonSchedule(userId, {
      action: 'create',
      mode: 'assistant',
      session_id: conv.id,
      title: 'Healthy job',
      goal: 'Check system status',
      kind: 'cron',
      expression: '0 * * * *',
      timezone: 'UTC',
      misfire: 'run_latest',
      idempotency_key: 'k-good-1',
    }) as any

    // Insert a corrupted schedule pointing to a deleted session with earlier next_at
    const now = Date.now()
    db.prepare('INSERT INTO person_schedules(id,owner_user_id,mode,task_id,session_id,title,goal,kind,expression,timezone,next_at,misfire,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run('broken-sched', userId, 'assistant', null, 'missing-session-id', 'Broken', 'Should isolate', 'cron', '0 * * * *', 'UTC', now - 2000, 'run_latest', now - 5000)

    // Make healthy schedule due now
    db.prepare('UPDATE person_schedules SET next_at=? WHERE id=?').run(now - 1000, good.id)
    updatedUsers = []

    // Tick should NOT throw, should pause broken-sched, should still dispatch healthy job, and notify user
    expect(() => schedules.tickPersonSchedules(now)).not.toThrow()
    expect(updatedUsers).toContain(userId)

    const all = store.listPersonSchedules(userId)
    const brokenAfter = all.find(s => s.id === 'broken-sched')
    const goodAfter = all.find(s => s.id === good.id)

    expect(brokenAfter?.state).toBe('paused')
    expect(goodAfter?.run_count).toBe(1)
    expect(goodAfter?.last_state).toBe('queued')
    expect(goodAfter?.next_at).toBeGreaterThan(now)
  })
})
