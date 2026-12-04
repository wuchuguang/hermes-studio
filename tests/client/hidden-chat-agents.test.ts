import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../packages/client/src/api/client', () => ({
  request: vi.fn(),
}))

import {
  filterVisibleAgentOptions,
  hiddenChatAgentIds,
  isChatAgentHidden,
  singleSelectableAgent,
} from '../../packages/client/src/utils/hidden-chat-agents'

afterEach(() => {
  hiddenChatAgentIds.value = []
})

describe('hidden-chat-agents helpers', () => {
  it('filters out hidden agents including canonical aliases (ekko/claude)', () => {
    hiddenChatAgentIds.value = ['ekko-agent', 'claude-code', 'pi']

    expect(isChatAgentHidden('ekko')).toBe(true)
    expect(isChatAgentHidden('ekko-agent')).toBe(true)
    expect(isChatAgentHidden('claude')).toBe(true)
    expect(isChatAgentHidden('claude-code')).toBe(true)
    expect(isChatAgentHidden('hermes')).toBe(false)

    const workflowOptions = [
      { label: 'Ekko', value: 'ekko-agent' },
      { label: 'Hermes', value: 'hermes' },
      { label: 'Claude', value: 'claude-code' },
      { label: 'Pi', value: 'pi' },
    ]
    expect(filterVisibleAgentOptions(workflowOptions)).toEqual([
      { label: 'Hermes', value: 'hermes' },
    ])

    const groupOptions = [
      { label: 'Ekko', value: 'ekko' },
      { label: 'Hermes', value: 'hermes' },
      { label: 'Claude', value: 'claude' },
    ]
    expect(filterVisibleAgentOptions(groupOptions)).toEqual([
      { label: 'Hermes', value: 'hermes' },
    ])
  })

  it('auto-selects when strictly one selectable option remains', () => {
    expect(singleSelectableAgent([
      { value: 'hermes' },
    ])).toBe('hermes')

    expect(singleSelectableAgent([
      { value: 'hermes', disabled: true },
      { value: 'codex', disabled: false },
    ])).toBe('codex')

    expect(singleSelectableAgent([
      { value: 'hermes' },
      { value: 'codex' },
    ])).toBeNull()

    expect(singleSelectableAgent([
      { value: 'hermes', disabled: true },
    ])).toBeNull()

    expect(singleSelectableAgent([])).toBeNull()
  })

  it('returns the sole visible agent after filtering hidden options', () => {
    hiddenChatAgentIds.value = ['ekko-agent', 'codex']
    const visible = filterVisibleAgentOptions([
      { value: 'ekko-agent' },
      { value: 'hermes' },
      { value: 'codex' },
    ])
    expect(singleSelectableAgent(visible)).toBe('hermes')
  })
})
