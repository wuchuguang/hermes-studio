import { describe, expect, it, vi } from 'vitest'
import {
  buildProjectedGroupChatHistory,
  stripMentionsForContextProjection,
} from '../../packages/server/src/modules/studio/services/group-chat/context-projection'
import { parseLlmRoutingResponse } from '../../packages/server/src/modules/studio/services/group-chat/message-routing-llm'
import {
  GroupMessageRoutingService,
  type GroupRoutingDecision,
  type GroupRoutingStorage,
} from '../../packages/server/src/modules/studio/services/group-chat/message-routing'

describe('group-chat context projection', () => {
  it('preserves emails, scoped packages, and decorators while stripping known participant mentions', () => {
    const raw = '@Coder please check @vue/core, dev@example.com and @Component before replying to @all'
    const projected = stripMentionsForContextProjection(raw, ['Coder', 'Reviewer'])
    expect(projected).toContain('@vue/core')
    expect(projected).toContain('dev@example.com')
    expect(projected).toContain('@Component')
    expect(projected).not.toContain('@Coder')
    expect(projected).not.toContain('@all')
  })

  it('projects latest task_plan revision and workspace_diff summary while filtering run_usage', () => {
    const history = buildProjectedGroupChatHistory('', [
      {
        senderId: 'agent-1',
        senderName: 'Coder',
        role: 'tool',
        tool_name: 'task_plan',
        content: JSON.stringify({
          plan_id: 'plan-1',
          revision: 1,
          execution_state: 'running',
          title: 'Fix auth',
          items: [{ title: 'Inspect login', status: 'in_progress' }],
        }),
      },
      {
        senderId: 'agent-1',
        senderName: 'Coder',
        role: 'tool',
        tool_name: 'task_plan',
        content: JSON.stringify({
          plan_id: 'plan-1',
          revision: 2,
          execution_state: 'ended',
          title: 'Fix auth',
          items: [{ title: 'Inspect login', status: 'completed' }, { title: 'Add tests', status: 'completed' }],
        }),
      },
      {
        senderId: 'agent-1',
        senderName: 'Coder',
        role: 'tool',
        tool_name: 'workspace_diff',
        content: JSON.stringify({
          kind: 'workspace_diff',
          files_changed: 2,
          files: [
            { path: 'src/auth.ts', status: 'modified', additions: 10, deletions: 2 },
            { path: 'tests/auth.test.ts', status: 'added', additions: 30, deletions: 0 },
          ],
        }),
      },
      {
        senderId: 'agent-1',
        senderName: 'Coder',
        role: 'tool',
        tool_name: 'run_usage',
        content: JSON.stringify({ runId: 'r1', inputTokens: 100, outputTokens: 50 }),
      },
    ], { agentId: 'agent-2', name: 'Reviewer', participantNames: ['Coder', 'Reviewer'] })

    expect(history).toHaveLength(2)
    expect(history[0].content).toContain('[Task Plan (ended)]')
    expect(history[0].content).toContain('[x] Add tests')
    expect(history[1].content).toContain('[Workspace Changes (2 files)]')
    expect(history[1].content).toContain('modified src/auth.ts (+10/-2)')
  })
})

describe('group-chat LLM routing parser and configurable context', () => {
  it('validates candidate whitelist and extracts handoff/loop flags from LLM JSON', () => {
    const candidates = [
      { id: 'agent-coder', name: 'Coder', description: 'Writes and fixes code' },
      { id: 'agent-ops', name: 'Ops', description: 'Handles deployments' },
    ]
    const parsed = parseLlmRoutingResponse(
      '```json\n{"target_agent_id":"agent-coder","confidence":0.93,"handoff_complete":true,"loop_detected":false}\n```',
      candidates,
      { reviewHandoff: true, detectLoop: true },
    )
    expect(parsed).toEqual({
      targetAgentId: 'agent-coder',
      confidence: 0.93,
      handoffComplete: true,
      loopDetected: false,
    })

    const unknownTarget = parseLlmRoutingResponse(
      '{"target_agent_id":"injected-agent","confidence":0.99,"handoff_complete":true,"loop_detected":false}',
      candidates,
      { reviewHandoff: true, detectLoop: true },
    )
    expect(unknownTarget?.targetAgentId).toBeNull()
  })

  it('passes configured room summary and bounded recent messages to LLM routing engine without requiring JEV', async () => {
    const saved: GroupRoutingDecision[] = []
    const receivedInputs: any[] = []
    const msg = {
      id: 'm3',
      roomId: 'room-1',
      senderId: 'u1',
      senderName: 'Alice',
      content: 'Please fix the error above',
      timestamp: 3000,
      mentions: [],
    }
    const storage: GroupRoutingStorage = {
      getRoom: () => ({
        id: 'room-1',
        summaryProfile: 'default',
        summaryProvider: 'openai',
        summaryModel: 'gpt-4o-mini',
        summaryApiMode: 'chat_completions',
        jevRoutingMode: 'suggest',
        routingEngine: 'llm',
        routingIncludeSummary: 1,
        routingContextMessages: 2,
      }),
      getMessage: () => msg,
      getRoomAgents: () => [],
      getRoomSummary: () => ({ summary: 'Current goal: fix login 500 error in auth.ts' }),
      getRecentRoutingMessages: () => [
        { senderName: 'Alice', role: 'user', content: 'Old message 1', timestamp: 1000 },
        { senderName: 'Coder', role: 'assistant', content: 'Found null pointer in auth.ts', timestamp: 2000 },
        { senderName: 'Reviewer', role: 'assistant', content: 'Needs null guard and unit test', timestamp: 2500 },
      ],
      getMessageRoutingDecision: () => null,
      saveRoutingSuggestion: (decision) => {
        saved.push(decision)
        return true
      },
      claimAndEnqueueAutoRouting: () => null,
    }

    let resolveDecision!: (decision: GroupRoutingDecision) => void
    const decided = new Promise<GroupRoutingDecision>(resolve => { resolveDecision = resolve })
    const llmRunner = vi.fn(async (input) => {
      receivedInputs.push(input)
      return {
        targetAgentId: 'agent-coder',
        confidence: 0.91,
        handoffComplete: true,
        loopDetected: false,
      }
    })

    const service = new GroupMessageRoutingService(storage, decision => resolveDecision(decision), llmRunner)
    service.schedule(msg, [{ id: 'agent-coder', name: 'Coder', description: 'Fixes code bugs' }])
    const decision = await decided
    service.close()

    expect(llmRunner).toHaveBeenCalledTimes(1)
    expect(receivedInputs[0].roomSummary).toBe('Current goal: fix login 500 error in auth.ts')
    expect(receivedInputs[0].recentMessages).toHaveLength(2)
    expect(receivedInputs[0].recentMessages[0].content).toBe('Found null pointer in auth.ts')
    expect(decision.status).toBe('suggested')
    expect(decision.targetAgentId).toBe('agent-coder')
    expect(saved).toHaveLength(1)
  })

  it('skips routing completely when room jevRoutingMode is off', async () => {
    const llmRunner = vi.fn(async () => null)
    const storage: GroupRoutingStorage = {
      getRoom: () => ({ id: 'room-1', jevRoutingMode: 'off', routingEngine: 'llm', summaryProvider: 'openai', summaryModel: 'gpt-4o-mini' }),
      getMessage: () => null,
      getRoomAgents: () => [],
      getMessageRoutingDecision: () => null,
      saveRoutingSuggestion: () => false,
      claimAndEnqueueAutoRouting: () => null,
    }
    const service = new GroupMessageRoutingService(storage, undefined, llmRunner)
    service.schedule(
      { id: 'm1', roomId: 'room-1', senderId: 'u1', senderName: 'Alice', content: 'hello', timestamp: 1000, mentions: [] },
      [{ id: 'a1', name: 'Coder', description: 'Code' }],
    )
    await new Promise(resolve => setTimeout(resolve, 20))
    service.close()
    expect(llmRunner).not.toHaveBeenCalled()
  })
})
