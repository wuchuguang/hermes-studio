import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let homeDir = ''

beforeEach(() => {
  vi.resetModules()
  homeDir = mkdtempSync(join(tmpdir(), 'person-shared-memory-'))
})

afterEach(() => {
  vi.restoreAllMocks()
  if (homeDir) rmSync(homeDir, { recursive: true, force: true })
})

it('merges MCP shared memories into personMemories and supports forgetting MCP entries', async () => {
  const mcpRows = [
    {
      id: 42,
      scope: 'project',
      project: 'hermes-studio',
      topic: 'preference',
      agent: 'studio',
      content: 'Prefer concise reports with tables',
      pinned: 1,
      updated_at: '2026-12-04 10:00:00',
      bank: 'hermes-studio/_project',
    },
    {
      id: 7,
      scope: 'global',
      project: null,
      topic: 'convention',
      agent: 'hermes',
      content: 'Always update CHANGELOG.md after edits',
      pinned: 1,
      updated_at: '2026-12-03 10:00:00',
      bank: '_global',
    },
  ]
  const forgotten: Array<{ id: number; bank?: string }> = []
  const updatedUsers: number[] = []

  vi.doMock('../../packages/server/src/modules/studio/public/config', () => ({ getWebUiHome: () => homeDir }))
  vi.doMock('../../packages/server/src/modules/studio/services/person/catalog', () => ({ personUser: () => ({ id: 1 }) }))
  vi.doMock('../../packages/server/src/modules/studio/repositories/person-updates', () => ({
    personUpdated: (userId: number) => { updatedUsers.push(userId) },
  }))
  vi.doMock('../../packages/server/src/modules/studio/services/shared-memory/desk', () => ({
    memoryProject: () => 'hermes-studio',
    listDeskMemories: async () => mcpRows.filter(row => !forgotten.some(f => f.id === row.id && f.bank === row.bank)),
    forgetDeskMemory: async (id: number, bank?: string) => {
      const exists = mcpRows.some(row => row.id === id && row.bank === bank)
      if (!exists) return false
      forgotten.push({ id, bank })
      return true
    },
  }))

  const mod = await import('../../packages/server/src/modules/studio/services/person/memory')
  try {
    const before = await mod.personMemories(1, 'person-main-1', '/tmp/hermes-studio')
    expect(before).toHaveLength(2)
    expect(before[0]).toMatchObject({
      id: 'mcp:hermes-studio/_project:42',
      source: 'mcp',
      bank: 'hermes-studio/_project',
      mcp_id: 42,
      scope: 'project',
      project: 'hermes-studio',
      topic: 'preference',
      agent: 'studio',
      content: 'Prefer concise reports with tables',
    })
    expect(before[1]).toMatchObject({
      id: 'mcp:_global:7',
      source: 'mcp',
      bank: '_global',
      mcp_id: 7,
      scope: 'global',
      topic: 'convention',
    })

    const result = await mod.forgetPersonMemory(1, 'mcp:hermes-studio/_project:42', 1)
    expect(result).toMatchObject({ deletedIds: ['mcp:hermes-studio/_project:42'], bank: 'hermes-studio/_project', mcpId: 42 })
    expect(updatedUsers).toEqual([1])

    const after = await mod.personMemories(1, 'person-main-1', '/tmp/hermes-studio')
    expect(after).toHaveLength(1)
    expect(after[0].id).toBe('mcp:_global:7')
  } finally {
    mod.closePersonMemoryStores()
  }
})
