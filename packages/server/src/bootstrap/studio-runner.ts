process.env.HERMES_STUDIO_RUNNER_ROLE = 'daemon'

import net from 'node:net'
import { existsSync, rmSync } from 'node:fs'
import './chat-agent-runtime-adapter'
import './skill-files-adapter'
import { initAllStores } from '../modules/studio/infrastructure/database/init'
import { closeDb } from '../modules/studio/infrastructure/database'
import { logger } from '../modules/studio/public/logging'
import { setChatRunServer } from '../modules/studio/public/chat-run'
import {
  STUDIO_RUNNER_SOCKET_PATH,
  type RunnerEventPush,
  type RunnerRpcRequest,
  type RunnerRpcResponse,
  type RunnerRunsPush,
  type RunnerSessionSnapshot,
} from '../modules/studio/public/runner'
import { codingAgentRunManager, type CodingAgentRunLaunch } from '../modules/coding-agents/services/runtime/run-manager'
import { closeGlobalEkkoAgent, getGlobalEkkoAgent } from '../modules/ekko/services/manager'
import { setupGlobalEkkoAgent } from './ekko'
import { handleEkkoAgentRun } from '../modules/studio/services/chat-run/handle-ekko-agent-run'
import { withProviderAccount } from '../modules/studio/public/provider-account'
import { getSession } from '../modules/studio/public/sessions'
import type { SessionState } from '../modules/studio/contracts/runs/session'

const MAX_BUFFER_EVENTS_PER_SESSION = 600
const startedAt = Date.now()
const clients = new Set<net.Socket>()
const sessionBuffers = new Map<string, RunnerEventPush[]>()
const sessionSeq = new Map<string, number>()
const sessionChains = new Map<string, Promise<unknown>>()
const ekkoActiveRuns = new Map<string, {
  runId: string
  profile: string
  source: string
  model: string
  provider: string
  workspaceDir: string
  state: SessionState
  abortController: AbortController
}>()
const ekkoSessionMap = new Map<string, SessionState>()

function nextSeq(sessionId: string): number {
  const seq = (sessionSeq.get(sessionId) ?? 0) + 1
  sessionSeq.set(sessionId, seq)
  return seq
}

function broadcast(frame: RunnerEventPush | RunnerRunsPush): void {
  const line = `${JSON.stringify(frame)}\n`
  for (const client of clients) {
    if (client.destroyed) {
      clients.delete(client)
      continue
    }
    try {
      client.write(line)
    } catch {
      clients.delete(client)
    }
  }
}

function recordAndPushEvent(sessionId: string, event: string, payload: any, completed = false): void {
  const frame: RunnerEventPush = {
    push: 'event',
    sessionId,
    seq: nextSeq(sessionId),
    event,
    payload,
    ...(completed ? { completed: true } : {}),
  }
  let buf = sessionBuffers.get(sessionId)
  if (!buf) {
    buf = []
    sessionBuffers.set(sessionId, buf)
  }
  buf.push(frame)
  if (buf.length > MAX_BUFFER_EVENTS_PER_SESSION) {
    buf.splice(0, buf.length - MAX_BUFFER_EVENTS_PER_SESSION)
  }
  broadcast(frame)
  if (event === 'run.started' || event === 'run.completed' || event === 'run.failed' || event === 'abort.completed' || completed) {
    broadcastRunsSnapshot()
  }
}

function listAllSnapshots(): RunnerSessionSnapshot[] {
  const out: RunnerSessionSnapshot[] = []
  for (const snap of codingAgentRunManager.listActiveSnapshots()) {
    out.push({
      ...snap,
      kind: 'coding',
      lastSeq: sessionSeq.get(snap.sessionId) ?? 0,
    })
  }
  for (const [sessionId, info] of ekkoActiveRuns.entries()) {
    out.push({
      sessionId,
      kind: 'ekko',
      runId: info.runId,
      agentId: 'ekko-agent',
      model: info.model,
      provider: info.provider,
      workspaceDir: info.workspaceDir,
      nativeSessionId: '',
      profile: info.profile,
      source: info.source,
      running: true,
      processing: true,
      messageCount: info.state.messages.length,
      lastSeq: sessionSeq.get(sessionId) ?? 0,
    })
  }
  return out
}

function broadcastRunsSnapshot(): void {
  broadcast({ push: 'runs', runs: listAllSnapshots() })
}

function enqueueForSession<T>(sessionId: string, fn: () => Promise<T> | T): Promise<T> {
  const prev = sessionChains.get(sessionId) || Promise.resolve()
  const next = prev.then(() => fn(), () => fn())
  const settled = next.then(() => {}, () => {})
  sessionChains.set(sessionId, settled)
  void settled.then(() => {
    if (sessionChains.get(sessionId) === settled) sessionChains.delete(sessionId)
  })
  return next
}

function createRunnerChatBridge() {
  return {
    emitExternalEvent(sessionId: string, event: string, payload: any) {
      recordAndPushEvent(sessionId, event, payload, false)
    },
    markExternalRunCompleted(sessionId: string, event: string) {
      recordAndPushEvent(sessionId, event, { event, session_id: sessionId }, true)
    },
  }
}

function createRunnerEkkoNamespace(sessionId: string) {
  return {
    to: (_room: string) => ({
      emit: (event: string, payload: any) => {
        recordAndPushEvent(sessionId, event, payload, event === 'run.completed' || event === 'run.failed' || event === 'abort.completed')
      },
    }),
  } as any
}

function createRunnerEkkoSocket(sessionId: string, userId?: number) {
  return {
    id: `runner-ekko-${sessionId}`,
    connected: true,
    data: userId ? { user: { id: userId } } : {},
    join: () => {},
    emit: (event: string, payload: any) => {
      recordAndPushEvent(sessionId, event, payload, event === 'run.completed' || event === 'run.failed' || event === 'abort.completed')
    },
    to: (_room: string) => ({
      emit: (event: string, payload: any) => {
        recordAndPushEvent(sessionId, event, payload, event === 'run.completed' || event === 'run.failed' || event === 'abort.completed')
      },
    }),
  } as any
}

async function handleRpc(req: RunnerRpcRequest): Promise<any> {
  const params = req.params || {}
  switch (req.method) {
    case 'runner.ping': {
      const snaps = listAllSnapshots()
      return {
        pid: process.pid,
        uptimeMs: Date.now() - startedAt,
        activeCodingRuns: snaps.filter(s => s.kind === 'coding').length,
        activeEkkoRuns: snaps.filter(s => s.kind === 'ekko').length,
      }
    }
    case 'runner.listActiveRuns':
      return { runs: listAllSnapshots() }

    case 'runner.replay': {
      const sessionId = String(params.sessionId || '')
      const afterSeq = Number(params.afterSeq || 0)
      const events = (sessionBuffers.get(sessionId) || []).filter(e => e.seq > afterSeq)
      return { events }
    }

    case 'coding.start': {
      const launch = params.launch as CodingAgentRunLaunch
      return enqueueForSession(launch.sessionId, () => {
        const res = codingAgentRunManager.start(launch)
        broadcastRunsSnapshot()
        return res
      })
    }

    case 'coding.send': {
      const sessionId = String(params.sessionId || '')
      return enqueueForSession(sessionId, () => {
        const res = codingAgentRunManager.send(sessionId, params.input, params.options)
        broadcastRunsSnapshot()
        return res
      })
    }

    case 'coding.stop': {
      const sessionId = String(params.sessionId || '')
      return enqueueForSession(sessionId, () => {
        const res = codingAgentRunManager.stop(sessionId, params.options)
        broadcastRunsSnapshot()
        return { stopped: res }
      })
    }

    case 'coding.resolveApproval':
      return codingAgentRunManager.resolveApproval(
        String(params.sessionId || ''),
        String(params.approvalId || ''),
        String(params.choice || 'deny'),
      )

    case 'coding.resolveClarification':
      return codingAgentRunManager.resolveClarification(
        String(params.sessionId || ''),
        String(params.clarifyId || ''),
        String(params.response || ''),
      )

    case 'coding.interruptForQueueInsertion':
      return codingAgentRunManager.interruptForQueueInsertion(
        String(params.sessionId || ''),
        String(params.runId || ''),
        params.options,
      )

    case 'coding.compact':
      return codingAgentRunManager.compact(String(params.sessionId || ''), params.instructions)

    case 'coding.getPiSessionState':
      return codingAgentRunManager.getPiSessionState(String(params.sessionId || ''))

    case 'coding.getPiSessionStats':
      return codingAgentRunManager.getPiSessionStats(String(params.sessionId || ''))

    case 'coding.waitForSessionExit':
      await codingAgentRunManager.waitForSessionExit(String(params.sessionId || ''))
      return { ok: true }

    case 'coding.handleResponseEvent':
      return { handled: codingAgentRunManager.handleResponseEvent(params.agentSessionId, params.event) }

    case 'coding.handleProxyUsageEvent':
      return {
        handled: codingAgentRunManager.handleProxyUsageEvent(
          params.agentSessionId,
          params.event,
          params.apiDuration,
          params.baseUrl,
        ),
      }

    case 'coding.invalidateAgent': {
      const agentId = typeof params.agentId === 'string' ? params.agentId : undefined
      const profile = typeof params.profile === 'string' ? params.profile : undefined
      const count = codingAgentRunManager.invalidateMatching(launch => (
        (!agentId || launch.agentId === agentId) && (!profile || launch.profile === profile)
      ))
      broadcastRunsSnapshot()
      return { count }
    }

    case 'ekko.run': {
      const sessionId = String(params.data?.session_id || '')
      const profile = String(params.profile || 'default')
      const userId = Number(params.userId) > 0
        ? Number(params.userId)
        : Number(getSession(sessionId)?.studio_user_id) || undefined
      const abortController = new AbortController()
      let state = ekkoSessionMap.get(sessionId)
      if (!state) {
        state = { messages: [], isWorking: true, events: [], queue: [], profile, source: params.source || 'builtin_agent' }
        ekkoSessionMap.set(sessionId, state)
      }
      state.isWorking = true
      state.abortController = abortController
      state.profile = profile
      state.source = params.source || 'builtin_agent'
      const runId = String(params.data?.queue_id || `ekko_${Date.now().toString(36)}`)
      ekkoActiveRuns.set(sessionId, {
        runId,
        profile,
        source: String(params.source || 'builtin_agent'),
        model: String(params.data?.model || ''),
        provider: String(params.data?.provider || ''),
        workspaceDir: String(params.data?.workspace || ''),
        state,
        abortController,
      })
      broadcastRunsSnapshot()

      const runFn = async () => {
        const nsp = createRunnerEkkoNamespace(sessionId)
        const socket = createRunnerEkkoSocket(sessionId, userId)
        try {
          await handleEkkoAgentRun(
            nsp,
            socket,
            params.data,
            profile,
            ekkoSessionMap,
            () => false,
            Boolean(params.skipUserMessage),
            params.backgroundContinuationContext,
          )
        } finally {
          ekkoActiveRuns.delete(sessionId)
          state!.isWorking = false
          state!.abortController = undefined
          broadcastRunsSnapshot()
        }
      }

      void (userId ? withProviderAccount(userId, runFn, profile) : runFn()).catch(err => {
        logger.warn({ err, sessionId }, '[studio-runner] ekko.run failed')
        recordAndPushEvent(sessionId, 'run.failed', {
          event: 'run.failed',
          session_id: sessionId,
          queue_id: params.data?.queue_id,
          error: err instanceof Error ? err.message : String(err),
        }, true)
      })
      return { accepted: true, runId }
    }

    case 'ekko.abort': {
      const sessionId = String(params.sessionId || '')
      const active = ekkoActiveRuns.get(sessionId)
      if (active) {
        active.abortController.abort()
        return { aborted: true }
      }
      return { aborted: false }
    }

    case 'ekko.requestBoundaryInterrupt': {
      const sessionId = String(params.sessionId || '')
      const expectedRunId = String(params.expectedRunId || '')
      const profile = String(params.profile || 'default')
      const active = ekkoActiveRuns.get(sessionId)
      if (active?.state.ekkoBoundaryInterrupt) {
        return active.state.ekkoBoundaryInterrupt(expectedRunId)
      }
      return getGlobalEkkoAgent(profile).requestBoundaryInterrupt({ sessionId, expectedRunId })
    }

    case 'ekko.abortBackgroundTasks': {
      const profile = String(params.profile || 'default')
      const count = await getGlobalEkkoAgent(profile).abortBackgroundTasks(params.sessionId)
      return { count }
    }

    default:
      throw new Error(`Unknown studio-runner RPC method: ${req.method}`)
  }
}

async function main() {
  console.log('[studio-runner] starting persistent runner daemon...')
  initAllStores()
  try {
    setupGlobalEkkoAgent()
    console.log('[studio-runner] ekko-agent initialized')
  } catch (err) {
    logger.error(err, '[studio-runner] ekko-agent init failed; continuing with coding agents only')
  }

  setChatRunServer(createRunnerChatBridge() as any)

  if (process.platform !== 'win32' && existsSync(STUDIO_RUNNER_SOCKET_PATH)) {
    try { rmSync(STUDIO_RUNNER_SOCKET_PATH, { force: true }) } catch {}
  }

  const server = net.createServer(socket => {
    clients.add(socket)
    let buf = ''
    try {
      socket.write(`${JSON.stringify({ push: 'runs', runs: listAllSnapshots() })}\n`)
    } catch {}

    socket.on('data', chunk => {
      buf += chunk.toString('utf8')
      let nl = buf.indexOf('\n')
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (line) {
          let req: RunnerRpcRequest | null = null
          try { req = JSON.parse(line) as RunnerRpcRequest } catch {}
          if (req?.id && req.method) {
            const currentReq = req
            void handleRpc(currentReq)
              .then(result => {
                const resp: RunnerRpcResponse = { id: currentReq.id, ok: true, result }
                if (!socket.destroyed) socket.write(`${JSON.stringify(resp)}\n`)
              })
              .catch(err => {
                const resp: RunnerRpcResponse = {
                  id: currentReq.id,
                  ok: false,
                  error: err instanceof Error ? err.message : String(err),
                }
                if (!socket.destroyed) socket.write(`${JSON.stringify(resp)}\n`)
              })
          }
        }
        nl = buf.indexOf('\n')
      }
    })

    socket.on('close', () => { clients.delete(socket) })
    socket.on('error', () => { clients.delete(socket) })
  })

  server.listen(STUDIO_RUNNER_SOCKET_PATH, () => {
    logger.info({ socketPath: STUDIO_RUNNER_SOCKET_PATH, pid: process.pid }, '[studio-runner] listening')
    console.log(`[studio-runner] ready at ${STUDIO_RUNNER_SOCKET_PATH} (pid=${process.pid})`)
  })

  let shuttingDown = false
  const shutdown = (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    logger.info({ signal }, '[studio-runner] shutting down')
    console.log(`[studio-runner] received ${signal}, shutting down...`)
    for (const active of ekkoActiveRuns.values()) {
      try { active.abortController.abort() } catch {}
    }
    try { codingAgentRunManager.shutdown() } catch {}
    try { closeGlobalEkkoAgent() } catch {}
    try { server.close() } catch {}
    if (process.platform !== 'win32' && existsSync(STUDIO_RUNNER_SOCKET_PATH)) {
      try { rmSync(STUDIO_RUNNER_SOCKET_PATH, { force: true }) } catch {}
    }
    try { closeDb() } catch {}
    process.exit(0)
  }

  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}

void main()
