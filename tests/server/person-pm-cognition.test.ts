import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const callSharedMemoryMock = vi.fn()
vi.mock('../../packages/server/src/modules/studio/services/shared-memory/client', () => ({
  callSharedMemory: (...args: unknown[]) => callSharedMemoryMock(...args),
}))

import { peekPersonWorkspace } from '../../packages/server/src/modules/studio/services/person/workspace-peek'
import { ensurePersonBuiltinSkills } from '../../packages/server/src/modules/studio/services/person/skills'
import { validateSkillContent } from '../../packages/ekko-agent/src/tools/skills'
import { personTaskPrompt } from '../../packages/server/src/modules/studio/services/person/task-prompt'
import {
  deskPrompt,
  notePreference,
  noteProjectCognition,
  searchDeskMemory,
} from '../../packages/server/src/modules/studio/services/shared-memory/desk'

describe('person PM cognition, workspace peek, starter skills, and MCP memory', () => {
  let tempRoot: string
  let prevWebUiHome: string | undefined

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'hermes-person-pm-'))
    prevWebUiHome = process.env.HERMES_WEB_UI_HOME
    process.env.HERMES_WEB_UI_HOME = join(tempRoot, 'webui-home')
    callSharedMemoryMock.mockReset()
  })

  afterEach(() => {
    if (prevWebUiHome === undefined) delete process.env.HERMES_WEB_UI_HOME
    else process.env.HERMES_WEB_UI_HOME = prevWebUiHome
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('peeks workspace overview and safe text files while blocking traversal and secrets', async () => {
    const repo = join(tempRoot, 'demo-app')
    mkdirSync(join(repo, 'src'), { recursive: true })
    writeFileSync(join(repo, 'README.md'), '# Demo App\nA small Python service.\n')
    writeFileSync(join(repo, 'pyproject.toml'), '[project]\nname = "demo-app"\n')
    writeFileSync(join(repo, 'src', 'main.py'), 'print("hello")\n')
    writeFileSync(join(repo, '.env'), 'API_KEY=secret\n')

    const overview = await peekPersonWorkspace(repo)
    expect(overview.mode).toBe('overview')
    expect(overview.markers).toContain('README.md')
    expect(overview.markers).toContain('pyproject.toml')
    expect(overview.previews['README.md']).toContain('Demo App')

    const file = await peekPersonWorkspace(repo, 'src/main.py')
    expect(file.mode).toBe('file')
    expect(file.content).toContain('print("hello")')

    await expect(peekPersonWorkspace(repo, '.env')).rejects.toThrow(/Sensitive file/)
    await expect(peekPersonWorkspace(repo, '../outside.txt')).rejects.toThrow()
  })

  it('seeds all 8 valid starter PM/reflection/cognition skills without overwriting assistant edits', async () => {
    const dir = await ensurePersonBuiltinSkills(42)
    for (const name of [
      'pm-dispatch-and-triage',
      'requirement-clarification-and-scoping',
      'task-decomposition-and-parallelism',
      'worker-exception-and-stall-handling',
      'deliverable-acceptance-and-reconciliation',
      'change-and-risk-gate',
      'self-reflection-and-correction',
      'project-cognition-sync',
    ]) {
      const content = readFileSync(join(dir, name, 'SKILL.md'), 'utf8')
      expect(validateSkillContent(name, content)).toBeNull()
    }

    const customFile = join(dir, 'self-reflection-and-correction', 'SKILL.md')
    writeFileSync(customFile, `${readFileSync(customFile, 'utf8')}\n- Custom user lesson\n`)
    await ensurePersonBuiltinSkills(42)
    expect(readFileSync(customFile, 'utf8')).toContain('Custom user lesson')
  })

  it('matches working-directory guardrail language to task prompt language', () => {
    const zh = personTaskPrompt({
      title: '项目优化审查',
      requirements_json: JSON.stringify({ goal: '找出核心可优化点' }),
    }, [])
    expect(zh).toContain('## 工作目录说明')
    expect(zh).not.toContain('## Working directory')

    const en = personTaskPrompt({
      title: 'Review service',
      requirements_json: JSON.stringify({ goal: 'Find top bottlenecks' }),
    }, [])
    expect(en).toContain('## Working directory')
  })

  it('writes MCP preferences and project cognition with owner:bot and role:owner markers and loads them in deskPrompt', async () => {
    callSharedMemoryMock.mockResolvedValue({ id: 1, deduped: false, bank: 'test' })

    const pref = await notePreference({
      owner: { kind: 'bot', id: 'person-main-1' },
      scope: 'global',
      content: '只读审查不要擅自往项目里创建报告文件',
      importance: 85,
    })
    expect(pref.saved).toBe(true)
    expect(callSharedMemoryMock).toHaveBeenCalledWith('write', expect.objectContaining({
      scope: 'global',
      topic: 'preference',
      agent: 'studio',
      tags: ['owner:bot:person-main-1', 'role:owner'],
      importance: 85,
    }))

    const cog = await noteProjectCognition({
      owner: { kind: 'bot', id: 'person-main-1' },
      project: 'lld-task-start',
      topic: 'fact',
      content: '该项目是 Bun + TypeScript CLI 工具',
    })
    expect(cog.saved).toBe(true)
    expect(callSharedMemoryMock).toHaveBeenCalledWith('write', expect.objectContaining({
      scope: 'project',
      project: 'lld-task-start',
      topic: 'fact',
      agent: 'studio',
      tags: ['owner:bot:person-main-1', 'role:owner'],
    }))

    callSharedMemoryMock.mockImplementation(async (tool: string, args: Record<string, unknown>) => {
      if (tool === 'search' && args.scope === 'global' && args.topic === 'preference') {
        return [{ topic: 'preference', content: '只读审查不要擅自写报告文件' }]
      }
      if (tool === 'search' && args.scope === 'project' && args.topic === 'preference') {
        return [{ topic: 'preference', content: '优先关注核心稳定性问题' }]
      }
      if (tool === 'context') {
        return { context: '[fact] 该项目是 Bun + TypeScript CLI 工具' }
      }
      return []
    })

    const hits = await searchDeskMemory({
      owner: { kind: 'bot', id: 'person-main-1' },
      project: 'lld-task-start',
      topic: 'preference',
      scope: 'global',
    })
    expect(hits).toHaveLength(1)

    const prompt = await deskPrompt({ kind: 'bot', id: 'person-main-1' }, 'lld-task-start')
    expect(prompt).toContain('[global/preference] 只读审查不要擅自写报告文件')
    expect(prompt).toContain('[preference] 优先关注核心稳定性问题')
    expect(prompt).toContain('当前项目共享认知（lld-task-start，来自 MCP 记忆库）')
    expect(prompt).toContain('Bun + TypeScript CLI 工具')
  })
})
