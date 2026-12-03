import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { logger } from '../../../studio/public/logging'
import { AgentBridgeClient } from './client'

/**
 * Agent Bridge 的「空闲时回收」。
 *
 * Bridge 进程跨 Studio 重启存活，里面是正在运行的 Hermes 会话；任何需要重建它的操作
 * （Bridge 代码升级、重启网关后刷新画像运行时）都不能直接动手，否则会话当场中断。
 * 这里统一成：有活在跑就先记账，等空闲了再回收；本来就空闲则立即回收。
 */
export interface HermesWorkSnapshot {
  /** 正在运行的 Hermes 会话数。 */
  runs: number
  /** 尚未结束或尚未回传结果的后台任务数。 */
  background: number
  /** 后台任务状态还没恢复完，暂时无法判断是否空闲。 */
  unknown?: boolean
}

export interface BridgeRecycleManager {
  endpoint: string
  stop(): Promise<void>
  start(): Promise<void>
}

export interface ProfileRecycleResult {
  /** true：画像还有工作在进行，已登记为空闲后回收。 */
  deferred: boolean
  runs: number
  background: number
}

type WorkProbe = (profile?: string) => HermesWorkSnapshot

const CHECK_INTERVAL_MS = 15_000

/** 与 bridge_broker.py 的 _bridge_code_fingerprint 算法一致：按文件名排序，逐个累加「文件名 + 内容」。 */
export function bridgeCodeFingerprint(pythonDir: string): string {
  const digest = createHash('sha256')
  const names = readdirSync(pythonDir).filter(name => name.endsWith('.py')).sort()
  for (const name of names) {
    digest.update(name)
    digest.update('\0')
    digest.update(readFileSync(join(pythonDir, name)))
    digest.update('\0')
  }
  return digest.digest('hex')
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.stack || err.message : String(err)
}

export class BridgeRecycler {
  private manager?: BridgeRecycleManager
  private probe?: WorkProbe
  private staleBroker = false
  private expectedFingerprint = ''
  private readonly pendingProfiles = new Set<string>()
  private timer?: NodeJS.Timeout
  private ticking = false

  /** 由 bootstrap 注入：Studio 侧掌握的 Hermes 工作情况（运行中的会话、后台任务）。 */
  setWorkProbe(probe: WorkProbe): void {
    this.probe = probe
  }

  private client(timeoutMs = 3000): AgentBridgeClient {
    return new AgentBridgeClient({ endpoint: this.manager?.endpoint, connectRetryMs: 0, timeoutMs })
  }

  /** 画像（不传则整个 Bridge）当前的工作量：Bridge 自己报告的运行数与 Studio 侧记录取较大值。 */
  private async workload(profile?: string): Promise<HermesWorkSnapshot> {
    const known = this.probe?.(profile) || { runs: 0, background: 0 }
    const ping = await this.client().ping() as Record<string, any>
    const brokerRuns = profile
      ? Number(ping.running_sessions_by_profile?.[profile] || 0)
      : Number(ping.running_sessions || 0)
    return { ...known, runs: Math.max(known.runs, brokerRuns) }
  }

  /**
   * Studio 启动并接管 Bridge 后调用。存活下来的 Bridge 还在跑旧代码时登记为待回收：
   * 空闲则马上换新，否则等它手上的会话跑完。
   */
  async checkCodeVersion(manager: BridgeRecycleManager, pythonDir: string): Promise<void> {
    this.manager = manager
    let expected: string
    try {
      expected = bridgeCodeFingerprint(pythonDir)
    } catch (err) {
      logger.warn('[agent-bridge] 计算 Bridge 代码指纹失败，目录 %s，跳过版本比对，原因: %s', pythonDir, errorText(err))
      return
    }
    let actual = ''
    try {
      const ping = await this.client().ping() as Record<string, any>
      actual = typeof ping.code_fingerprint === 'string' ? ping.code_fingerprint : ''
    } catch (err) {
      logger.warn('[agent-bridge] 读取运行中 Bridge 的代码指纹失败，端点 %s，跳过版本比对，原因: %s', manager.endpoint, errorText(err))
      return
    }
    if (actual === expected) return
    this.expectedFingerprint = expected
    this.staleBroker = true
    logger.info(
      '[agent-bridge] 运行中的 Bridge 代码版本与当前 Studio 不一致（运行中 %s，当前 %s），端点 %s；空闲后自动重启 Bridge 以加载新代码',
      actual ? actual.slice(0, 12) : '无指纹的旧版本', expected.slice(0, 12), manager.endpoint,
    )
    await this.tick()
    this.schedule()
  }

  /**
   * 回收某个画像的 Bridge 运行时（销毁它的会话与工作进程，下次使用时按最新配置重建）。
   * 画像有工作在进行时不动它，登记为空闲后回收。
   */
  async requestProfileRecycle(profile: string): Promise<ProfileRecycleResult> {
    let work: HermesWorkSnapshot
    try {
      work = await this.workload(profile)
    } catch (err) {
      // Bridge 不可达时没有可回收的运行时。
      logger.warn('[agent-bridge] 回收画像 %s 的 Bridge 运行时前查询工作量失败，按无需回收处理，原因: %s', profile, errorText(err))
      return { deferred: false, runs: 0, background: 0 }
    }
    if (work.runs > 0 || work.background > 0 || work.unknown) {
      this.pendingProfiles.add(profile)
      this.schedule()
      logger.info(
        '[agent-bridge] 画像 %s 仍有工作在进行（运行中会话 %d，后台任务 %d，后台状态%s），Bridge 运行时改为空闲后回收',
        profile, work.runs, work.background, work.unknown ? '恢复中' : '已知',
      )
      return { deferred: true, runs: work.runs, background: work.background }
    }
    const result = await this.client(5000).destroyProfile(profile)
    this.pendingProfiles.delete(profile)
    logger.info('[agent-bridge] 画像 %s 空闲，已回收 Bridge 运行时，销毁会话 %s 个', profile, result.destroyed)
    return { deferred: false, runs: 0, background: 0 }
  }

  private schedule(): void {
    if (this.timer || (!this.staleBroker && this.pendingProfiles.size === 0)) return
    this.timer = setInterval(() => { void this.tick() }, CHECK_INTERVAL_MS)
    this.timer.unref?.()
  }

  private async tick(): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      if (this.staleBroker) await this.recycleBrokerIfIdle()
      if (!this.staleBroker) {
        for (const profile of [...this.pendingProfiles]) await this.recycleProfileIfIdle(profile)
      }
    } finally {
      this.ticking = false
      if (!this.staleBroker && this.pendingProfiles.size === 0 && this.timer) {
        clearInterval(this.timer)
        this.timer = undefined
      }
    }
  }

  private async recycleProfileIfIdle(profile: string): Promise<void> {
    try {
      const work = await this.workload(profile)
      if (work.runs > 0 || work.background > 0 || work.unknown) return
      const result = await this.client(5000).destroyProfile(profile)
      this.pendingProfiles.delete(profile)
      logger.info('[agent-bridge] 画像 %s 已空闲，完成延后的 Bridge 运行时回收，销毁会话 %s 个', profile, result.destroyed)
    } catch (err) {
      logger.warn('[agent-bridge] 延后回收画像 %s 的 Bridge 运行时失败，下一轮重试，原因: %s', profile, errorText(err))
    }
  }

  private async recycleBrokerIfIdle(): Promise<void> {
    const manager = this.manager
    if (!manager) return
    let work: HermesWorkSnapshot
    const workerPids: number[] = []
    try {
      const ping = await this.client().ping() as Record<string, any>
      for (const detail of Object.values(ping.worker_details || {}) as Array<Record<string, any>>) {
        if (Number.isInteger(detail?.pid) && detail.pid > 0) workerPids.push(detail.pid)
      }
      if (ping.code_fingerprint === this.expectedFingerprint) {
        // 旧进程已经被别的途径换掉（崩溃后自动拉起、上一轮重启成功但启动确认超时）。
        this.staleBroker = false
        this.pendingProfiles.clear()
        logger.info('[agent-bridge] 运行中的 Bridge 已是当前代码版本，取消待回收标记，端点 %s', manager.endpoint)
        return
      }
      work = await this.workload()
    } catch (err) {
      logger.warn('[agent-bridge] 旧版本 Bridge 当前不可达，端点 %s，尝试拉起后下一轮再核对版本，原因: %s', manager.endpoint, errorText(err))
      try {
        await manager.start()
      } catch (startErr) {
        logger.warn('[agent-bridge] 拉起 Bridge 失败，端点 %s，下一轮重试，原因: %s', manager.endpoint, errorText(startErr))
      }
      return
    }
    if (work.runs > 0 || work.background > 0 || work.unknown) return
    logger.info('[agent-bridge] 旧版本 Bridge 已空闲，开始重启以加载新代码，端点 %s', manager.endpoint)
    try {
      await manager.stop()
    } catch (err) {
      logger.warn('[agent-bridge] 停止旧版本 Bridge 失败，端点 %s，下一轮重试，原因: %s', manager.endpoint, errorText(err))
      return
    }
    // 旧进程退出前端点还能连上；等它真正放手再启动，否则新 Studio 会重新接到将死的旧进程上。
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      try {
        await this.client(1000).ping()
      } catch {
        break
      }
      await new Promise(resolve => setTimeout(resolve, 300))
    }
    await this.reapLeftoverWorkers(workerPids, manager.endpoint)
    try {
      await manager.start()
    } catch (err) {
      // 管理器自带就绪检查与自动恢复，下一次请求会再次拉起；这里保留待回收标记继续核对版本。
      logger.warn('[agent-bridge] 重启 Bridge 失败，端点 %s，下一轮重试，原因: %s', manager.endpoint, errorText(err))
      return
    }
    this.staleBroker = false
    // 整个 Bridge 已换新，各画像的运行时都会按最新配置重建。
    this.pendingProfiles.clear()
    logger.info('[agent-bridge] Bridge 已重启并加载当前代码，端点 %s', manager.endpoint)
  }

  /**
   * 旧 Bridge 退出后，它的画像工作进程偶尔不会跟着退出（实测出现过：父进程已消失，工作进程仍挂着
   * 一组 MCP 子进程）。回收是本模块发起的，残留也由本模块收尾：先 SIGTERM，仍不退出再强杀。
   */
  private async reapLeftoverWorkers(pids: number[], endpoint: string): Promise<void> {
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0)
        return true
      } catch (err: any) {
        return err?.code === 'EPERM'
      }
    }
    const waitGone = async (targets: number[], timeoutMs: number) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline && targets.some(alive)) await new Promise(resolve => setTimeout(resolve, 200))
      return targets.filter(alive)
    }
    // 正常情况下工作进程在 Bridge 退出后几秒内自行结束。
    let leftover = await waitGone(pids, 3000)
    for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
      if (!leftover.length) return
      for (const pid of leftover) {
        try {
          process.kill(pid, signal)
          logger.warn('[agent-bridge] 旧 Bridge 的工作进程没有随之退出，已发送 %s，pid %d，端点 %s', signal, pid, endpoint)
        } catch (err) {
          logger.warn('[agent-bridge] 结束旧 Bridge 残留的工作进程失败，pid %d，信号 %s，端点 %s，原因: %s', pid, signal, endpoint, errorText(err))
        }
      }
      leftover = await waitGone(leftover, 5000)
    }
    if (leftover.length) logger.warn('[agent-bridge] 旧 Bridge 的工作进程强杀后仍未退出，pid %s，端点 %s', leftover.join(','), endpoint)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }
}

let recycler: BridgeRecycler | undefined

export function getBridgeRecycler(): BridgeRecycler {
  recycler ||= new BridgeRecycler()
  return recycler
}
