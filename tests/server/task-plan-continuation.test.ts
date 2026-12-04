import { describe, expect, it } from 'vitest'
import {
  TaskPlanRuns,
  formatUnfinishedPlanContext,
  matchContinuedTaskPlan,
  taskPlanTurnInstruction,
  withTaskPlanTurnContext,
} from '../../packages/server/src/modules/studio/services/task-plan-runs'
import type { TaskPlanSnapshot } from '../../packages/server/src/modules/studio/contracts/task-plan'
import type { SessionTasksSnapshot } from '../../packages/server/src/modules/studio/contracts/session-task'

function makeSnapshot(overrides: Partial<TaskPlanSnapshot> = {}): TaskPlanSnapshot {
  return {
    session_id: 'sess-1',
    run_id: 'run-1',
    plan_id: 'mcp:plan-1',
    revision: 2,
    execution_state: 'ended',
    created_at: 1000,
    updated_at: 2000,
    plan: [
      { id: 's1', step: '准备环境', status: 'completed' },
      { id: 's2', step: '派 pi 实现 CLI', status: 'pending' },
      { id: 's3', step: '验收单测与发布', status: 'pending' },
    ],
    ...overrides,
  }
}

describe('task plan continuation across background/pi turns', () => {
  it('injects unfinished mcp plan steps into turn context and skips completed plans', () => {
    const unfinished = makeSnapshot()
    const withUnfinished = taskPlanTurnInstruction('ctx-2', false, unfinished)
    expect(withUnfinished).toContain('Current turn context_id="ctx-2"')
    expect(withUnfinished).toContain('Existing unfinished task plan in this session')
    expect(withUnfinished).toContain('- [completed] s1: 准备环境')
    expect(withUnfinished).toContain('- [pending] s2: 派 pi 实现 CLI')
    expect(withUnfinished).toContain('- [pending] s3: 验收单测与发布')

    const completed = makeSnapshot({
      plan: [
        { id: 's1', step: '准备环境', status: 'completed' },
        { id: 's2', step: '派 pi 实现 CLI', status: 'completed' },
      ],
    })
    const withCompleted = withTaskPlanTurnContext('hello', 'ctx-3', false, completed) as string
    expect(withCompleted).toContain('Current turn context_id="ctx-3"')
    expect(withCompleted).not.toContain('Existing unfinished task plan in this session')
  })

  it('continues the same plan card on background wakeup even when step wording is slightly adjusted', () => {
    let latest: TaskPlanSnapshot | undefined = makeSnapshot()
    const committed: TaskPlanSnapshot[] = []
    const runs = new TaskPlanRuns(
      snapshot => {
        latest = snapshot
        committed.push(snapshot)
      },
      () => {},
      () => latest,
    )

    const ctx = runs.begin(
      'sess-1',
      'dev',
      () => ({ isWorking: true, activeRunMarker: 'run-2' }),
      undefined,
      false,
      true,
    )
    const updated = runs.update(ctx, 'dev', {
      explanation: 'pi 已完成，进入验收',
      plan: [
        { id: 's1', step: '准备环境', status: 'completed' },
        { id: 's2', step: '派 pi 实现 CLI（已完成）', status: 'completed' },
        { id: 's3', step: '验收单测与真机发布', status: 'in_progress' },
      ],
    })

    expect(updated.plan_id).toBe('mcp:plan-1')
    expect(updated.revision).toBe(3)
    expect(updated.plan[1].status).toBe('completed')
    expect(updated.plan[2].status).toBe('in_progress')
    expect(committed).toHaveLength(1)
  })

  it('does not merge an unrelated new plan on a normal user turn that only reuses generic step ids', () => {
    let latest: TaskPlanSnapshot | undefined = makeSnapshot()
    const runs = new TaskPlanRuns(
      snapshot => { latest = snapshot },
      () => {},
      () => latest,
    )

    const ctx = runs.begin(
      'sess-1',
      'dev',
      () => ({ isWorking: true, activeRunMarker: 'run-3' }),
      undefined,
      true,
      false,
    )
    const fresh = runs.update(ctx, 'dev', {
      plan: [
        { id: 's1', step: '完全不相关的新任务 A', status: 'in_progress' },
        { id: 's2', step: '完全不相关的新任务 B', status: 'pending' },
        { id: 's3', step: '完全不相关的新任务 C', status: 'pending' },
      ],
    })

    expect(fresh.plan_id).not.toBe('mcp:plan-1')
    expect(fresh.revision).toBe(1)
  })

  it('injects open session goals into turn context and skips completed/closed goals', () => {
    const goals: SessionTasksSnapshot = {
      session_id: 'sess-1',
      revision: 4,
      updated_at: 3000,
      tasks: [
        {
          id: 'g-open',
          title: 'ops160：160 服务器发布工具',
          summary: '进行中',
          status: 'open',
          source_message_id: 1,
          evidence_message_id: null,
          completion_evidence: '',
          created_at: 1000,
          updated_at: 2000,
          completed_at: null,
        },
        {
          id: 'g-done',
          title: '已完成目标',
          summary: '已交付',
          status: 'completed',
          source_message_id: 1,
          evidence_message_id: 2,
          completion_evidence: 'tests passed',
          created_at: 1000,
          updated_at: 2000,
          completed_at: 2000,
        },
      ],
    }

    const prompt = taskPlanTurnInstruction('ctx-4', true, makeSnapshot(), goals)
    expect(prompt).toContain('Open session goals in this session (current revision=4')
    expect(prompt).toContain('- [open] g-open: ops160：160 服务器发布工具')
    expect(prompt).not.toContain('g-done')
  })

  it('preserves backgroundContinuation across describe/restore and allows session goals on background wakeups', () => {
    let latest: TaskPlanSnapshot | undefined = makeSnapshot()
    const runs = new TaskPlanRuns(
      snapshot => { latest = snapshot },
      () => {},
      () => latest,
    )

    const ctx = runs.begin('sess-1', 'dev', () => ({ isWorking: true, activeRunMarker: 'run-bg' }), undefined, true, true)
    expect(runs.sessionForContext(ctx, 'dev')).toBe('sess-1')
    const saved = runs.describe(ctx)
    expect(saved?.backgroundContinuation).toBe(true)

    const restored = new TaskPlanRuns(
      snapshot => { latest = snapshot },
      () => {},
      () => latest,
    )
    restored.restore(saved!, 'sess-1', 'dev', 'run-bg', () => ({ isWorking: true, activeRunMarker: 'run-bg' }))
    const updated = restored.update(ctx, 'dev', {
      plan: [
        { id: 's1', step: '准备环境', status: 'completed' },
        { id: 's2', step: '派 pi 实现 CLI（已验收）', status: 'completed' },
        { id: 's3', step: '验收单测与真机发布', status: 'in_progress' },
      ],
    })
    expect(updated.plan_id).toBe('mcp:plan-1')
    expect(updated.revision).toBe(3)
  })

  it('supports Ekko native non-mcp plan continuation and context formatting', () => {
    const ekkoPrev = makeSnapshot({ plan_id: 'ekko-plan-1' })
    const hint = formatUnfinishedPlanContext(ekkoPrev, 'update_plan', false)
    expect(hint).toContain('via update_plan;')
    expect(hint).toContain('- [pending] s2: 派 pi 实现 CLI')

    const matched = matchContinuedTaskPlan(
      ekkoPrev,
      [
        { id: 's1', step: '准备环境' },
        { id: 's2', step: '派 pi 实现 CLI（完成）' },
        { id: 's3', step: '验收单测与发布' },
      ],
      true,
    )
    expect(matched?.plan_id).toBe('ekko-plan-1')
  })
})
