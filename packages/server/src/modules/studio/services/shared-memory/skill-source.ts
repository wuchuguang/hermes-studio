import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFile, readdir, readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getHermesBaseDir } from '../../../hermes/services/profiles/profile'
import { getWebUiHome } from '../../public/config'
import { logger } from '../../public/logging'
import type { DeskOwner } from './desk'

export interface SkillSourceStamp {
  profile: string
  startedAt: number
  owner: DeskOwner
  taskId: string
  project: string
  reason: string
}

const CHANGELOG_FILE = '.changelog.md'
const GITEE_PROFILES = new Set(['dev', 'default'])
const SYNC_SCRIPT = join(homedir(), 'wcg-repo', 'hermes-skills', 'scripts', 'sync-skills.py')

function skillRoots(profile: string): string[] {
  const name = profile.trim() || 'default'
  const hermesSkills = name === 'default'
    ? join(getHermesBaseDir(), 'skills')
    : join(getHermesBaseDir(), 'profiles', name, 'skills')
  const roots = existsSync(hermesSkills) ? [hermesSkills] : []
  if (/^[A-Za-z0-9._-]+$/.test(name)) {
    const ekkoSkills = join(getWebUiHome(), '.ekko', 'skills', name)
    if (existsSync(ekkoSkills)) roots.push(ekkoSkills)
  }
  return roots
}

async function skillFiles(directory: string): Promise<string[]> {
  const found: string[] = []
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return found
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) found.push(...await skillFiles(path))
    else if (entry.name === 'SKILL.md') found.push(path)
  }
  return found
}

function changeSection(input: SkillSourceStamp, action: '新建' | '修改', sha256: string, bytes: number): string {
  const reason = input.reason.replace(/\s+/g, ' ').trim().slice(0, 500) || '未说明'
  return [
    `## ${new Date().toISOString()} ${action}`,
    '',
    `- 归属：${input.owner.kind} ${input.owner.id}`,
    `- 任务：${input.taskId}`,
    `- Profile：${input.profile}`,
    `- 项目：${input.project}`,
    `- 内容：${sha256}，${bytes} 字节`,
    `- 原因：${reason}`,
    '',
  ].join('\n')
}

function publishSkillChanges(profile: string, taskId: string): void {
  if (!GITEE_PROFILES.has(profile)) {
    logger.warn({ profile, taskId }, '该 Profile 不在 Gitee 技能仓库的同步范围，变更未提交')
    return
  }
  if (!existsSync(SYNC_SCRIPT)) {
    logger.warn({ script: SYNC_SCRIPT, profile, taskId }, '技能同步脚本不存在，变更未提交 Gitee')
    return
  }
  execFile('python3', [SYNC_SCRIPT, '--quiet-noop'], { timeout: 120000 }, err => {
    if (err) {
      logger.warn({ err, profile, taskId }, '技能变更提交 Gitee 失败')
      return
    }
    logger.info({ profile, taskId }, '已提交技能变更到 Gitee')
  })
}

async function stampFile(skillPath: string, input: SkillSourceStamp, startedAt: number): Promise<boolean> {
  const file = await stat(skillPath)
  if (file.mtimeMs < startedAt) return false
  const content = await readFile(skillPath)
  const sha256 = createHash('sha256').update(content).digest('hex')
  const changelogPath = join(skillPath, '..', CHANGELOG_FILE)
  let existing = ''
  let action: '新建' | '修改' = '新建'
  try {
    existing = await readFile(changelogPath, 'utf8')
    action = '修改'
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  if (existing.includes(`任务：${input.taskId}`) && existing.includes(`内容：${sha256}`)) return false
  await appendFile(changelogPath, changeSection(input, action, sha256, content.byteLength))
  logger.info({ skill: skillPath, action, owner: `${input.owner.kind}:${input.owner.id}`, taskId: input.taskId, profile: input.profile }, '已追加 Profile 技能变更')
  return true
}

/** 只追加这次派发期间改过的技能。变更写在隐藏的 .changelog.md，不写入 SKILL.md。 */
export async function stampDispatchSkills(input: SkillSourceStamp): Promise<void> {
  if (!input.startedAt || !input.taskId || !input.owner.id) return
  const startedAt = input.startedAt - 2000
  let changed = false
  try {
    for (const root of skillRoots(input.profile)) {
      for (const skillPath of await skillFiles(root)) {
        if (await stampFile(skillPath, input, startedAt)) changed = true
      }
    }
    if (changed) publishSkillChanges(input.profile, input.taskId)
  } catch (err) {
    logger.warn({ err, profile: input.profile, taskId: input.taskId, owner: `${input.owner.kind}:${input.owner.id}` }, 'Profile 技能来源记录失败')
  }
}
