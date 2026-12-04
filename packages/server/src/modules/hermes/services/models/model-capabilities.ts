import { execFile } from 'child_process'
import { existsSync, readFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { promisify } from 'util'
import { getProfileDir } from '../profiles/profile'

const execFileAsync = promisify(execFile)

export type ModelCapabilityTier = 'high' | 'medium' | 'low'

export interface ModelCapabilityEntry {
  model: string
  tier: ModelCapabilityTier
  best_for: string[]
  internalized: string[]
  missing: string[]
  dispatch_hint: string
  review_hint: string
  rank: Record<string, number>
  source: string
  updated_at: string
}

export interface ImplementedScaffoldEntry {
  name: string
  skill: string
  dispatch_fields: string[]
  checkers: string[]
  self_stage: string
  self_rule: string
  source: string
  updated_at?: string
}

export interface ModelCapabilitiesPayload {
  available: boolean
  path: string
  schema_version: number
  models_fp: string
  updated_at: string
  total: number
  models: ModelCapabilityEntry[]
  scaffolds?: Record<string, ImplementedScaffoldEntry>
  sync_error?: string
}

const TIER_ORDER: Record<ModelCapabilityTier, number> = {
  high: 0,
  medium: 1,
  low: 2,
}

function normalizeTier(value: unknown): ModelCapabilityTier {
  if (value === 'high' || value === 'medium' || value === 'low') return value
  return 'low'
}

function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map(item => String(item ?? '').trim()).filter(Boolean)
}

function normalizeRank(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, number> = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const n = Number(raw)
    if (Number.isFinite(n)) out[key] = Math.round(n)
  }
  return out
}

export function resolveModelCapabilitiesFile(profileName?: string): string {
  const envOverride = (
    process.env.MODEL_CAPABILITIES_PATH || process.env.PI_MODEL_CAPABILITIES_PATH || ''
  ).trim()
  if (envOverride) return envOverride
  const profileDir = getProfileDir(profileName || 'default')
  const candidates = [
    join(profileDir, 'state', 'model_capabilities.json'),
    join(getProfileDir('default'), 'state', 'model_capabilities.json'),
    join(homedir(), '.hermes', 'state', 'model_capabilities.json'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return candidates[0]
}

function resolveSyncScriptPath(profileName?: string): string | null {
  const homeHermes = join(homedir(), '.hermes')
  const candidates = [
    (process.env.MODEL_CAPABILITIES_SYNC_SCRIPT || '').trim(),
    join(getProfileDir(profileName || 'default'), 'plugins', 'hermes-model-capabilities', 'sync_capabilities.py'),
    join(getProfileDir('default'), 'plugins', 'hermes-model-capabilities', 'sync_capabilities.py'),
    join(homeHermes, 'plugins', 'hermes-model-capabilities', 'sync_capabilities.py'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

export function readModelCapabilitiesFromFile(filePath: string): ModelCapabilitiesPayload {
  if (!existsSync(filePath)) {
    return {
      available: false,
      path: filePath,
      schema_version: 1,
      models_fp: '',
      updated_at: '',
      total: 0,
      models: [],
    }
  }
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as Record<string, unknown>
    const rawModels = raw?.models && typeof raw.models === 'object' && !Array.isArray(raw.models)
      ? (raw.models as Record<string, Record<string, unknown>>)
      : {}
    const models: ModelCapabilityEntry[] = Object.entries(rawModels).map(([model, info]) => ({
      model,
      tier: normalizeTier(info?.tier),
      best_for: normalizeStringList(info?.best_for),
      internalized: normalizeStringList(info?.internalized),
      missing: normalizeStringList(info?.missing),
      dispatch_hint: typeof info?.dispatch_hint === 'string' ? info.dispatch_hint : '',
      review_hint: typeof info?.review_hint === 'string' ? info.review_hint : '',
      rank: normalizeRank(info?.rank),
      source: typeof info?.source === 'string' ? info.source : 'rule',
      updated_at: typeof info?.updated_at === 'string' ? info.updated_at : '',
    }))
    models.sort((a, b) => {
      const tierDiff = TIER_ORDER[a.tier] - TIER_ORDER[b.tier]
      if (tierDiff !== 0) return tierDiff
      const codingDiff = (b.rank.coding ?? 0) - (a.rank.coding ?? 0)
      if (codingDiff !== 0) return codingDiff
      return a.model.localeCompare(b.model)
    })
    return {
      available: true,
      path: filePath,
      schema_version: Number(raw?.schema_version) || 1,
      models_fp: typeof raw?.models_fp === 'string' ? raw.models_fp : '',
      updated_at: typeof raw?.updated_at === 'string' ? raw.updated_at : '',
      total: models.length,
      models,
    }
  } catch (err: any) {
    return {
      available: false,
      path: filePath,
      schema_version: 1,
      models_fp: '',
      updated_at: '',
      total: 0,
      models: [],
      sync_error: err?.message || 'Failed to parse model_capabilities.json',
    }
  }
}

function normalizeScaffolds(raw: unknown): Record<string, ImplementedScaffoldEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, ImplementedScaffoldEntry> = {}
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const name = key.trim()
    if (!name || !val || typeof val !== 'object' || Array.isArray(val)) continue
    const rec = val as Record<string, unknown>
    out[name] = {
      name,
      skill: typeof rec.skill === 'string' ? rec.skill : '',
      dispatch_fields: normalizeStringList(rec.dispatch_fields),
      checkers: normalizeStringList(rec.checkers),
      self_stage: typeof rec.self_stage === 'string' ? rec.self_stage : 'before_finish',
      self_rule: typeof rec.self_rule === 'string' ? rec.self_rule : '',
      source: typeof rec.source === 'string' ? rec.source : 'builtin',
      updated_at: typeof rec.updated_at === 'string' ? rec.updated_at : '',
    }
  }
  return out
}

function readCustomScaffoldsFallback(profileName?: string): Record<string, ImplementedScaffoldEntry> {
  const candidates = [
    (process.env.MODEL_CAPABILITIES_SCAFFOLDS_PATH || '').trim(),
    join(getProfileDir(profileName || 'default'), 'state', 'capability_scaffolds.json'),
    join(getProfileDir('default'), 'state', 'capability_scaffolds.json'),
    join(homedir(), '.hermes', 'state', 'capability_scaffolds.json'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    try {
      const parsed = JSON.parse(readFileSync(candidate, 'utf-8')) as Record<string, unknown>
      return normalizeScaffolds(parsed?.scaffolds)
    } catch {
      return {}
    }
  }
  return {}
}

export async function readImplementedScaffolds(profileName?: string): Promise<Record<string, ImplementedScaffoldEntry>> {
  const scriptPath = resolveSyncScriptPath(profileName)
  if (!scriptPath) return readCustomScaffoldsFallback(profileName)
  const pythonBin = (process.env.HERMES_PYTHON || process.env.HERMES_PI_PYTHON || 'python3').trim() || 'python3'
  const profileDir = getProfileDir(profileName || 'default')
  try {
    const { stdout } = await execFileAsync(pythonBin, [scriptPath, 'scaffolds', '--json'], {
      timeout: 5_000,
      env: {
        ...process.env,
        HERMES_HOME: profileDir,
      },
    })
    const parsed = JSON.parse(stdout || '{}') as Record<string, unknown>
    return normalizeScaffolds(parsed?.scaffolds)
  } catch {
    return readCustomScaffoldsFallback(profileName)
  }
}

export async function getModelCapabilities(profileName?: string): Promise<ModelCapabilitiesPayload> {
  const payload = readModelCapabilitiesFromFile(resolveModelCapabilitiesFile(profileName))
  const scaffolds = await readImplementedScaffolds(profileName)
  return { ...payload, scaffolds }
}

export async function refreshModelCapabilities(profileName?: string): Promise<ModelCapabilitiesPayload> {
  const scriptPath = resolveSyncScriptPath(profileName)
  const filePath = resolveModelCapabilitiesFile(profileName)
  if (!scriptPath) {
    return {
      ...readModelCapabilitiesFromFile(filePath),
      scaffolds: await readImplementedScaffolds(profileName),
      sync_error: 'hermes-model-capabilities/sync_capabilities.py not found',
    }
  }
  const pythonBin = (process.env.HERMES_PYTHON || process.env.HERMES_PI_PYTHON || 'python3').trim() || 'python3'
  const profileDir = getProfileDir(profileName || 'default')
  try {
    await execFileAsync(pythonBin, [scriptPath, 'sync', '--json'], {
      timeout: 15_000,
      env: {
        ...process.env,
        HERMES_HOME: profileDir,
      },
    })
    return {
      ...readModelCapabilitiesFromFile(resolveModelCapabilitiesFile(profileName)),
      scaffolds: await readImplementedScaffolds(profileName),
    }
  } catch (err: any) {
    const stderr = typeof err?.stderr === 'string' ? err.stderr.trim() : ''
    return {
      ...readModelCapabilitiesFromFile(resolveModelCapabilitiesFile(profileName)),
      scaffolds: await readImplementedScaffolds(profileName),
      sync_error: stderr || err?.message || 'Model capability sync failed',
    }
  }
}
