import type { PersonRuntimePort } from '../modules/studio/public/person-runtime'
import { getChatRunServer } from '../modules/studio/public/chat-run'
import { logger } from '../modules/studio/public/logging'
import { codingAgentRunManager } from '../modules/coding-agents/services/runtime/run-manager'
import { requireExistingWorkspaceDirectory } from '../modules/studio/public/workspace-manager'
import { getPersonExecution, getPersonTask } from '../modules/studio/repositories/person-store'
import { memoryProject, noteAssignment, noteOutcome } from '../modules/studio/services/shared-memory/desk'
import { stampDispatchSkills } from '../modules/studio/services/shared-memory/skill-source'
import { projectSpecPromptSection } from '../modules/studio/services/person/project-spec'
import type { PersonTask } from '../modules/studio/contracts/person'

const starting = new Map<string, Promise<void>>()
const stopping = new Map<string, Promise<void>>()

export function stopPersonTask(sessionId: string): Promise<void> {
  const pending = stopping.get(sessionId)
  if (pending) return pending
  const ready = starting.get(sessionId)
  const result = Promise.resolve().then(async () => {
    // Aborting before native initialization can be ignored and let the worker start later.
    // Keep the durable intent in "stopping" until initialization either starts or fails.
    await ready
    const server = getChatRunServer()
    if (!server) throw new Error('Chat runtime unavailable')
    await server.abortSession(sessionId, 'Person task stopped', { waitForTermination: true })
  }).finally(() => stopping.delete(sessionId))
  stopping.set(sessionId, result)
  return result
}

function taskBrief(task: PersonTask): string {
  let goal = task.summary || task.title
  try {
    const parsed = JSON.parse(task.requirements_json) as { goal?: unknown }
    if (typeof parsed.goal === 'string' && parsed.goal.trim()) goal = parsed.goal
  } catch (err) {
    logger.warn({ err, taskId: task.id }, '助理任务目标无法解析，改用摘要')
  }
  return `${task.title}：${goal}`
}

function personDesk(userId: number, sessionId: string, workspace: string, profile: string) {
  if (!sessionId.startsWith('person-task-') || sessionId.startsWith('person-task-acceptance-')) return null
  const executionId = sessionId.slice('person-task-'.length)
  try {
    const run = getPersonExecution(userId, executionId)
    const task = getPersonTask(userId, run.task_id)
    return {
      owner: { kind: 'bot' as const, id: task.session_id },
      project: memoryProject(workspace),
      taskId: task.id,
      profile,
      content: taskBrief(task),
    }
  } catch (err) {
    logger.warn({ err, sessionId, userId }, '助理派发记忆未登记')
    return null
  }
}

export const executePersonTask: PersonRuntimePort['execute'] = async input => {
  const server = getChatRunServer()
  if (!server) throw new Error('Chat runtime unavailable')
  if (input.signal.aborted) throw new Error('Cancelled')
  const workspace = requireExistingWorkspaceDirectory(input.workspace)
  let ready!: () => void
  const startup = new Promise<void>(resolve => { ready = resolve })
  starting.set(input.sessionId, startup)
  const abort = () => { void stopPersonTask(input.sessionId).catch(error => logger.warn(error, 'Person native stop failed; scheduler will retry')) }
  input.signal.addEventListener('abort', abort, { once: true })
  const selection = input.selection
  const desk = personDesk(input.user.id, input.sessionId, workspace, selection.profile)
  const skillStartedAt = Date.now()
  try {
    const existing = codingAgentRunManager.getRunInfo(input.sessionId)
    if (existing && existing.workspaceDir !== workspace) codingAgentRunManager.stop(input.sessionId, { reportClosed: false })
    if (desk) await noteAssignment({ ...desk, content: desk.content })
    const result = await server.runAndWait({ session_id: input.sessionId, input: input.prompt, display_input: input.displayInput, profile: selection.profile, workspace,
      provider: selection.provider || undefined, model: selection.model, apiMode: selection.apiMode, mode: selection.mode, reasoning_effort: selection.reasoningEffort,
      source: selection.runtime === 'hermes' ? 'api_server' : selection.runtime === 'ekko' ? 'builtin_agent' : 'coding_agent',
      ...(selection.runtime !== 'hermes' ? { coding_agent_id: (selection.runtime === 'ekko' ? 'ekko-agent' : selection.runtime) as any } : {}),
      memory_write_policy: 'explicit-only', memory_recall_scopes: [], memory_write_scopes: [],
      instructions: (input.purpose === 'verification' ? 'You are an independent acceptance Agent in a fresh conversation. Verify the supplied requirements yourself, persist check evidence, and write a clear report in the language of the original request. Explain the conclusion, findings for each criterion, concrete defects and evidence paths. Report missing input/environment explicitly. Bot reads your report and records the acceptance decision. Do not repair the deliverable or change task status.'
        : input.purpose === 'development' ? 'You are the development Agent. Implement the supplied product brief and repair specific defects when asked. Deliver runnable artifacts, file paths, startup instructions and known limitations. Development build checks are allowed. Do not perform independent acceptance, final browser/screenshot reviews or return an acceptance verdict; a separate verifier owns those procedures. Tool execution approvals are handled automatically. Ask clarifying questions normally: Person coordinates answers.'
        : 'This is a task delegated by Person. Tool execution approvals are handled automatically for this task. Ask clarifying questions normally: Person coordinates answers. Work only on the supplied goal and scope. Persist the deliverable or report and verification evidence as files in the supplied workspace and report their paths. Do not claim completion without checking results.')
        + '\nFor a goal with multiple features, preserve every supplied requirement and constraint in a checklist, work through dependencies, and verify each item. Report unmet items and blockers explicitly; do not present partial completion as full completion.'
        + (selection.runtime === 'ekko' ? '' : `\nEffective workspace: ${workspace}\nThe host selected this directory. If it becomes unavailable, stop and report the error; never switch to another directory.`)
        + projectSpecPromptSection(workspace)
        + '\nDo not write shared memory. This profile was introduced by the assistant. The host records the dispatch on the assistant, and this profile cannot write that memory or the group memory. Skills you create stay on this profile; the host records which assistant and task created them.',
    }, { profile: selection.profile, user: input.user, ...(input.taskTimeoutMinutes === -1 ? {} : { timeoutMs: input.taskTimeoutMinutes * 60_000 }), approvalChoice: 'once', onEvent: (event: string, payload: Record<string, unknown>) => {
      if (event === 'run.started') ready()
      input.onEvent(event, payload)
    } })
    if (result.interrupted || input.waitForTermination) await server.waitForRunTermination(input.sessionId)
    if (desk) await noteOutcome({ ...desk, content: result.ok ? (result.output || '') : `未完成：${result.error || '没有结果'}` })
    return result
  } finally {
    if (desk) await stampDispatchSkills({ profile: selection.profile, startedAt: skillStartedAt, owner: desk.owner, taskId: desk.taskId, project: desk.project, reason: desk.content })
    ready()
    if (starting.get(input.sessionId) === startup) starting.delete(input.sessionId)
    input.signal.removeEventListener('abort', abort)
  }
}
