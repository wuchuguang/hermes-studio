import type { Message } from '@/stores/hermes/chat'
import type { TaskPlanSnapshot } from '@/utils/task-plan'

export type PiCallbackOutcome = 'completed' | 'timed_out' | 'failed' | 'interrupted'

export interface ParsedPiCallback {
  taskId: string
  subagentId: string
  outcome: PiCallbackOutcome
  raw: string
}

const PI_CALLBACK_PATTERN = /^(?:📥\s*)?pi task\s+([A-Za-z0-9_.:-]+)\s+(?:finished\s*\(([^)]+)\)|(finished|completed|timed_out|failed|interrupted|stopped))(?:\.|\s|$)/i

export function parsePiCallbackMessage(text?: string | null): ParsedPiCallback | null {
  const trimmed = String(text || '').trim()
  if (!trimmed) return null
  const match = trimmed.match(PI_CALLBACK_PATTERN)
  if (!match) return null
  const taskId = match[1]?.trim()
  if (!taskId) return null
  const rawOutcome = (match[2] || match[3] || '').trim().toLowerCase()
  let outcome: PiCallbackOutcome = 'completed'
  if (rawOutcome === 'timed_out' || rawOutcome === 'timeout') outcome = 'timed_out'
  else if (rawOutcome === 'failed' || rawOutcome === 'error') outcome = 'failed'
  else if (rawOutcome === 'interrupted' || rawOutcome === 'stopped') outcome = 'interrupted'
  return {
    taskId,
    subagentId: taskId.startsWith('pi:') ? taskId : `pi:${taskId}`,
    outcome,
    raw: trimmed,
  }
}

export interface ActiveUnfinishedPlanSummary {
  plan: TaskPlanSnapshot
  completed: number
  total: number
  currentStep: TaskPlanSnapshot['plan'][number]
}

export function findActiveUnfinishedPlan(messages: ReadonlyArray<Message>): ActiveUnfinishedPlanSummary | null {
  let latest: TaskPlanSnapshot | null = null
  for (const message of messages) {
    if (!message.taskPlan) continue
    if (!latest || message.taskPlan.updated_at >= latest.updated_at) {
      latest = message.taskPlan
    }
  }
  if (!latest) return null
  const completed = latest.plan.filter(step => step.status === 'completed').length
  if (completed >= latest.plan.length) return null
  const currentStep = latest.plan.find(step => step.status === 'in_progress')
    || latest.plan.find(step => step.status === 'pending')
    || latest.plan[0]
  if (!currentStep) return null
  return {
    plan: latest,
    completed,
    total: latest.plan.length,
    currentStep,
  }
}

const NOISE_META_TOOLS = new Set([
  'tool_describe',
  'pi_dispatch_list',
  'ekko_studio_list_session_tasks',
  'mcp__ekko_studio_interaction__ekko_studio_list_session_tasks',
])

export function isNoiseMetaTool(toolName?: string | null): boolean {
  const name = String(toolName || '').trim()
  if (!name) return false
  return NOISE_META_TOOLS.has(name)
}

export function summarizeToolRunNames(toolNames: ReadonlyArray<string | undefined | null>, maxVisible = 3): string {
  const uniqueAll = [...new Set(toolNames.map(name => String(name || '').trim()).filter(Boolean))]
  if (!uniqueAll.length) return ''
  const meaningful = uniqueAll.filter(name => !isNoiseMetaTool(name))
  const chosen = meaningful.length > 0 ? meaningful : uniqueAll
  const visible = chosen.slice(0, maxVisible).join(' · ')
  return chosen.length > maxVisible ? `${visible} · +${chosen.length - maxVisible}` : visible
}

export function buildContinueStepPrompt(stepText: string): string {
  const clean = stepText.trim()
  return clean ? `请继续执行计划中的这一步，完成后记得更新任务计划状态：${clean}` : ''
}

export function buildSteerPiPrompt(taskId: string, goal?: string): string {
  const cleanId = taskId.replace(/^pi:/, '').trim()
  const goalSuffix = goal?.trim() ? `（目标：${goal.trim()}）` : ''
  return `请针对 pi 任务 ${cleanId}${goalSuffix} 补充指令/继续处理：`
}

export const CHAT_PREFILL_INPUT_EVENT = 'hermes:chat-prefill-input'

export function dispatchChatPrefillInput(text: string): void {
  if (typeof window === 'undefined' || !text.trim()) return
  window.dispatchEvent(new CustomEvent<{ text: string }>(CHAT_PREFILL_INPUT_EVENT, { detail: { text } }))
}
