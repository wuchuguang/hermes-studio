import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getWebUiHome } from '../../public/config'
import { logger } from '../../public/logging'

/**
 * 运行中的 Hermes Bridge 会话登记簿。
 *
 * Agent Bridge 是独立进程，Studio 重启时它和里面正在跑的会话都还活着；但 Studio 自己的
 * 内存状态（本轮标记、任务计划凭证、输出读取位置）会随进程消失。这里把「接回一个运行」
 * 所需的最小信息落盘，新进程启动后据此原样接管，而不是把运行当成已中断。
 */
export interface BridgeRunResumePoint {
  /** Bridge 文本增量的读取位置。 */
  cursor: number
  /** Bridge 事件列表的读取位置。 */
  eventCursor: number
  /** 到该位置为止本轮已输出的全部文本。 */
  output: string
  /** 正在累积、尚未判定完的工具调用标记片段；续读时原样放回，避免半截标记漏进正文。 */
  pendingMarkup?: string
  /** 本轮已分配的工具序号，续读后接着编号。 */
  toolCounter?: number
  /** 已开始、未结束的工具调用；续读后工具结束事件靠它对上名称和开始时间。 */
  pendingTools?: Array<{ id: string; name: string; arguments: string; startedAt: number }>
}

export interface BridgeRunPlanContext {
  contextId: string
  planId: string
  sessionTasksEnabled: boolean
  backgroundContinuation?: boolean
}

export interface BridgeRunRecord {
  sessionId: string
  runId: string
  /** 本轮标记（cli_run_*）。消息、任务计划都按它归属到同一轮，接回后必须沿用。 */
  runMarker: string
  profile: string
  /** 发起本轮的 Studio 账号。后台接回没有连接可借用身份，模型路由等账号级数据靠它定位。 */
  userId?: number
  source: string
  startedAt: number
  plan?: BridgeRunPlanContext
  /** 仅在 Studio 正常关闭时写入：关闭前已处理并落库到的位置，从这里续读不丢也不重。 */
  resume?: BridgeRunResumePoint
  /** 仅在 Studio 正常关闭时写入：用户排在本轮之后、还没开始执行的消息。 */
  queue?: unknown[]
}

interface RegistryFile {
  version: 1
  /** 上次是否走完了正常关闭流程；否则续读位置不可信，接回时退回按快照对齐。 */
  cleanShutdown: boolean
  runs: BridgeRunRecord[]
}

const records = new Map<string, BridgeRunRecord>()
let loaded = false

function registryPath(): string {
  return join(getWebUiHome(), 'runtime', 'bridge-run-registry.json')
}

function persist(cleanShutdown: boolean): void {
  const path = registryPath()
  const body: RegistryFile = { version: 1, cleanShutdown, runs: [...records.values()] }
  try {
    mkdirSync(dirname(path), { recursive: true })
    const temp = `${path}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify(body), { mode: 0o600 })
    renameSync(temp, path)
  } catch (err) {
    logger.warn(
      'Bridge 运行登记簿写入失败，文件 %s，登记 %d 条运行；Studio 重启后这些运行将无法自动接回，原因: %s',
      path,
      body.runs.length,
      err instanceof Error ? err.stack || err.message : String(err),
    )
  }
}

function isRecord(value: unknown): value is BridgeRunRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return ['sessionId', 'runId', 'runMarker', 'profile'].every(key => typeof record[key] === 'string' && record[key])
}

/** 启动时读取一次。上次不是正常关闭时丢弃续读位置，并立即把文件改回「未正常关闭」。 */
function ensureLoaded(): void {
  if (loaded) return
  loaded = true
  const path = registryPath()
  let parsed: Partial<RegistryFile> | undefined
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (err: any) {
    if (err?.code !== 'ENOENT') {
      logger.warn(
        'Bridge 运行登记簿读取失败，文件 %s；按没有待接回的运行处理，原因: %s',
        path,
        err instanceof Error ? err.stack || err.message : String(err),
      )
    }
    return
  }
  const clean = parsed?.cleanShutdown === true
  for (const record of Array.isArray(parsed?.runs) ? parsed.runs : []) {
    if (!isRecord(record)) continue
    records.set(record.sessionId, clean ? record : { ...record, resume: undefined, queue: undefined })
  }
  if (records.size > 0) {
    logger.info(
      'Bridge 运行登记簿已加载，待接回 %d 条运行，上次%s关闭',
      records.size,
      clean ? '正常' : '非正常',
    )
    persist(false)
  }
}

export function rememberBridgeRun(record: BridgeRunRecord): void {
  ensureLoaded()
  records.set(record.sessionId, record)
  persist(false)
}

/** 运行到达终态后移除。传入本轮计划凭证时只移除同一轮，避免上一轮的收尾误删刚开始的下一轮。 */
export function forgetBridgeRun(sessionId: string, planContextId?: string): void {
  ensureLoaded()
  const record = records.get(sessionId)
  if (!record || (planContextId && record.plan && record.plan.contextId !== planContextId)) return
  records.delete(sessionId)
  persist(false)
}

export function findBridgeRun(sessionId: string): BridgeRunRecord | undefined {
  ensureLoaded()
  return records.get(sessionId)
}

export function listBridgeRuns(): BridgeRunRecord[] {
  ensureLoaded()
  return [...records.values()]
}

/** 接回成功后调用：续读位置和排队消息只能用一次，之后以内存状态为准。 */
export function consumeBridgeRunHandover(sessionId: string): void {
  ensureLoaded()
  const record = records.get(sessionId)
  if (!record || (!record.resume && !record.queue)) return
  records.set(sessionId, { ...record, resume: undefined, queue: undefined })
  persist(false)
}

/** 正常关闭时调用：写入各运行的续读位置与排队消息，并标记本次为正常关闭。 */
export function sealBridgeRunsForShutdown(handovers: Map<string, { resume?: BridgeRunResumePoint; queue?: unknown[] }>): number {
  ensureLoaded()
  for (const [sessionId, record] of records) {
    const handover = handovers.get(sessionId)
    // 本进程没有接回过的运行（没有读取循环）保持原样：上一个进程留下的续读位置还没被用过，仍然有效。
    if (!handover) continue
    records.set(sessionId, { ...record, resume: handover.resume, queue: handover.queue?.length ? handover.queue : undefined })
  }
  persist(true)
  return records.size
}
