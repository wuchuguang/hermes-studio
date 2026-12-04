import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PersonRuntimePort } from '../../packages/server/src/modules/studio/public/person-runtime'
import type { PersonAgentPreset } from '../../packages/server/src/modules/studio/contracts/person'

let root: string, workspaceDir: string, db: DatabaseSync, runtime: PersonRuntimePort
let conversations: typeof import('../../packages/server/src/modules/studio/services/person/conversations')
let store: typeof import('../../packages/server/src/modules/studio/repositories/person-store')
let chatAgent: typeof import('../../packages/server/src/modules/studio/services/person/chat-agent')
let tasks: typeof import('../../packages/server/src/modules/studio/services/person/tasks')
let taskChat: typeof import('../../packages/server/src/modules/studio/services/person/task-chat')
let delivery: typeof import('../../packages/server/src/modules/studio/services/person/delivery')
let toolsMod: typeof import('../../packages/server/src/modules/studio/services/person/tools')
let runtimeStatus: typeof import('../../packages/server/src/modules/studio/services/person/runtime-status')
let projectSpec: typeof import('../../packages/server/src/modules/studio/services/person/project-spec')
let modelMod: typeof import('../../packages/server/src/modules/studio/services/person/model')

const preset = (id: string, name: string, description: string): PersonAgentPreset => ({
  id, name, description,
  selection: {
    runtime: 'ekko', mode: 'scoped', profile: 'default', provider: 'fixture', model: 'test-model',
    apiMode: 'chat_completions', reasoningEffort: '',
  },
})
const AGENT_CODE = preset('agent-code', '代码助手', '负责编写和修改代码')

beforeEach(async () => {
  vi.resetModules()
  root = realpathSync(mkdtempSync(join(tmpdir(), 'person-control-plane-')))
  workspaceDir = join(root, 'repo')
  execFileSync('git', ['init', '-b', 'main', workspaceDir], { stdio: 'ignore' })
  execFileSync('git', ['-C', workspaceDir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' })
  execFileSync('git', ['-C', workspaceDir, 'config', 'user.name', 'Test User'], { stdio: 'ignore' })
  writeFileSync(join(workspaceDir, 'README.md'), '# test repo\n', 'utf8')
  execFileSync('git', ['-C', workspaceDir, 'add', 'README.md'], { stdio: 'ignore' })
  execFileSync('git', ['-C', workspaceDir, 'commit', '-m', 'init'], { stdio: 'ignore' })

  db = new DatabaseSync(join(root, 'state.db'))
  vi.doMock('../../packages/server/src/modules/studio/infrastructure/database/index', () => ({ getDb: () => db, isSqliteAvailable: () => true }))
  vi.doMock('../../packages/server/src/modules/studio/public/config', () => ({ config: { appHome: root }, getWebUiHome: () => root }))
  vi.doMock('../../packages/server/src/modules/studio/public/provider-runtime', () => ({ getModelContextLength: () => 16000 }))
  vi.doMock('../../packages/server/src/modules/studio/public/chat-run', () => ({ getChatRunServer: () => ({ isSessionRunning: () => false, disposeSession: vi.fn(async () => {}), clearSessionHistory: vi.fn() }) }))
  vi.doMock('../../packages/server/src/modules/studio/repositories/users-store', () => ({ findUserById: (id: number) => ({ id, status: 'active', role: 'super_admin', username: `user-${id}` }), listUserProfiles: () => [{ profile_name: 'default' }], userCanAccessProfile: () => true }))
  vi.doMock('../../packages/server/src/modules/studio/public/profile-config', () => ({ listProfileNamesFromDisk: () => ['default'], getActiveProfileName: () => 'default', readConfigYamlForProfile: async () => ({}) }))
  vi.doMock('../../packages/server/src/modules/studio/public/agent-status-registry', () => ({ getAgentAvailabilitySnapshot: () => ({ agents: [{ id: 'ekko-agent', installed: true }] }) }))
  vi.doMock('../../packages/server/src/modules/studio/public/session-agent-runtime', () => ({ getSessionAvailableModelGroups: async () => [{ provider: 'fixture', models: ['test-model'], api_mode: 'chat_completions' }], validateCodingAgentModelEffort: vi.fn(async () => {}) }))
  vi.doMock('../../packages/server/src/modules/studio/services/usage/usage-recorder', () => ({ recordSessionUsage: vi.fn() }))

  const schema = await import('../../packages/server/src/modules/studio/infrastructure/database/schemas')
  schema.initAllHermesTables()
  const { createPersonDefaultWorkspace } = await import('../../packages/server/src/bootstrap/person-workspace')
  runtime = {
    createDefaultWorkspace: vi.fn(createPersonDefaultWorkspace),
    modelConfig: vi.fn(async () => ({ default: 'test-model', default_provider: 'fixture', groups: [{ provider: 'fixture', models: ['test-model'], api_mode: 'chat_completions' }] })),
    chatAgent: vi.fn((options: any) => ({ options, sessionWorkspaceDirectory: () => options.workspace, requestBoundaryInterrupt: vi.fn(), estimateContext: vi.fn(), run: vi.fn() })),
    model: vi.fn(async () => 'unused'),
    nativeModels: vi.fn(async () => ({ status: 'ready', models: [] })),
    deliver: vi.fn(async () => {}),
    execute: vi.fn(async () => ({ ok: true })),
    answer: vi.fn(async () => true),
    stop: vi.fn(async () => {}),
  }
  const { configurePersonRuntime } = await import('../../packages/server/src/modules/studio/public/person-runtime')
  configurePersonRuntime(runtime)

  conversations = await import('../../packages/server/src/modules/studio/services/person/conversations')
  store = await import('../../packages/server/src/modules/studio/repositories/person-store')
  chatAgent = await import('../../packages/server/src/modules/studio/services/person/chat-agent')
  tasks = await import('../../packages/server/src/modules/studio/services/person/tasks')
  taskChat = await import('../../packages/server/src/modules/studio/services/person/task-chat')
  delivery = await import('../../packages/server/src/modules/studio/services/person/delivery')
  toolsMod = await import('../../packages/server/src/modules/studio/services/person/tools')
  runtimeStatus = await import('../../packages/server/src/modules/studio/services/person/runtime-status')
  projectSpec = await import('../../packages/server/src/modules/studio/services/person/project-spec')
  modelMod = await import('../../packages/server/src/modules/studio/services/person/model')

  const before = store.personSettings(1)
  store.savePersonSettings(1, { ...before.settings, agents: [AGENT_CODE] }, before.revision)
})

afterEach(async () => {
  const { closePersonMemoryStores } = await import('../../packages/server/src/modules/studio/services/person/memory')
  closePersonMemoryStores()
  db.close()
  rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

it('P0: hides both bot_agents_list and bot_agent_propose when boundAgentId is set', async () => {
  const boundBot = await conversations.createPersonConversation(1, 'Bound Bot', { default_agent_id: AGENT_CODE.id })
  const smartBot = await conversations.createPersonConversation(1, 'Smart Bot')

  await chatAgent.createPersonChatAgent(1, boundBot.id)
  const boundTools = vi.mocked(runtime.chatAgent).mock.calls.at(-1)![0].tools.map((t: any) => t.name)
  expect(boundTools).not.toContain('bot_agents_list')
  expect(boundTools).not.toContain('bot_agent_propose')
  expect(boundTools).toContain('bot_runtime_status')

  await chatAgent.createPersonChatAgent(1, smartBot.id)
  const smartTools = vi.mocked(runtime.chatAgent).mock.calls.at(-1)![0].tools.map((t: any) => t.name)
  expect(smartTools).toContain('bot_agents_list')
  expect(smartTools).toContain('bot_agent_propose')
})

it('P0: trips circuit breaker on AI continuePersonTask after 3 consecutive failures, while manualInput bypasses it', async () => {
  const bot = await conversations.createPersonConversation(1, 'Circuit Bot')
  const created = await tasks.applyPersonTask(1, {
    action: 'create', session_id: bot.id, title: 'Failing Task', goal: 'Do something', start: false, idempotency_key: 'c1',
  })
  const now = Date.now()
  for (let i = 1; i <= 3; i++) {
    db.prepare(`INSERT INTO person_executions(id,task_id,owner_user_id,requirements_revision,state,session_id,selection_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(`exec-fail-${i}`, created.task.id, 1, created.task.requirements_revision, 'failed', 'person-task-x', created.task.selection_json, now + i, now + i)
  }
  const latest = store.getPersonTask(1, created.task.id)
  await expect(taskChat.continuePersonTask(1, latest.id, {
    input: [{ type: 'text', text: 'try again' }], expected_revision: latest.revision, idempotency_key: 'ai-cont-1',
  }, { sessionId: bot.id, runId: 'r1', messages: [] })).rejects.toMatchObject({ status: 409 })

  const manual = await taskChat.continuePersonTask(1, latest.id, {
    input: [{ type: 'text', text: 'manual retry' }], expected_revision: latest.revision, idempotency_key: 'manual-cont-1',
  }, undefined, [{ type: 'text', text: 'manual retry' }])
  expect(manual.execution.state).toBe('queued')
})

it('P0: caps delivery retries at DELIVERY_RETRY_MAX and transitions to failed', async () => {
  const bot = await conversations.createPersonConversation(1, 'Delivery Bot')
  const created = await tasks.applyPersonTask(1, {
    action: 'create', session_id: bot.id, title: 'Delivery Task', goal: 'Run', start: true, idempotency_key: 'd1',
  })
  const execId = created.execution!.id
  db.prepare("UPDATE person_executions SET state='finished',updated_at=? WHERE id=?").run(Date.now(), execId)
  for (let attempt = 1; attempt <= delivery.DELIVERY_RETRY_MAX; attempt++) {
    db.prepare("UPDATE person_deliveries SET state='queued',claim_id='claim-x',updated_at=? WHERE execution_id=?").run(Date.now(), execId)
    delivery.retryPersonDelivery({ userId: 1, executionId: execId, claimId: 'claim-x' }, `err-${attempt}`)
    const row = db.prepare('SELECT state, retry_count FROM person_deliveries WHERE execution_id=?').get(execId) as { state: string; retry_count: number }
    expect(row.retry_count).toBe(attempt)
    expect(row.state).toBe(attempt < delivery.DELIVERY_RETRY_MAX ? 'pending' : 'failed')
  }
})

it('P1: supports bot_runtime_status, bot_settings_propose, bot_interactions_query/reply, state_filter, and dynamic prompt trimming', async () => {
  const bot = await conversations.createPersonConversation(1, 'Control Bot')
  const tools = toolsMod.personTools(1, 'main', undefined, bot.id, null)
  const byName = (name: string) => tools.find(t => t.name === name)!

  const status0 = await byName('bot_runtime_status').execute({}) as any
  expect(status0.settings.maxConcurrentTasks).toBeGreaterThan(0)
  expect(status0.agents).toHaveLength(1)

  const denied = await byName('bot_settings_propose').execute(
    { expected_revision: status0.settings_revision, maxConcurrentTasks: 6 },
    { sessionId: bot.id, runId: 'r1', messages: [], ask: async () => '取消' },
  ) as any
  expect(denied.applied).toBe(false)

  const approved = await byName('bot_settings_propose').execute(
    { expected_revision: status0.settings_revision, maxConcurrentTasks: 6, taskTimeoutMinutes: 45 },
    { sessionId: bot.id, runId: 'r1', messages: [], ask: async () => '确认' },
  ) as any
  expect(approved.applied).toBe(true)
  expect(approved.settings.maxConcurrentTasks).toBe(6)
  expect(approved.settings.taskTimeoutMinutes).toBe(45)

  // Dynamic prompt trimming
  const trimmed = modelMod.buildPersonSystemPrompt({ includeAcceptance: false, includeFlows: false })
  const full = modelMod.buildPersonSystemPrompt({ includeAcceptance: true, includeFlows: true })
  expect(trimmed.length).toBeLessThan(full.length - 1000)
})

it('P2: supports depends_on gating, milestone brief rollup, project spec persistence, and git worktree isolation', async () => {
  const bot = await conversations.createPersonConversation(1, 'Project Bot')
  const cur = store.personSettings(1, bot.id)
  store.savePersonSettings(1, { ...cur.settings, workspace: workspaceDir }, cur.revision, workspaceDir, bot.id)

  const tools = toolsMod.personTools(1, 'main', undefined, bot.id, null)
  const byName = (name: string) => tools.find(t => t.name === name)!

  // Project spec read/write + worker prompt section
  const writeRes = await byName('bot_project_spec').execute({ action: 'update', content: '# Decisions\n- Use SQLite WAL mode' }) as any
  expect(writeRes.saved).toBe(true)
  const readRes = await byName('bot_project_spec').execute({ action: 'read' }) as any
  expect(readRes.exists).toBe(true)
  expect(readRes.content).toContain('Use SQLite WAL mode')
  expect(projectSpec.projectSpecPromptSection(workspaceDir)).toContain('Use SQLite WAL mode')

  // Task A -> Task B depends_on Task A, plus worktree isolation
  const taskA = await tasks.applyPersonTask(1, {
    action: 'create', session_id: bot.id, title: 'Step 1 Schema', goal: 'Build schema', milestone: 'M1', start: false, idempotency_key: 'p2-a',
  })
  const taskB = await tasks.applyPersonTask(1, {
    action: 'create', session_id: bot.id, title: 'Step 2 API', goal: 'Build API', milestone: 'M1', depends_on: [taskA.task.id], isolate_worktree: true, start: true, idempotency_key: 'p2-b',
  })
  expect(runtimeStatus.unresolvedTaskDependencies(1, taskB.task)).toHaveLength(1)
  expect(taskB.task.workspace).toContain('.studio-worktrees')
  expect(existsSync(taskB.task.workspace)).toBe(true)

  // Project brief rollup
  const brief = await byName('bot_project_brief').execute({}) as any
  expect(brief.milestones).toEqual([{ name: 'M1', total: 2, completed: 0, active: 1, failed: 0 }])
  expect(brief.waiting_dependency).toHaveLength(1)
  expect(brief.waiting_dependency[0].task_id).toBe(taskB.task.id)

  // Complete Task A -> Task B is unblocked
  db.prepare("UPDATE session_tasks SET status='completed',updated_at=? WHERE id=?").run(Date.now(), taskA.task.id)
  expect(runtimeStatus.unresolvedTaskDependencies(1, store.getPersonTask(1, taskB.task.id))).toHaveLength(0)

  // Impact analysis: Task C depends on Task B -> changing Task A impacts both B and C transitively
  const taskC = await tasks.applyPersonTask(1, {
    action: 'create', session_id: bot.id, title: 'Step 3 E2E', goal: 'Test API', milestone: 'M1', depends_on: [taskB.task.id], start: false, idempotency_key: 'p2-c',
  })
  const impact = await byName('bot_task_impact').execute({ task_id: taskA.task.id }) as any
  expect(impact.impacted_count).toBe(2)
  expect(impact.impacted_tasks.map((t: any) => t.task_id).sort()).toEqual([taskB.task.id, taskC.task.id].sort())

  // Worktree manage: status, commit in worktree, merge, cleanup
  const wtStatus0 = await byName('bot_worktree_manage').execute({ task_id: taskB.task.id, action: 'status' }) as any
  expect(wtStatus0.branch).toMatch(/^studio\/task-/)
  expect(wtStatus0.dirty).toBe(false)
  writeFileSync(join(taskB.task.workspace, 'feature.txt'), 'hello from worktree\n', 'utf8')
  execFileSync('git', ['-C', taskB.task.workspace, 'add', 'feature.txt'], { stdio: 'ignore' })
  execFileSync('git', ['-C', taskB.task.workspace, 'commit', '-m', 'add feature'], { stdio: 'ignore' })
  const merged = await byName('bot_worktree_manage').execute(
    { task_id: taskB.task.id, action: 'merge' },
    { sessionId: bot.id, runId: 'r1', messages: [], ask: async () => '确认' },
  ) as any
  expect(merged.merged).toBe(true)
  expect(existsSync(join(workspaceDir, 'feature.txt'))).toBe(true)
  const cleaned = await byName('bot_worktree_manage').execute(
    { task_id: taskB.task.id, action: 'cleanup' },
    { sessionId: bot.id, runId: 'r1', messages: [], ask: async () => '确认' },
  ) as any
  expect(cleaned.removed).toBe(true)
})

it('P2+: persists agent cooldown & transient retries in SQLite, runs L1 quality gate, and supports stall/cost guard settings', async () => {
  const bot = await conversations.createPersonConversation(1, 'Gate Bot')
  const cur = store.personSettings(1, bot.id)
  store.savePersonSettings(1, { ...cur.settings, workspace: workspaceDir }, cur.revision, workspaceDir, bot.id)

  // Durable agent status & transient retry persistence
  const agentStatusMod = await import('../../packages/server/src/modules/studio/services/person/agent-status')
  const retryMod = await import('../../packages/server/src/modules/studio/services/person/transient-retry')
  const retryAt = Date.now() + 60_000
  agentStatusMod.noteAgentRetry(AGENT_CODE.selection, retryAt, '429 rate limit')
  const plan1 = retryMod.planTransientRetry('exec-durable-1', '429 rate limit')
  expect(plan1.transient).toBe(true)
  const statusRow = db.prepare('SELECT cooldown_until, retries FROM person_agent_runtime_status WHERE agent_key=?').get(agentStatusMod.agentStatusKey(AGENT_CODE.selection)) as any
  expect(statusRow.cooldown_until).toBe(retryAt)
  expect(statusRow.retries).toBe(1)
  const retryRow = db.prepare('SELECT attempts FROM person_transient_retries WHERE execution_id=?').get('exec-durable-1') as any
  expect(retryRow.attempts).toBe(1)

  const tools = toolsMod.personTools(1, 'main', undefined, bot.id, null)
  const byName = (name: string) => tools.find(t => t.name === name)!

  // L1 quality gate configure & run (pass + fail)
  const configured = await byName('bot_quality_gate').execute({
    action: 'configure',
    enabled: true,
    max_auto_retries: 2,
    commands: [{ name: 'node-ok', bin: 'node', args: ['-e', 'console.log("ok")'] }],
  }) as any
  expect(configured.saved).toBe(true)
  const gatePass = await byName('bot_quality_gate').execute({ action: 'run' }) as any
  expect(gatePass.configured).toBe(true)
  expect(gatePass.passed).toBe(true)
  expect(gatePass.summary_markdown).toContain('PASSED')

  await byName('bot_quality_gate').execute({
    action: 'configure',
    enabled: true,
    max_auto_retries: 1,
    commands: [{ name: 'node-fail', bin: 'node', args: ['-e', 'process.exit(2)'] }],
  })
  const gateFail = await byName('bot_quality_gate').execute({ action: 'run' }) as any
  expect(gateFail.passed).toBe(false)
  expect(gateFail.checks[0].exit_code).toBe(2)

  // Stall & cost guard settings via bot_settings_propose
  const st = await byName('bot_runtime_status').execute({}) as any
  const updated = await byName('bot_settings_propose').execute(
    { expected_revision: st.settings_revision, stallTimeoutMinutes: 10, maxTaskCostUsd: 2.5 },
    { sessionId: bot.id, runId: 'r1', messages: [], ask: async () => '确认' },
  ) as any
  expect(updated.applied).toBe(true)
  expect(updated.settings.stallTimeoutMinutes).toBe(10)
  expect(updated.settings.maxTaskCostUsd).toBe(2.5)
})
