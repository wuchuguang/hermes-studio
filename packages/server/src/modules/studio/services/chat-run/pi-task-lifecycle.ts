import { existsSync, readFileSync, writeFileSync, renameSync } from 'fs'
import { join } from 'path'
import { getProfileDir } from '../../public/profile-config'
import { logger } from '../../public/logging'

export type PiTaskLifecycleStatus = 'running' | 'completed' | 'interrupted' | 'failed'

type PiTaskMeta = {
  id?: string
  pid?: number
  status?: string
  timed_out?: boolean
  ended?: number
  started?: number
  cleanup_reason?: string
}

function processAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function readMetaFile(path: string): PiTaskMeta | null {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'))
    return raw && typeof raw === 'object' ? raw as PiTaskMeta : null
  } catch {
    return null
  }
}

function writeMetaAtomic(path: string, meta: PiTaskMeta): void {
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(meta, null, 1), 'utf8')
  renameSync(tmp, path)
}

function metaPathCandidates(taskId: string, profile: string): string[] {
  const cleanId = String(taskId || '').trim()
  if (!cleanId) return []
  const profileDir = getProfileDir(profile || 'default')
  const defaultDir = getProfileDir('default')
  const paths = [
    join(profileDir, 'cache', 'pi-tasks', cleanId, 'meta.json'),
  ]
  if (profileDir !== defaultDir) {
    paths.push(join(defaultDir, 'cache', 'pi-tasks', cleanId, 'meta.json'))
  }
  return paths
}

/**
 * 以磁盘 meta + pid 存活为准，解析 pi 任务当前生命周期。
 * 宿主重启后 hermes-pi-tool watcher 会丢，meta 可能残留 running；此处顺带收口。
 */
export function resolvePiTaskLifecycleStatus(
  taskId: string,
  profile = 'default',
): PiTaskLifecycleStatus {
  const cleanId = String(taskId || '').trim().replace(/^pi:/, '')
  if (!cleanId) return 'completed'

  for (const metaPath of metaPathCandidates(cleanId, profile)) {
    if (!existsSync(metaPath)) continue
    const meta = readMetaFile(metaPath)
    if (!meta) continue
    const raw = String(meta.status || '').toLowerCase()
    const pid = Number(meta.pid || 0)
    if (raw === 'stopped') return 'interrupted'
    if (raw === 'timeout' || meta.timed_out) return 'failed'
    if (raw === 'done' || raw === 'exited' || raw === 'completed') return 'completed'
    if (raw === 'running') {
      if (processAlive(pid)) return 'running'
      const next: PiTaskMeta = {
        ...meta,
        status: 'exited',
        ended: Number(meta.ended || Date.now() / 1000),
        cleanup_reason: meta.cleanup_reason || 'stale_running_dead_pid',
      }
      try {
        writeMetaAtomic(metaPath, next)
        logger.info(
          '已收口失效 pi 任务元数据，任务 %s，profile %s，pid=%s，原因: 进程已退出仍标记 running',
          cleanId,
          profile,
          pid,
        )
      } catch (err) {
        logger.warn(
          err,
          '收口失效 pi 任务元数据失败，任务 %s，profile %s，pid=%s',
          cleanId,
          profile,
          pid,
        )
      }
      return 'completed'
    }
    return 'completed'
  }

  // 找不到 meta：认为已不在跑（避免刷新后幽灵工人）
  return 'completed'
}

export function enrichPiDispatchStartMessages<T extends {
  role?: string
  tool_name?: string
  content?: unknown
  display_content?: unknown
}>(messages: T[], profile: string): T[] {
  for (const message of messages) {
    if (message.role !== 'tool' || message.tool_name !== 'pi_dispatch_start') continue
    let payload: Record<string, unknown> | null = null
    try {
      const raw = message.display_content ?? message.content
      payload = typeof raw === 'string' ? JSON.parse(raw) : (raw && typeof raw === 'object' ? raw as Record<string, unknown> : null)
    } catch {
      payload = null
    }
    if (!payload || payload.ok === false) continue
    const taskId = String(payload.id || payload.pi_task_id || '').trim()
    if (!taskId) continue
    const lifecycle = resolvePiTaskLifecycleStatus(taskId, profile)
    const next = {
      ...payload,
      status: lifecycle,
      lifecycle_status: lifecycle,
    }
    message.display_content = JSON.stringify(next)
  }
  return messages
}
