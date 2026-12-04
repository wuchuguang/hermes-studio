import { execFileSync } from 'node:child_process'
import { logger } from '../../public/logging'
import { callSharedMemory } from './client'

export type DeskOwner = { kind: 'room' | 'bot'; id: string }

interface DeskWrite {
  owner: DeskOwner
  project: string
  content: string
  taskId?: string
  profile?: string
  viaBot?: string
}

export type ProjectCognitionTopic = 'decision' | 'convention' | 'pitfall' | 'fact' | 'handoff'
export type DeskSearchTopic = ProjectCognitionTopic | 'preference' | 'assignment' | 'outcome' | 'trace'

export interface MemoryHit {
  id?: number
  scope?: string
  project?: string | null
  topic?: string
  agent?: string
  content?: string
  tags?: string
  importance?: number
  pinned?: number
  updated_at?: string
  bank?: string
}

const STUDIO_ONLY_TOPICS = new Set<string>(['preference', 'assignment', 'outcome', 'trace'])
const clampImportance = (value: number | undefined, fallback: number) =>
  Math.max(1, Math.min(100, Math.round(Number.isFinite(value) ? Number(value) : fallback)))

const markerId = (value: string, limit = 120) => value.trim().replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, limit)

export function memoryProject(workspace: string): string {
  const dir = workspace.trim()
  if (!dir) return 'studio'
  try {
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    const base = root.split(/[\\/]/).filter(Boolean).pop()
    if (base) return base
  } catch {
    // 非 git 目录用目录名，仍落在项目库而不是全局库
  }
  return dir.split(/[\\/]/).filter(Boolean).pop() || 'studio'
}

function ownerTag(owner: DeskOwner): string {
  return `owner:${owner.kind}:${markerId(owner.id)}`
}

function tagsOf(input: DeskWrite, role: 'role:owner' | 'role:worker'): string[] {
  const tags = [ownerTag(input.owner), role]
  if (input.taskId) tags.push(`task:${markerId(input.taskId)}`)
  if (input.profile) tags.push(`via:profile:${markerId(input.profile, 80)}`)
  if (input.owner.kind === 'room' && input.viaBot) tags.push(`via:bot:${markerId(input.viaBot)}`)
  return tags
}

async function writeDesk(topic: 'preference' | 'assignment' | 'outcome', input: DeskWrite, importance: number) {
  const content = input.content.replace(/\s+/g, ' ').trim().slice(0, topic === 'outcome' ? 800 : 500)
  if (!content) return
  const written = await callSharedMemory('write', {
    scope: 'project',
    project: input.project,
    topic,
    agent: 'studio',
    content,
    tags: tagsOf(input, 'role:owner'),
    importance,
  })
  if (!written) return
  logger.info({ owner: `${input.owner.kind}:${input.owner.id}`, topic, taskId: input.taskId || '' }, '已写入共享记忆')
}

export function noteAssignment(input: DeskWrite & { taskId: string }): Promise<void> {
  return writeDesk('assignment', input, 50).catch(err => {
    logger.warn({ err, owner: `${input.owner.kind}:${input.owner.id}`, taskId: input.taskId }, '派发记忆写入失败')
  })
}

export function noteOutcome(input: DeskWrite & { taskId: string }): Promise<void> {
  return writeDesk('outcome', input, 60).catch(err => {
    logger.warn({ err, owner: `${input.owner.kind}:${input.owner.id}`, taskId: input.taskId }, '派发结果写入失败')
  })
}

export async function notePreference(input: {
  owner: DeskOwner
  scope?: 'global' | 'project'
  project?: string
  content: string
  importance?: number
  pinned?: boolean
}): Promise<{ saved: boolean; result: unknown }> {
  const scope = input.scope === 'global' ? 'global' : 'project'
  const content = input.content.replace(/\s+/g, ' ').trim().slice(0, 800)
  if (!content) return { saved: false, result: null }
  const args: Record<string, unknown> = {
    scope,
    ...(scope === 'project' ? { project: (input.project || 'studio').trim() || 'studio' } : {}),
    topic: 'preference',
    agent: 'studio',
    content,
    tags: [ownerTag(input.owner), 'role:owner'],
    importance: clampImportance(input.importance, 70),
    ...(input.pinned ? { pinned: true } : {}),
  }
  const written = await callSharedMemory('write', args)
  if (!written) return { saved: false, result: null }
  logger.info({ owner: `${input.owner.kind}:${input.owner.id}`, scope, topic: 'preference' }, '助理主动写入共享偏好/成长记忆')
  return { saved: true, result: written }
}

export async function noteProjectCognition(input: {
  owner: DeskOwner
  project: string
  topic: ProjectCognitionTopic
  content: string
  importance?: number
  pinned?: boolean
}): Promise<{ saved: boolean; result: unknown }> {
  const project = input.project.trim() || 'studio'
  const content = input.content.replace(/\s+/g, ' ').trim().slice(0, 1200)
  if (!content) return { saved: false, result: null }
  const written = await callSharedMemory('write', {
    scope: 'project',
    project,
    topic: input.topic,
    agent: 'studio',
    content,
    tags: [ownerTag(input.owner), 'role:owner'],
    importance: clampImportance(input.importance, 65),
    ...(input.pinned ? { pinned: true } : {}),
  })
  if (!written) return { saved: false, result: null }
  logger.info({ owner: `${input.owner.kind}:${input.owner.id}`, project, topic: input.topic }, '助理主动写入项目认知记忆')
  return { saved: true, result: written }
}

export async function searchDeskMemory(input: {
  owner: DeskOwner
  project: string
  query?: string
  scope?: 'global' | 'project'
  topic?: DeskSearchTopic
  mineOnly?: boolean
  limit?: number
}): Promise<MemoryHit[]> {
  const scope = input.scope === 'global' ? 'global' : 'project'
  const limit = Math.max(1, Math.min(20, Math.round(input.limit ?? 8)))
  const filterMine = Boolean(input.mineOnly) || (input.topic ? STUDIO_ONLY_TOPICS.has(input.topic) : false)
  const args: Record<string, unknown> = {
    scope,
    ...(scope === 'project' ? { project: input.project.trim() || 'studio' } : {}),
    ...(input.query?.trim() ? { query: input.query.trim().slice(0, 200) } : {}),
    ...(input.topic ? { topic: input.topic } : {}),
    ...(filterMine ? { tag: ownerTag(input.owner) } : {}),
    limit,
  }
  const rows = await callSharedMemory('search', args)
  return Array.isArray(rows) ? rows as MemoryHit[] : []
}

export async function readProjectMemoryContext(project: string): Promise<string> {
  const name = project.trim()
  if (!name) return ''
  const raw = await callSharedMemory('context', { project: name })
  if (raw && typeof raw === 'object' && 'context' in raw && typeof (raw as { context?: unknown }).context === 'string') {
    return (raw as { context: string }).context.trim()
  }
  return ''
}

export async function listDeskMemories(owner: DeskOwner | null, project: string, limit = 150): Promise<MemoryHit[]> {
  try {
    const args: Record<string, unknown> = {
      ...(owner ? { ownerTag: ownerTag(owner) } : {}),
      ...(project.trim() ? { project: project.trim() } : {}),
      limit: Math.max(1, Math.min(200, Math.round(limit))),
    }
    const rows = await callSharedMemory('list', args)
    return Array.isArray(rows) ? rows as MemoryHit[] : []
  } catch (err) {
    logger.warn({ err, owner: owner ? `${owner.kind}:${owner.id}` : '', project }, '共享记忆列表读取失败')
    return []
  }
}

export async function forgetDeskMemory(id: number, bank?: string): Promise<boolean> {
  if (!Number.isSafeInteger(id) || id < 1) return false
  const raw = await callSharedMemory('forget', { id, ...(bank?.trim() ? { bank: bank.trim() } : {}) })
  return Boolean(raw && typeof raw === 'object' && 'deleted' in raw && (raw as { deleted?: unknown }).deleted === true)
}

async function owned(
  owner: DeskOwner,
  project: string,
  topic: 'preference' | 'assignment' | 'outcome',
  scope: 'global' | 'project' = 'project',
  limit = topic === 'preference' ? 4 : 3,
): Promise<MemoryHit[]> {
  const rows = await callSharedMemory('search', {
    scope,
    ...(scope === 'project' ? { project } : {}),
    topic,
    tag: ownerTag(owner),
    limit,
  })
  return Array.isArray(rows) ? rows as MemoryHit[] : []
}

/** 只读本层。群聊可额外带上被引入助理的偏好，不带它自己的派发记录。 */
export async function deskPrompt(owner: DeskOwner, project: string, introducedBots: string[] = []): Promise<string> {
  try {
    const lines: string[] = []
    if (owner.kind === 'bot') {
      for (const row of await owned(owner, project, 'preference', 'global', 5)) {
        if (!row.content) continue
        lines.push(`- [global/preference] ${row.content}`)
      }
    }
    for (const topic of ['preference', 'assignment', 'outcome'] as const) {
      for (const row of await owned(owner, project, topic, 'project')) {
        if (!row.content) continue
        lines.push(`- [${topic}] ${row.content}`)
      }
    }
    const blocks = lines.length ? [`本层共享记忆（${owner.kind === 'room' ? '群聊' : '助理'}所有，profile 不能写）：`, ...lines] : []
    if (owner.kind === 'bot' && project) {
      const projectCtx = await readProjectMemoryContext(project)
      if (projectCtx) {
        const clipped = projectCtx.length > 1500 ? `${projectCtx.slice(0, 1500)}\n...(更多可用 bot_shared_memory_search 检索)` : projectCtx
        blocks.push(`当前项目共享认知（${project}，来自 MCP 记忆库）：`, clipped)
      }
    }
    for (const botId of introducedBots) {
      const prefs = await owned({ kind: 'bot', id: botId }, project, 'preference', 'project')
      const prefLines = prefs.filter(row => row.content).map(row => `- [preference] ${row.content}`)
      if (!prefLines.length) continue
      blocks.push(`引入的助理 ${botId} 只读偏好：`, ...prefLines)
    }
    if (!blocks.length) return ''
    blocks.push('群聊记忆属于房间。助理记忆属于助理。单聊不读这些标记。被引入的 profile 只执行。')
    return blocks.join('\n')
  } catch (err) {
    logger.warn({ err, owner: `${owner.kind}:${owner.id}`, project }, '共享记忆读取失败')
    return ''
  }
}
