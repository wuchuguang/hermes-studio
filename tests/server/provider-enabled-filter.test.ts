import { describe, expect, it } from 'vitest'
import {
  applyDisabledProviders,
  normalizeDisabledProviders,
} from '../../packages/server/src/modules/hermes/controllers/models'

const sampleGroups = [
  { provider: 'deepseek', label: 'DeepSeek', base_url: 'https://api.deepseek.com', models: ['deepseek-chat'], api_key: '' },
  { provider: 'custom:magpie', label: 'Magpie', base_url: 'http://127.0.0.1:4100/v1', models: ['auto/glm-5.4'], api_key: '' },
  { provider: 'openai', label: 'OpenAI', base_url: 'https://api.openai.com/v1', models: ['gpt-5'], api_key: '' },
]

describe('provider enable/disable filtering', () => {
  it('normalizes and deduplicates disabled provider IDs', () => {
    expect(normalizeDisabledProviders([' openai ', 'deepseek', 'openai', '', null])).toEqual(['openai', 'deepseek'])
    expect(normalizeDisabledProviders(null)).toEqual([])
  })

  it('hides disabled providers from model selection lists by default', () => {
    const filtered = applyDisabledProviders(sampleGroups, ['openai', 'custom:magpie'])
    expect(filtered.map(group => group.provider)).toEqual(['deepseek'])
    expect(filtered[0].enabled).toBe(true)
  })

  it('keeps disabled providers annotated when includeDisabled is true (for management UI)', () => {
    const annotated = applyDisabledProviders(sampleGroups, ['openai'], { includeDisabled: true })
    expect(annotated.map(group => ({ provider: group.provider, enabled: group.enabled }))).toEqual([
      { provider: 'deepseek', enabled: true },
      { provider: 'custom:magpie', enabled: true },
      { provider: 'openai', enabled: false },
    ])
  })
})
