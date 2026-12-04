import { describe, expect, it } from 'vitest'
import {
  buildContinueStepPrompt,
  buildSteerPiPrompt,
  findActiveUnfinishedPlan,
  isNoiseMetaTool,
  parsePiCallbackMessage,
  summarizeToolRunNames,
} from '../../packages/client/src/utils/chat-experience'
import type { Message } from '../../packages/client/src/stores/hermes/chat'

describe('chat experience helpers', () => {
  it('parses pi completion callback messages across terminal outcomes', () => {
    expect(parsePiCallbackMessage("📥 pi task 1204-184054-fyje finished (completed). Run pi_dispatch_collect(id='1204-184054-fyje') to inspect results.")).toEqual({
      taskId: '1204-184054-fyje',
      subagentId: 'pi:1204-184054-fyje',
      outcome: 'completed',
      raw: "📥 pi task 1204-184054-fyje finished (completed). Run pi_dispatch_collect(id='1204-184054-fyje') to inspect results.",
    })
    expect(parsePiCallbackMessage("📥 pi task 1204-183030-pttk finished (timed_out). Run pi_dispatch_collect(id='1204-183030-pttk') to inspect results.")?.outcome).toBe('timed_out')
    expect(parsePiCallbackMessage('📥 pi task 1204-183030-fail failed.')?.outcome).toBe('failed')
    expect(parsePiCallbackMessage('帮我部署 center-dispatcher')).toBeNull()
  })

  it('finds the latest unfinished task plan and skips fully completed plans', () => {
    const messages: Message[] = [
      {
        id: 'task-plan:s1:mcp:1',
        role: 'system',
        content: '',
        timestamp: 1000,
        taskPlan: {
          session_id: 's1',
          run_id: 'r1',
          plan_id: 'mcp:1',
          revision: 2,
          execution_state: 'ended',
          created_at: 1000,
          updated_at: 2000,
          plan: [
            { id: 's1', step: '准备环境', status: 'completed' },
            { id: 's2', step: '派 pi 实现 CLI', status: 'pending' },
            { id: 's3', step: '真机验收', status: 'pending' },
          ],
        },
      },
    ]

    const active = findActiveUnfinishedPlan(messages)
    expect(active?.completed).toBe(1)
    expect(active?.total).toBe(3)
    expect(active?.currentStep.id).toBe('s2')

    const completedOnly: Message[] = [
      {
        ...messages[0],
        taskPlan: {
          ...messages[0].taskPlan!,
          plan: [
            { id: 's1', step: '准备环境', status: 'completed' },
            { id: 's2', step: '派 pi 实现 CLI', status: 'completed' },
          ],
        },
      },
    ]
    expect(findActiveUnfinishedPlan(completedOnly)).toBeNull()
  })

  it('filters meta-tool noise from tool run summaries while keeping fallback when all tools are meta', () => {
    expect(isNoiseMetaTool('tool_describe')).toBe(true)
    expect(isNoiseMetaTool('pi_dispatch_list')).toBe(true)
    expect(isNoiseMetaTool('terminal')).toBe(false)

    expect(summarizeToolRunNames(['tool_describe', 'terminal', 'pi_dispatch_list', 'read_file', 'pi_dispatch_start', 'patch'])).toBe('terminal · read_file · pi_dispatch_start · +1')
    expect(summarizeToolRunNames(['tool_describe', 'pi_dispatch_list'])).toBe('tool_describe · pi_dispatch_list')
  })

  it('builds prefill prompts for continuing a plan step or steering a pi task', () => {
    expect(buildContinueStepPrompt('部署 center-dispatcher')).toContain('部署 center-dispatcher')
    expect(buildSteerPiPrompt('pi:1204-184054-fyje', '修复 logs 命令')).toContain('1204-184054-fyje')
    expect(buildSteerPiPrompt('pi:1204-184054-fyje', '修复 logs 命令')).toContain('修复 logs 命令')
  })
})
