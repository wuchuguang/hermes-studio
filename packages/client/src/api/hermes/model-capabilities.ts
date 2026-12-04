import { request } from '../client'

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

export function fetchModelCapabilities(): Promise<ModelCapabilitiesPayload> {
  return request<ModelCapabilitiesPayload>('/api/hermes/model-capabilities')
}

export function refreshModelCapabilities(): Promise<ModelCapabilitiesPayload> {
  return request<ModelCapabilitiesPayload>('/api/hermes/model-capabilities/refresh', {
    method: 'POST',
  })
}
