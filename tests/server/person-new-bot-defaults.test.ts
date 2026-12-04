import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PersonRuntimePort } from '../../packages/server/src/modules/studio/public/person-runtime'
import type { PersonAgentPreset } from '../../packages/server/src/modules/studio/contracts/person'

let root: string, db: DatabaseSync, runtime: PersonRuntimePort
let conversations: typeof import('../../packages/server/src/modules/studio/services/person/conversations')
let service: typeof import('../../packages/server/src/modules/studio/services/person/service')
let store: typeof import('../../packages/server/src/modules/studio/repositories/person-store')

const preset = (id: string, name: string, description: string): PersonAgentPreset => ({
  id, name, description,
  selection: {
    runtime: 'ekko', mode: 'scoped', profile: 'default', provider: 'fixture', model: 'model-a',
    apiMode: 'chat_completions', reasoningEffort: '',
  },
})

const AGENT_CODE = preset('agent-code', '代码助手', '负责编写代码')
const AGENT_DOCS = preset('agent-docs', '文档助手', '负责编写文档')

const MODEL_GROUPS = [{
  provider: 'fixture',
  models: ['model-a', 'model-b', 'model-plain'],
  api_mode: 'chat_completions',
  model_meta: {
    'model-a': { reasoning: true, reasoning_efforts: ['low', 'medium', 'high'] },
    'model-b': { reasoning: true, reasoning_efforts: ['medium', 'high'] },
    'model-plain': { reasoning: false },
  },
}]

beforeEach(async () => {
  vi.resetModules()
  root = realpathSync(mkdtempSync(join(tmpdir(), 'person-new-bot-defaults-')))
  db = new DatabaseSync(join(root, 'state.db'))
  vi.doMock('../../packages/server/src/modules/studio/infrastructure/database/index', () => ({ getDb: () => db, isSqliteAvailable: () => true }))
  vi.doMock('../../packages/server/src/modules/studio/public/config', () => ({ config: { appHome: root }, getWebUiHome: () => root }))
  vi.doMock('../../packages/server/src/modules/studio/public/provider-runtime', () => ({ getModelContextLength: () => 32000 }))
  vi.doMock('../../packages/server/src/modules/studio/public/chat-run', () => ({ getChatRunServer: () => ({ isSessionRunning: () => false, disposeSession: vi.fn(async () => {}), clearSessionHistory: vi.fn() }) }))
  vi.doMock('../../packages/server/src/modules/studio/repositories/users-store', () => ({ findUserById: (id: number) => ({ id, status: 'active', role: 'super_admin', username: `user-${id}` }), listUserProfiles: () => [{ profile_name: 'default' }], userCanAccessProfile: () => true }))
  vi.doMock('../../packages/server/src/modules/studio/public/profile-config', () => ({ listProfileNamesFromDisk: () => ['default'], getActiveProfileName: () => 'default', readConfigYamlForProfile: async () => ({}) }))
  vi.doMock('../../packages/server/src/modules/studio/public/agent-status-registry', () => ({ getAgentAvailabilitySnapshot: () => ({ agents: [{ id: 'ekko-agent', installed: true }] }) }))
  vi.doMock('../../packages/server/src/modules/studio/public/session-agent-runtime', () => ({ getSessionAvailableModelGroups: async () => MODEL_GROUPS, validateCodingAgentModelEffort: vi.fn(async () => {}) }))
  vi.doMock('../../packages/server/src/modules/studio/services/usage/usage-recorder', () => ({ recordSessionUsage: vi.fn() }))
  const schema = await import('../../packages/server/src/modules/studio/infrastructure/database/schemas')
  schema.initAllHermesTables()
  const { createPersonDefaultWorkspace } = await import('../../packages/server/src/bootstrap/person-workspace')
  runtime = {
    createDefaultWorkspace: vi.fn(createPersonDefaultWorkspace),
    modelConfig: vi.fn(async () => ({ default: 'model-a', default_provider: 'fixture', groups: MODEL_GROUPS })),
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
  service = await import('../../packages/server/src/modules/studio/services/person/service')
  store = await import('../../packages/server/src/modules/studio/repositories/person-store')
  const before = store.personSettings(1)
  store.savePersonSettings(1, { ...before.settings, agents: [AGENT_CODE, AGENT_DOCS] }, before.revision)
})

afterEach(async () => {
  const { closePersonMemoryStores } = await import('../../packages/server/src/modules/studio/services/person/memory')
  closePersonMemoryStores()
  db.close()
  rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

it('persists account-level default model, reasoning effort, and execution agent and applies them to all subsequent new BOTs', async () => {
  // Create an existing BOT before setting defaults (inherits Studio global default model-a).
  const existingBot = await conversations.createPersonConversation(1, 'Existing Bot')
  expect((await service.personSnapshot(1, existingBot.id)).settings.model).toMatchObject({ provider: 'fixture', model: 'model-a' })

  // Configure account-level defaults without session_id (e.g. from New BOT page or General Settings).
  const rev0 = store.personSettings(1).revision
  const updated = await service.configurePerson(1, {
    default_model: { profile: 'default', provider: 'fixture', model: 'model-b', apiMode: 'chat_completions' },
    default_reasoning_effort: 'high',
    default_bot_agent_id: AGENT_CODE.id,
    expected_revision: rev0,
  })
  expect(updated.settings.defaultModel).toMatchObject({ profile: 'default', provider: 'fixture', model: 'model-b' })
  expect(updated.settings.defaultReasoningEffort).toBe('high')
  expect(updated.settings.defaultNewBotAgentId).toBe(AGENT_CODE.id)
  expect(updated.settings.model).toMatchObject({ provider: 'fixture', model: 'model-b' })
  expect(updated.settings.reasoningEffort).toBe('high')
  expect(updated.settings.defaultAgentId).toBe(AGENT_CODE.id)

  // Existing BOT keeps its own original settings unchanged.
  const existingSnap = await service.personSnapshot(1, existingBot.id)
  expect(existingSnap.settings.model).toMatchObject({ provider: 'fixture', model: 'model-a' })
  expect(existingSnap.settings.reasoningEffort).toBe('low')
  expect(existingSnap.settings.defaultAgentId).toBeNull()
  // Existing BOT snapshot still exposes the account-level defaults for General Settings UI.
  expect(existingSnap.settings.defaultModel).toMatchObject({ provider: 'fixture', model: 'model-b' })
  expect(existingSnap.settings.defaultReasoningEffort).toBe('high')
  expect(existingSnap.settings.defaultNewBotAgentId).toBe(AGENT_CODE.id)

  // New BOTs created afterwards automatically inherit the configured defaults.
  const newBot1 = await conversations.createPersonConversation(1, 'New Bot 1')
  const newBot2 = await conversations.createPersonConversation(1, 'New Bot 2')
  for (const bot of [newBot1, newBot2]) {
    const snap = await service.personSnapshot(1, bot.id)
    expect(snap.settings.model).toMatchObject({ profile: 'default', provider: 'fixture', model: 'model-b' })
    expect(snap.settings.reasoningEffort).toBe('high')
    expect(snap.settings.defaultAgentId).toBe(AGENT_CODE.id)
    expect(snap.inherits_global_model).toBe(false)
  }

  // Per-BOT creation can still override model or explicitly choose Smart Match (null).
  const customBot = await conversations.createPersonConversation(1, 'Custom Bot', {
    model: { profile: 'default', provider: 'fixture', model: 'model-a' },
    reasoning_effort: 'low',
    default_agent_id: null,
  })
  const customSnap = await service.personSnapshot(1, customBot.id)
  expect(customSnap.settings.model).toMatchObject({ provider: 'fixture', model: 'model-a' })
  expect(customSnap.settings.reasoningEffort).toBe('low')
  expect(customSnap.settings.defaultAgentId).toBeNull()
})

it('validates default settings, supports resetting to global default, and cleans up removed default agent', async () => {
  const rev0 = store.personSettings(1).revision
  await expect(service.configurePerson(1, {
    default_model: { profile: 'default', provider: 'fixture', model: 'model-b' },
    default_reasoning_effort: 'low', // model-b only supports medium/high
    expected_revision: rev0,
  })).rejects.toMatchObject({ status: 400 })

  await expect(service.configurePerson(1, {
    default_bot_agent_id: 'missing-agent',
    expected_revision: rev0,
  })).rejects.toMatchObject({ status: 404 })

  // Set default model + effort + agent while viewing an existing BOT (with session_id).
  const bot = await conversations.createPersonConversation(1, 'Existing Bot')
  const saved = await service.configurePerson(1, {
    session_id: bot.id,
    default_model: { profile: 'default', provider: 'fixture', model: 'model-b' },
    default_reasoning_effort: 'medium',
    default_bot_agent_id: AGENT_DOCS.id,
    expected_revision: store.personSettings(1).revision,
  })
  expect(saved.settings.model).toMatchObject({ model: 'model-a' })
  expect(saved.settings.defaultModel).toMatchObject({ model: 'model-b' })
  expect(saved.settings.defaultReasoningEffort).toBe('medium')
  expect(saved.settings.defaultNewBotAgentId).toBe(AGENT_DOCS.id)

  // Removing AGENT_DOCS from agents automatically clears defaultNewBotAgentId.
  const afterRemove = await service.configurePerson(1, {
    agents: [AGENT_CODE],
    expected_revision: saved.revision,
  })
  expect(afterRemove.settings.defaultNewBotAgentId).toBeNull()
  expect(store.personSettings(1).settings.defaultAgentId).toBeNull()

  // Switching default_model to a non-reasoning model clears defaultReasoningEffort automatically.
  const plain = await service.configurePerson(1, {
    default_model: { profile: 'default', provider: 'fixture', model: 'model-plain' },
    expected_revision: afterRemove.revision,
  })
  expect(plain.settings.defaultModel).toMatchObject({ model: 'model-plain' })
  expect(plain.settings.defaultReasoningEffort).toBe('')
  expect(plain.default_reasoning_efforts).toEqual([])

  // Resetting default_model to null reverts new BOTs to Studio global default (model-a).
  const reset = await service.configurePerson(1, {
    default_model: null,
    expected_revision: plain.revision,
  })
  expect(reset.settings.defaultModel).toBeNull()
  expect(reset.default_effective_model).toMatchObject({ model: 'model-a' })

  const nextBot = await conversations.createPersonConversation(1, 'After Reset Bot')
  const nextSnap = await service.personSnapshot(1, nextBot.id)
  expect(nextSnap.settings.model).toMatchObject({ model: 'model-a' })
  expect(nextSnap.inherits_global_model).toBe(true)
})
