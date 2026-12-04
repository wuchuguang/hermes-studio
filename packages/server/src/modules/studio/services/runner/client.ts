import net from 'node:net'
import { randomUUID } from 'node:crypto'
import { logger } from '../../public/logging'
import {
  STUDIO_RUNNER_SOCKET_PATH,
  isStudioRunnerEnabled,
  type RunnerEventPush,
  type RunnerRpcRequest,
  type RunnerRpcResponse,
  type RunnerSessionSnapshot,
  type RunnerWireMessage,
} from './protocol'

interface PendingCall {
  resolve: (value: any) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export type RunnerEventListener = (frame: RunnerEventPush) => void
export type RunnerConnectListener = (runs: RunnerSessionSnapshot[]) => void

class StudioRunnerClient {
  private socket: net.Socket | null = null
  private connected = false
  private closed = false
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectDelayMs = 500
  private readBuffer = ''
  private pending = new Map<string, PendingCall>()
  private sessionsCache = new Map<string, RunnerSessionSnapshot>()
  private lastSeqBySession = new Map<string, number>()
  private eventListeners = new Set<RunnerEventListener>()
  private connectListeners = new Set<RunnerConnectListener>()

  isConnected(): boolean {
    return this.connected && this.socket !== null && !this.socket.destroyed
  }

  getCachedRun(sessionId: string): RunnerSessionSnapshot | null {
    return this.sessionsCache.get(sessionId) || null
  }

  listCachedRuns(): RunnerSessionSnapshot[] {
    return [...this.sessionsCache.values()]
  }

  setCachedRun(snapshot: RunnerSessionSnapshot): void {
    this.sessionsCache.set(snapshot.sessionId, snapshot)
  }

  deleteCachedRun(sessionId: string): void {
    this.sessionsCache.delete(sessionId)
  }

  onEvent(listener: RunnerEventListener): () => void {
    this.eventListeners.add(listener)
    return () => this.eventListeners.delete(listener)
  }

  onConnected(listener: RunnerConnectListener): () => void {
    this.connectListeners.add(listener)
    return () => this.connectListeners.delete(listener)
  }

  connect(): Promise<boolean> {
    if (!isStudioRunnerEnabled()) return Promise.resolve(false)
    this.closed = false
    if (this.isConnected()) return Promise.resolve(true)
    return new Promise(resolve => {
      let settled = false
      const finish = (ok: boolean) => {
        if (settled) return
        settled = true
        resolve(ok)
      }
      this.openSocket(finish)
      setTimeout(() => finish(false), 1500)
    })
  }

  disconnect(): void {
    this.closed = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.connected = false
    if (this.socket) {
      try {
        this.socket.destroy()
      } catch {}
      this.socket = null
    }
    for (const [, call] of this.pending) {
      clearTimeout(call.timer)
      call.reject(new Error('Studio runner client disconnected'))
    }
    this.pending.clear()
  }

  fire(method: string, params?: Record<string, any>): void {
    if (!this.isConnected()) return
    const req: RunnerRpcRequest = { id: randomUUID(), method, params }
    try {
      this.socket!.write(`${JSON.stringify(req)}\n`)
    } catch (err) {
      logger.warn({ err, method }, '[studio-runner-client] fire failed')
    }
  }

  call<T = any>(method: string, params?: Record<string, any>, timeoutMs = 30000): Promise<T> {
    if (!this.isConnected()) {
      return Promise.reject(new Error('Studio runner is not connected'))
    }
    const id = randomUUID()
    const req: RunnerRpcRequest = { id, method, params }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Studio runner RPC timeout: ${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.socket!.write(`${JSON.stringify(req)}\n`)
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private openSocket(onFirstResult?: (ok: boolean) => void): void {
    if (this.closed) return
    if (this.socket) {
      try { this.socket.destroy() } catch {}
      this.socket = null
    }
    const sock = net.createConnection(STUDIO_RUNNER_SOCKET_PATH)
    this.socket = sock
    this.readBuffer = ''

    sock.on('connect', () => {
      if (this.socket !== sock) return
      this.connected = true
      this.reconnectDelayMs = 500
      logger.info({ socketPath: STUDIO_RUNNER_SOCKET_PATH }, '[studio-runner-client] connected to studio-runner')
      onFirstResult?.(true)
      void this.syncOnConnect()
    })

    sock.on('data', chunk => {
      this.readBuffer += chunk.toString('utf8')
      let newlineIdx = this.readBuffer.indexOf('\n')
      while (newlineIdx >= 0) {
        const line = this.readBuffer.slice(0, newlineIdx).trim()
        this.readBuffer = this.readBuffer.slice(newlineIdx + 1)
        if (line) this.handleLine(line)
        newlineIdx = this.readBuffer.indexOf('\n')
      }
    })

    sock.on('error', err => {
      if (!this.connected) {
        logger.debug({ err: err.message }, '[studio-runner-client] runner not reachable yet')
      } else {
        logger.warn({ err: err.message }, '[studio-runner-client] socket error')
      }
      onFirstResult?.(false)
    })

    sock.on('close', () => {
      const wasConnected = this.connected
      if (this.socket === sock) {
        this.socket = null
        this.connected = false
      }
      for (const [, call] of this.pending) {
        clearTimeout(call.timer)
        call.reject(new Error('Studio runner connection closed'))
      }
      this.pending.clear()
      if (wasConnected && !this.closed) {
        logger.warn('[studio-runner-client] disconnected from studio-runner; will reconnect')
      }
      onFirstResult?.(false)
      this.scheduleReconnect()
    })
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer || !isStudioRunnerEnabled()) return
    const delay = this.reconnectDelayMs
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 1.5, 4000)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.openSocket()
    }, delay)
    this.reconnectTimer.unref?.()
  }

  private async syncOnConnect(): Promise<void> {
    try {
      const res = await this.call<{ runs: RunnerSessionSnapshot[] }>('runner.listActiveRuns', {}, 5000)
      const runs = Array.isArray(res?.runs) ? res.runs : []
      this.sessionsCache.clear()
      for (const run of runs) this.sessionsCache.set(run.sessionId, run)
      for (const listener of this.connectListeners) {
        try { listener(runs) } catch (err) { logger.warn(err, '[studio-runner-client] connect listener failed') }
      }
      for (const run of runs) {
        const afterSeq = this.lastSeqBySession.get(run.sessionId) ?? 0
        if (run.lastSeq > afterSeq) {
          const replay = await this.call<{ events: RunnerEventPush[] }>('runner.replay', {
            sessionId: run.sessionId,
            afterSeq,
          }, 5000).catch(() => ({ events: [] }))
          for (const frame of replay.events || []) {
            this.dispatchEventFrame(frame)
          }
        }
      }
    } catch (err) {
      logger.warn({ err }, '[studio-runner-client] failed to sync active runs on connect')
    }
  }

  private handleLine(line: string): void {
    let msg: RunnerWireMessage
    try {
      msg = JSON.parse(line) as RunnerWireMessage
    } catch {
      return
    }
    if ('push' in msg) {
      if (msg.push === 'runs') {
        this.sessionsCache.clear()
        for (const run of msg.runs || []) this.sessionsCache.set(run.sessionId, run)
        return
      }
      if (msg.push === 'event') {
        this.dispatchEventFrame(msg)
        return
      }
      return
    }
    const resp = msg as RunnerRpcResponse
    const pending = this.pending.get(resp.id)
    if (!pending) return
    this.pending.delete(resp.id)
    clearTimeout(pending.timer)
    if (resp.ok) pending.resolve(resp.result)
    else pending.reject(new Error(resp.error || 'Studio runner RPC failed'))
  }

  private dispatchEventFrame(frame: RunnerEventPush): void {
    const prev = this.lastSeqBySession.get(frame.sessionId) ?? 0
    if (frame.seq <= prev) return
    this.lastSeqBySession.set(frame.sessionId, frame.seq)
    for (const listener of this.eventListeners) {
      try { listener(frame) } catch (err) { logger.warn(err, '[studio-runner-client] event listener failed') }
    }
  }
}

export const studioRunnerClient = new StudioRunnerClient()
