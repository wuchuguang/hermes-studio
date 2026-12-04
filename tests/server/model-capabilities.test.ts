import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { readImplementedScaffolds, readModelCapabilitiesFromFile } from '../../packages/server/src/modules/hermes/services/models/model-capabilities'

describe('model-capabilities service', () => {
  it('returns available=false when file does not exist', () => {
    const res = readModelCapabilitiesFromFile(join(tmpdir(), `missing-cap-${Date.now()}.json`))
    expect(res.available).toBe(false)
    expect(res.total).toBe(0)
    expect(res.models).toEqual([])
  })

  it('parses and sorts models by tier then coding rank', () => {
    const dir = mkdtempSync(join(tmpdir(), 'model-cap-test-'))
    try {
      const file = join(dir, 'model_capabilities.json')
      writeFileSync(file, JSON.stringify({
        schema_version: 1,
        models_fp: 'abc123',
        updated_at: '2026-12-04T03:00:00+00:00',
        models: {
          'zhipu/glm-5.3-flash': {
            tier: 'low',
            best_for: ['light'],
            internalized: ['fast_patch'],
            missing: ['self_verify'],
            dispatch_hint: 'light only',
            review_hint: 'check tests',
            rank: { coding: 58, light: 80, chinese: 76, longctx: 60 },
            source: 'rule',
            updated_at: '2026-12-04T03:00:00+00:00',
          },
          'auto/deepseek-v4-pro': {
            tier: 'high',
            best_for: ['coding', 'longctx'],
            internalized: ['task_decomposition', 'tool_call'],
            missing: ['over_engineering_guard'],
            dispatch_hint: 'give clear goal',
            review_hint: 'watch scope',
            rank: { coding: 96, light: 64, chinese: 86, longctx: 90 },
            source: 'rule',
            updated_at: '2026-12-04T03:00:00+00:00',
          },
          'auto/glm-5.4': {
            tier: 'medium',
            best_for: ['chinese', 'coding'],
            internalized: ['chinese_nuance'],
            missing: ['self_verify'],
            dispatch_hint: 'lock files',
            review_hint: 'check diff',
            rank: { coding: 86, light: 86, chinese: 96, longctx: 84 },
            source: 'rule',
            updated_at: '2026-12-04T03:00:00+00:00',
          },
        },
      }))

      const res = readModelCapabilitiesFromFile(file)
      expect(res.available).toBe(true)
      expect(res.total).toBe(3)
      expect(res.models_fp).toBe('abc123')
      expect(res.models.map(m => m.model)).toEqual([
        'auto/deepseek-v4-pro',
        'auto/glm-5.4',
        'zhipu/glm-5.3-flash',
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('loads implemented scaffolds from custom scaffolds fallback when sync script is absent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'model-cap-scaffolds-'))
    const prevScript = process.env.MODEL_CAPABILITIES_SYNC_SCRIPT
    const prevScaffolds = process.env.MODEL_CAPABILITIES_SCAFFOLDS_PATH
    try {
      const scaffoldsFile = join(dir, 'capability_scaffolds.json')
      writeFileSync(scaffoldsFile, JSON.stringify({
        schema_version: 1,
        scaffolds: {
          over_engineering_guard: {
            skill: 'code-review-and-quality',
            dispatch_fields: [],
            checkers: ['diff_bloat'],
            self_stage: 'before_finish',
            self_rule: 'Keep diffs minimal.',
            source: 'custom',
          },
        },
      }))
      process.env.MODEL_CAPABILITIES_SYNC_SCRIPT = join(dir, 'nonexistent.py')
      process.env.MODEL_CAPABILITIES_SCAFFOLDS_PATH = scaffoldsFile

      const scaffolds = await readImplementedScaffolds('default')
      expect(scaffolds.over_engineering_guard).toBeDefined()
      expect(scaffolds.over_engineering_guard.source).toBe('custom')
      expect(scaffolds.over_engineering_guard.checkers).toEqual(['diff_bloat'])
    } finally {
      if (prevScript === undefined) delete process.env.MODEL_CAPABILITIES_SYNC_SCRIPT
      else process.env.MODEL_CAPABILITIES_SYNC_SCRIPT = prevScript
      if (prevScaffolds === undefined) delete process.env.MODEL_CAPABILITIES_SCAFFOLDS_PATH
      else process.env.MODEL_CAPABILITIES_SCAFFOLDS_PATH = prevScaffolds
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
