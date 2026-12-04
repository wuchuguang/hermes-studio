import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const STUDIO_RUNNER_SOCKET_PATH =
  process.env.HERMES_STUDIO_RUNNER_SOCK?.trim()
  || (process.platform === 'win32'
    ? '\\\\.\\pipe\\hermes-studio-runner'
    : '/tmp/hermes-studio-runner.sock')

export function isStudioRunnerDaemon(): boolean {
  return process.env.HERMES_STUDIO_RUNNER_ROLE === 'daemon'
}

export function isStudioRunnerEnabled(): boolean {
  if (isStudioRunnerDaemon()) return false
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) return false
  const raw = String(process.env.HERMES_STUDIO_RUNNER_ENABLED ?? '1').trim().toLowerCase()
  return raw !== '0' && raw !== 'false' && raw !== 'off'
}

export interface RunnerRpcRequest {
  id: string
  method: string
  params?: Record<string, any>
}

export interface RunnerRpcResponse {
  id: string
  ok: boolean
  result?: any
  error?: string
}

export interface RunnerSessionSnapshot {
  sessionId: string
  kind: 'coding' | 'ekko'
  runId: string
  agentId: string
  model: string
  provider: string
  workspaceDir: string
  nativeSessionId: string
  profile: string
  source: string
  running: boolean
  processing: boolean
  messageCount: number
  lastSeq: number
  mode?: 'scoped' | 'global'
  apiMode?: string
  reasoningEffort?: string
}

export interface RunnerEventPush {
  push: 'event'
  sessionId: string
  seq: number
  event: string
  payload: any
  completed?: boolean
}

export interface RunnerRunsPush {
  push: 'runs'
  runs: RunnerSessionSnapshot[]
}

export type RunnerWireMessage = RunnerRpcResponse | RunnerEventPush | RunnerRunsPush
