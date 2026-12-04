import { executePersonAcceptance } from './acceptance'
import { executeBotVerification, keepsAcceptanceOpen, finishBotVerification, expireBotAcceptances, failBotVerification, interruptBotVerification, recoverBotVerifications } from './bot-acceptance'
import { getPersonAcceptance, setPersonAcceptance, interruptPersonAcceptance, personAcceptanceSessions, recoverPersonAcceptances } from '../../repositories/person-acceptance-store'
import { personUpdated } from '../../repositories/person-updates'
import { personRuntime } from '../../public/person-runtime'
import { personError } from '../../contracts/person'
import { personExecutionSessionId } from '../../contracts/person-session'
import type { PersonExecution, PersonInteraction } from '../../contracts/person'
import type { ContentBlock } from '../../contracts/runs/session'
import { personDb, personTransaction, personSettings, getPersonExecution, getPersonTask, setPersonExecution, personEvent,
  addPersonInteraction, answerPersonInteraction, promotePersonFollowups, enqueuePersonExecution } from '../../repositories/person-store'
import { personUser, validatePersonSelection } from './catalog'
import { isPluginAgentId } from '../agents/registry'
import { runPersonModel } from './model'
import { personTools, personTool } from './tools'
import { acknowledgePersonStop, personRunSignal, releasePersonRun } from './tasks'
import { tickPersonSchedules } from './schedules'
import { TRANSIENT_RETRY_MAX, planTransientRetry, forgetTransientRetries } from './transient-retry'
import { noteAgentRunStarted, noteAgentRunEnded, noteAgentRetry } from './agent-status'
import { deliverPersonResults, readyPersonDelivery } from './delivery'
import { logger } from '../../public/logging'
import { requirePersonSession } from '../../repositories/person-session-store'
import { requirePersonWorkspace } from './workspace'
import { personRequirements } from '../../contracts/person-flow'
import { assertPersonStageTask } from '../../repositories/person-stage-store'
import { deliverPersonStages, recoverPersonStages } from './stage-flows'
import { personTaskPrompt } from './task-prompt'
import { dispatchPersonInsertion } from './task-queue'
import { advanceAutomaticAcceptances } from './automatic-acceptance'
import { advancePersonRedirects, assertPersonRedirectConversation } from './task-redirection'
import { recoverStageConfirmations, tickStageConfirmations, stopStageConfirmations } from './stage-confirmation'
import { unresolvedTaskDependencies, getExecutionDiagnostics, getExecutionCostUsd } from './runtime-status'
import { runProjectQualityGate } from './quality-gate'

const active = new Map<string, { run: PersonExecution; abort: AbortController }>()
const busyTasks = new Set<string>()
const coordinating = new Set<string>()
let timer: ReturnType<typeof setInterval> | undefined
let ticking = false

function current(run: PersonExecution) {
  assertPersonStageTask(run.owner_user_id,run.task_id)
  const actual = getPersonExecution(run.owner_user_id, run.id)
  const task = getPersonTask(run.owner_user_id, run.task_id)
  requirePersonSession(run.owner_user_id, task.session_id)
  if (actual.generation !== run.generation || ['stopping','interrupted','failed','finished'].includes(actual.state)
    || task.status !== 'open' || task.requirements_revision !== run.requirements_revision) throw personError('Execution is no longer current', 409)
  return actual
}
async function deliver(run: PersonExecution, question: PersonInteraction, answer: string, actor: 'user' | 'person') {
  current(run)
  const accepted = answerPersonInteraction(run.owner_user_id, question.id, question.revision, answer, actor)
  if (!await personRuntime().answer(run.session_id, question.native_id, answer, question.kind === 'approval')) {
    personEvent(run, 'answer.undelivered', { interaction_id: question.id })
    throw personError('Original question expired; resume from the saved answer', 409)
  }
  current(run)
  personDb().prepare("UPDATE person_executions SET state='running',updated_at=? WHERE id=? AND generation=? AND state IN ('waiting_person','waiting_user','waiting_approval')").run(Date.now(),run.id,run.generation)
  personEvent(run, 'answer.delivered', { interaction_id: question.id, actor, answer: accepted.answer })
}
export async function replyPersonQuestion(userId: number, id: string, revision: number, answer: string) {
  const question = personDb().prepare('SELECT * FROM person_interactions WHERE id=? AND owner_user_id=?').get(id, userId) as unknown as PersonInteraction | undefined
  if (!question || question.revision !== revision || question.state !== 'pending') throw personError('Question expired or changed', 409)
  if (question.kind === 'approval') {
    const choices = JSON.parse(question.choices_json) as string[]
    if (!choices.includes(answer) || !['once','session','deny'].includes(answer)) throw personError('Unsupported approval choice')
  }
  const run = getPersonExecution(userId, question.execution_id)
  await deliver(run, question, answer, 'user')
  return { delivered: true }
}
async function coordinate(run: PersonExecution, nativeId: string, questionText: string, choices: string[], signal: AbortSignal) {
  current(run)
  const question = addPersonInteraction(run.owner_user_id, run, nativeId, questionText.slice(0,4000), choices.slice(0,5), 'question')
  if (question.state !== 'pending') return
  setPersonExecution(current(run), 'waiting_person')
  let decision: { answer?: string; escalation?: string } | undefined
  const tools = personTools(run.owner_user_id, 'coordinator', run.task_id)
  tools.push(personTool('bot_interaction_reply', 'Answer this worker question from existing requirements or retrieved facts; escalate only missing user intent or expanded scope.', {
    answer: { type: 'string' }, escalation: { type: 'string' }, basis: { type: 'string' },
  }, ['basis'], async args => {
    current(run)
    const answer = typeof args.answer === 'string' ? args.answer.trim().slice(0,4000) : ''
    const escalation = typeof args.escalation === 'string' ? args.escalation.trim().slice(0,2000) : ''
    if ((!answer && !escalation) || (answer && escalation)) throw personError('Provide either answer or escalation')
    decision = { answer, escalation }; personEvent(run, 'person.decision', { ...decision, basis: String(args.basis || '').slice(0,2000) })
    return { recorded: true }
  }))
  const task = getPersonTask(run.owner_user_id, run.task_id)
  const decisions = personDb().prepare("SELECT substr(question,1,300) AS question,substr(answer,1,600) AS answer,answered_by FROM person_interactions WHERE execution_id IN (SELECT id FROM person_executions WHERE task_id=? AND session_id=? AND requirements_revision=?) AND state='answered' ORDER BY created_at DESC LIMIT 6").all(task.id,run.session_id,run.requirements_revision)
  await runPersonModel(run.owner_user_id, 'coordinator', [{ role: 'user', content: JSON.stringify({ task: { title: task.title, requirements: JSON.parse(task.requirements_json) }, question: question.question, current_input: run.input_json ? JSON.parse(run.input_json) : undefined, choices, decisions }) }], tools, signal,
    'You answer a delegated agent on behalf of Person within the existing task scope. Use bot_interaction_reply once. Read relevant evidence when needed. Do not ask the human about routine implementation choices.',
    event => personEvent(run, 'coordinator.event', event), () => { current(run); requirePersonWorkspace(run.workspace) }, task.session_id, run.workspace)
  current(run)
  const pending = personDb().prepare("SELECT id FROM person_interactions WHERE id=? AND revision=? AND state='pending'").get(question.id,question.revision)
  if (!pending) return
  if (decision?.answer) await deliver(run, question, decision.answer, 'person')
  else {
    if (decision?.escalation) personDb().prepare("UPDATE person_interactions SET question=? WHERE id=? AND state='pending'").run(decision.escalation, question.id)
    setPersonExecution(current(run), 'waiting_user')
  }
}

async function execute(run: PersonExecution, abort: AbortController) {
  const userId = run.owner_user_id
  let workspaceError: Error | undefined
  // Agent status is keyed by the execution's selection; only count a run once its runtime actually started.
  let statusStarted = false
  const agentSelection = (() => { try { return JSON.parse(run.selection_json) } catch { return {} } })()
  const heartbeat = setInterval(() => {
    try {
      current(run)
      try { requirePersonWorkspace(run.workspace) }
      catch (error) { workspaceError = error as Error; throw error }
      const account = personUser(userId)
      const selection = JSON.parse(run.selection_json)
      if (account.role !== 'super_admin' && (!account.profiles.includes(selection.profile) || selection.mode === 'global' && !isPluginAgentId(selection.runtime))) throw personError('Execution permission revoked', 403)
      personDb().prepare('UPDATE person_executions SET lease_until=? WHERE id=? AND generation=?').run(Date.now() + 90_000, run.id, run.generation)
    } catch (error) { abort.abort(error) }
  }, 15000)
  heartbeat.unref()
  try {
    const selection = JSON.parse(run.selection_json)
    await validatePersonSelection(userId, selection)
    const task = getPersonTask(userId, run.task_id)
    const workspace = requirePersonWorkspace(run.workspace)
    current(run)
    // Legacy bindings may be symlinks. Artifact authorization must retain the
    // physical directory admitted for this execution even if that link moves.
    if (run.workspace !== workspace) {
      personDb().prepare('UPDATE person_executions SET workspace=? WHERE id=? AND generation=?').run(workspace, run.id, run.generation)
      run.workspace = workspace
    }
    personDb().prepare('UPDATE sessions SET workspace=? WHERE id=? AND CAST(studio_user_id AS TEXT)=?').run(workspace, run.session_id, String(userId))
    const decisions = personDb().prepare("SELECT question,answer,answered_by FROM person_interactions WHERE execution_id IN (SELECT id FROM person_executions WHERE task_id=? AND session_id=? AND requirements_revision=?) AND state='answered' ORDER BY created_at DESC LIMIT 10").all(task.id,run.session_id,run.requirements_revision) as unknown as Pick<PersonInteraction, 'question' | 'answer' | 'answered_by'>[]
    const requirements = personRequirements(task)
    const description = personTaskPrompt(task, decisions)
    const input = run.input_json ? JSON.parse(run.input_json) as ContentBlock[] : undefined
    const corrected = !!personDb().prepare("SELECT 1 FROM person_task_redirects WHERE task_id=? AND execution_id=? AND requirements_revision=? AND state='completed'")
      .get(task.id,run.id,run.requirements_revision)
    if (corrected) assertPersonRedirectConversation(run)
    // A new conversation needs its task brief; an existing one already has that context.
    const prompt = input
      ? corrected ? [{ type:'text' as const,text:`The user has replaced the previous requirements for this same task. Continue in this conversation using the complete current brief below. Earlier conflicting goals and decisions are superseded; preserve applicable context and artifacts.\n\n${personTaskPrompt(task,[])}` },...input]
        : run.session_id === personExecutionSessionId(run.id) ? [{ type: 'text' as const, text: description }, ...input] : input
      : description
    current(run)
    const executeTask = requirements.verification_for ? executeBotVerification : executePersonAcceptance
    const result = await executeTask(run, { user: personUser(userId), selection, sessionId: run.session_id, workspace, prompt, displayInput: corrected ? input : input ? undefined : description, signal: abort.signal,
      taskTimeoutMinutes: personSettings(userId).settings.taskTimeoutMinutes,
      onEvent: (kind, payload) => {
        try { requirePersonWorkspace(workspace) }
        catch (error) { workspaceError = error as Error; abort.abort(error); return }
        try {
          current(run)
          if (!kind.endsWith('.delta')) personEvent(run, kind, payload)
          if (kind === 'run.started') { setPersonExecution(current(run), 'running'); statusStarted = true; noteAgentRunStarted(agentSelection) }
          // The runtime automatically handles approvals; only real questions need coordination.
          if (kind === 'clarify.requested') {
            const id = String(payload.clarify_id || '')
            const questionKey = `${run.id}:${id}`
            if (!id || coordinating.has(questionKey)) return
            coordinating.add(questionKey)
            void coordinate(run, id, String(payload.question || payload.description || 'Input required'), Array.isArray(payload.choices) ? payload.choices.map(String) : [], abort.signal)
              .catch(error => {
                try {
                  const actual = current(run)
                  if (actual.state === 'waiting_person') setPersonExecution(actual, 'waiting_user')
                  personEvent(run, 'coordinator.failed', { error: String(error) })
                } catch { /* stale run */ }
              }).finally(() => coordinating.delete(questionKey))
          }
        } catch { /* Late native events must not revive a cancelled run. */ }
      },
    }, () => { current(run); requirePersonWorkspace(workspace) })
    if (workspaceError) throw workspaceError
    current(run)
    const latestRun = current(run)
    if (result.interrupted && latestRun.insertion_queue_id) {
      personTransaction(() => {
        setPersonExecution(current(run), 'interrupted', { output: result.output || '', error: '' })
        personDb().prepare("UPDATE person_deliveries SET state='cancelled',updated_at=? WHERE execution_id=? AND state IN ('waiting','pending','queued')").run(Date.now(), run.id)
        if (run.occurrence_id) personDb().prepare("UPDATE person_occurrences SET state='interrupted' WHERE id=?").run(run.occurrence_id)
      })
      return // The selected durable follow-up owns the next run and its result delivery.
    }
    if (!result.ok) {
      if (result.output) personDb().prepare('UPDATE person_executions SET output=? WHERE id=? AND generation=?').run(result.output,run.id,run.generation)
      throw new Error(result.error || 'Execution failed')
    }
    let output = (result.output || '').slice(0,2_000_000)
    let gateAutoRepaired = false
    if (!requirements.verification_for) {
      const gate = await runProjectQualityGate(workspace).catch(() => null)
      if (gate?.configured) {
        current(run)
        personEvent(run, 'run.quality_gate', { passed: gate.passed, checks: gate.checks.map(c => ({ name: c.name, exit_code: c.exit_code, passed: c.passed })) })
        if (!gate.passed) {
          const priorGateFails = Number((personDb().prepare("SELECT COUNT(*) AS n FROM person_events e JOIN person_executions x ON x.id=e.execution_id WHERE x.task_id=? AND x.requirements_revision=? AND e.kind='run.quality_gate' AND json_extract(e.payload,'$.passed')=0").get(task.id, run.requirements_revision) as { n?: number } | undefined)?.n || 0)
          if (priorGateFails <= gate.max_auto_retries) {
            gateAutoRepaired = true
            const failedSummary = gate.checks.filter(c => !c.passed).map(c => `- ${c.name} (${c.bin} ${c.args.join(' ')}, exit=${c.exit_code}):\n${c.output.slice(-1500)}`).join('\n\n')
            const repairPrompt = `## L1 Mechanical Quality Gate Failed (auto-repair ${priorGateFails}/${gate.max_auto_retries})\nFix the failing checks below in the workspace and re-verify before reporting completion:\n\n${failedSummary}`
            personTransaction(() => {
              setPersonExecution(current(run), 'finished', { output: `${output}${gate.summary_markdown}`.slice(0, 2_000_000) })
              if (statusStarted) { noteAgentRunEnded(agentSelection); statusStarted = false }
              personDb().prepare("UPDATE person_deliveries SET state='cancelled',error='auto-repaired by L1 quality gate',updated_at=? WHERE execution_id=?").run(Date.now(), run.id)
              enqueuePersonExecution(getPersonTask(userId, task.id), run.occurrence_id, [{ type: 'text', text: repairPrompt }], true, run.session_id)
            })
          } else {
            output = `${output}${gate.summary_markdown}`.slice(0, 2_000_000)
            throw new Error(`L1 quality gate failed after ${gate.max_auto_retries} auto-repair attempts`)
          }
        } else if (gate.summary_markdown) {
          output = `${output}${gate.summary_markdown}`.slice(0, 2_000_000)
        }
      }
    }
    if (!gateAutoRepaired) {
      personTransaction(() => {
        setPersonExecution(current(run), 'finished', { output })
        if (statusStarted) { noteAgentRunEnded(agentSelection); statusStarted = false }
        // 任务的更新执行已完成: 更早的未完成执行(如重启时被中断的那个)不再回调, 避免经理多报一段"中断无输出"
        personDb().prepare("UPDATE person_deliveries SET state='cancelled',error='superseded by a newer execution',updated_at=? WHERE state IN ('waiting','pending') AND execution_id IN (SELECT id FROM person_executions WHERE task_id=? AND id<>? AND created_at<? AND state IN ('interrupted','failed'))").run(Date.now(), task.id, run.id, run.created_at)
        const scheduled = personDb().prepare("SELECT id FROM person_schedules WHERE task_id=? AND state IN ('active','paused')").get(task.id)
        const pending = getPersonTask(userId, task.id).pending_count
        const needsAcceptance = keepsAcceptanceOpen(task,run)
        personDb().prepare("UPDATE session_tasks SET status=?,completion_evidence=?,completed_at=?,updated_at=?,revision=revision+1 WHERE id=?")
          .run(scheduled || pending || needsAcceptance || (requirements.flow && !requirements.flow.completed) ? 'open' : 'completed', output.slice(0,2000), scheduled || pending || needsAcceptance || (requirements.flow && !requirements.flow.completed) ? null : Date.now(), Date.now(), task.id)
        finishBotVerification(run)
        if (run.occurrence_id) personDb().prepare('UPDATE person_occurrences SET state=? WHERE id=?').run(needsAcceptance?'awaiting_acceptance':'finished',run.occurrence_id)
        if (requirements.quiet_on_success && !needsAcceptance && !requirements.flow && !pending) {
          personDb().prepare("UPDATE person_deliveries SET state='handled',updated_at=? WHERE execution_id=? AND state='waiting'").run(Date.now(), run.id)
        }
      })
    }
  } catch (error) {
    try {
      const actual = current(run)
      const rawReason = error instanceof Error ? error.message : 'Task failed'
      // 429/限流/5xx/网络抖动: 带退避放回 queued, 调度器到点重新认领, 不让一个 Agent 的额度卡住整个 Bot
      const plan = planTransientRetry(run.id, rawReason)
      if (plan.transient && plan.retry_at) {
        if (statusStarted) noteAgentRunEnded(agentSelection)
        statusStarted = false
        noteAgentRetry(agentSelection, plan.retry_at, rawReason)
        personDb().prepare("UPDATE person_executions SET state='queued',lease_until=?,updated_at=? WHERE id=? AND generation=?").run(plan.retry_at, Date.now(), run.id, run.generation)
        personEvent(run, 'run.retry_scheduled', { attempt: plan.attempt, max: TRANSIENT_RETRY_MAX, retry_at: plan.retry_at, error: rawReason })
        return
      }
      const reason = plan.transient ? `${rawReason} (transient provider error; gave up after ${TRANSIENT_RETRY_MAX} retries)` : rawReason
      failBotVerification(run,reason)
      const acceptance = getPersonAcceptance(run.id)
      if (acceptance && !['passed','failed','blocked','interrupted'].includes(acceptance.state)) setPersonAcceptance(run,'blocked',reason)
      setPersonExecution(actual, 'failed', { error: reason })
      if (run.occurrence_id) personDb().prepare("UPDATE person_occurrences SET state='failed' WHERE id=?").run(run.occurrence_id)
      if (statusStarted) { noteAgentRunEnded(agentSelection, reason); statusStarted = false }
    } catch { /* cancellation wins */ }
  } finally {
    const latest = personDb().prepare('SELECT * FROM person_executions WHERE owner_user_id=? AND id=?').get(userId, run.id) as unknown as PersonExecution | undefined
    if (latest && ['failed','finished','interrupted'].includes(latest.state)) personDb().prepare("UPDATE person_interactions SET state='expired',revision=revision+1 WHERE execution_id=? AND state='pending'").run(run.id)
    if (latest && ['failed','finished','interrupted'].includes(latest.state)) {
      forgetTransientRetries(run.id)
      if (latest.state === 'interrupted') {
        personEvent(latest, 'run.interrupted', {
          execution_id: latest.id,
          error: latest.error || 'Execution interrupted; inspect and explicitly continue',
        })
      }
      readyPersonDelivery(latest)
    }
    personUpdated(userId)
    clearInterval(heartbeat); active.delete(run.id); busyTasks.delete(run.task_id); releasePersonRun(run.id)
  }
}

export async function tickPersonWork() {
  if (ticking) return
  ticking = true
  try {
    advancePersonRedirects()
    expireBotAcceptances()
    await advanceAutomaticAcceptances()
    await deliverPersonResults()
    await deliverPersonStages()
    tickStageConfirmations()
    promotePersonFollowups()
    tickPersonSchedules()
    const db = personDb()
    const inserting = db.prepare("SELECT * FROM person_executions WHERE insertion_phase='requesting' AND state IN ('starting','running','waiting_person','waiting_user','waiting_approval')").all() as unknown as PersonExecution[]
    for (const run of inserting) void dispatchPersonInsertion(run).catch(error => logger.warn(error, 'Person queue insertion dispatch failed'))
    const stopping = db.prepare("SELECT * FROM person_executions WHERE state='stopping' LIMIT 30").all() as unknown as PersonExecution[]
    for (const run of stopping) {
      // A slow native acknowledgement must not block unrelated tasks or schedules.
      void acknowledgePersonStop(run).catch(error => logger.warn(error, 'Person stop acknowledgement failed; intent retained'))
    }
    // Stall & Cost auto-guards for active running executions
    const nowMs = Date.now()
    for (const [execId, entry] of active.entries()) {
      const liveRun = db.prepare('SELECT * FROM person_executions WHERE id=? AND state=?').get(execId, 'running') as unknown as PersonExecution | undefined
      if (!liveRun) continue
      const cfg = personSettings(liveRun.owner_user_id).settings
      const stallLimitMin = Number(cfg.stallTimeoutMinutes || 0)
      if (stallLimitMin > 0) {
        const diag = getExecutionDiagnostics(liveRun.owner_user_id, liveRun.id, nowMs)
        if (diag && diag.stall_seconds >= stallLimitMin * 60) {
          const reason = `Auto-paused by stall guard (${diag.stall_seconds}s without new events; last=${diag.last_event_kind || 'start'})`
          const fenced = db.prepare("UPDATE person_executions SET state='stopping',generation=generation+1,error=?,updated_at=? WHERE id=? AND generation=? AND state='running'")
            .run(reason, nowMs, liveRun.id, liveRun.generation)
          if (fenced.changes) {
            personEvent(liveRun, 'run.stall_guard_triggered', { stall_seconds: diag.stall_seconds, limit_minutes: stallLimitMin, last_event_kind: diag.last_event_kind })
            entry.abort.abort(new Error(reason))
            continue
          }
        }
      }
      const maxCost = Number(cfg.maxTaskCostUsd || 0)
      if (maxCost > 0) {
        const spent = getExecutionCostUsd(liveRun.session_id)
        if (spent >= maxCost) {
          const reason = `Auto-paused by cost budget guard ($${spent.toFixed(4)} >= $${maxCost.toFixed(2)})`
          const fenced = db.prepare("UPDATE person_executions SET state='stopping',generation=generation+1,error=?,updated_at=? WHERE id=? AND generation=? AND state='running'")
            .run(reason, nowMs, liveRun.id, liveRun.generation)
          if (fenced.changes) {
            personEvent(liveRun, 'run.cost_guard_triggered', { spent_usd: spent, limit_usd: maxCost })
            entry.abort.abort(new Error(reason))
          }
        }
      }
    }
    // Lost workers are visible as interrupted, never silently counted as running.
    const expired = db.prepare("SELECT * FROM person_executions WHERE state IN ('starting','running','waiting_person','waiting_user','waiting_approval') AND lease_until<?").all(Date.now()) as unknown as PersonExecution[]
    for (const run of expired) {
      if (active.has(run.id)) continue
      interruptPersonAcceptance(run,'Execution lease expired; inspect and explicitly continue')
      const fenced = db.prepare("UPDATE person_executions SET state='stopping',generation=generation+1,error='Execution interrupted; inspect and resume',updated_at=? WHERE id=? AND generation=? AND lease_until<?").run(Date.now(), run.id, run.generation, Date.now())
      if (!fenced.changes) continue
      db.prepare("UPDATE person_interactions SET state='expired',revision=revision+1 WHERE execution_id=? AND state='pending'").run(run.id)
    }
    const queued = db.prepare(`SELECT e.* FROM person_executions e JOIN session_tasks t ON t.id=e.task_id
      WHERE e.state='queued' AND e.requirements_revision=t.requirements_revision
      AND (e.lease_until IS NULL OR e.lease_until<=${Date.now()})
      AND NOT EXISTS(SELECT 1 FROM person_task_redirects r WHERE r.task_id=t.id AND r.state IN ('waiting','cancelling')) ORDER BY e.created_at`).all() as unknown as PersonExecution[]
    for (const next of queued) {
      if (active.size >= 12) break
      if (busyTasks.has(next.task_id)) continue
      try {
        const queuedTask = getPersonTask(next.owner_user_id, next.task_id)
        if (unresolvedTaskDependencies(next.owner_user_id, queuedTask).length > 0) continue
      } catch { continue }
      const count = Number((db.prepare("SELECT COUNT(*) AS n FROM person_executions WHERE owner_user_id=? AND state IN ('starting','running','waiting_person','waiting_user','waiting_approval','stopping')").get(next.owner_user_id) as { n: number }).n)
      if (count >= personSettings(next.owner_user_id).settings.maxConcurrentTasks) continue
      const claim = db.prepare("UPDATE person_executions SET state='starting',generation=generation+1,lease_until=?,updated_at=? WHERE id=? AND state='queued'").run(Date.now() + 90_000, Date.now(), next.id)
      if (!claim.changes) continue
      const run = getPersonExecution(next.owner_user_id, next.id)
      const abort = personRunSignal(run)
      active.set(run.id, { run, abort }); busyTasks.add(run.task_id)
      void execute(run, abort)
    }
  } finally { ticking = false }
}
export function startPersonWork() {
  if (timer) return
  recoverPersonAcceptances()
  recoverBotVerifications()
  recoverPersonStages()
  recoverStageConfirmations()
  resumeLostPersonRuns()
  // Queue entries are process-local; recover delivery receipts after restart.
  personDb().prepare("UPDATE person_deliveries SET state='pending',error='' WHERE state='queued'").run()
  personDb().prepare("UPDATE person_deliveries SET state='pending' WHERE state='waiting' AND execution_id IN (SELECT id FROM person_executions WHERE state IN ('finished','failed','interrupted'))").run()
  timer = setInterval(() => { void tickPersonWork().catch(error => logger.warn(error, 'Person scheduler failed')) }, 3000)
  timer.unref()
}
/**
 * Executions that were live when the process died are re-queued once (same session, same brief), so the
 * worker continues its conversation after a deploy instead of needing a manual continue. Marked via the error
 * column so a crash loop never auto-resumes the same run twice; the second time it stays interrupted.
 */
function resumeLostPersonRuns() {
  const db = personDb()
  const lost = db.prepare("SELECT id, owner_user_id FROM person_executions WHERE state IN ('starting','running') AND insertion_phase IS NULL AND (error IS NULL OR error NOT LIKE '%resumed after restart%') AND task_id IN (SELECT id FROM session_tasks WHERE status='open')").all() as Array<{ id: string; owner_user_id: number }>
  for (const { id, owner_user_id } of lost) {
    const changed = db.prepare("UPDATE person_executions SET state='queued',generation=generation+1,lease_until=NULL,error='resumed after restart',updated_at=? WHERE id=? AND state IN ('starting','running')").run(Date.now(), id)
    if (!changed.changes) continue
    const run = getPersonExecution(owner_user_id, id)
    personEvent(run, 'run.resumed_after_restart', {})
    logger.info({ execution: id }, 'Person execution re-queued after restart')
  }
}
/** Wait briefly for live runs to finish before stopPersonWork() interrupts them (bounded by the shutdown deadline). */
export function drainPersonRuns(timeoutMs = Number(process.env.HERMES_PERSON_SHUTDOWN_DRAIN_MS) || 5_000) {
  const deadline = Date.now() + timeoutMs
  return new Promise<void>(resolve => {
    const check = () => {
      if (!active.size || Date.now() >= deadline) return resolve()
      setTimeout(check, 500).unref()
    }
    check()
  })
}
export async function stopPersonWork() {
  if (timer) clearInterval(timer); timer = undefined
  if (active.size) logger.info({ active: active.size }, 'Person shutdown: waiting for live runs')
  await drainPersonRuns()
  await stopStageConfirmations()
  for (const { run, abort } of active.values()) {
    personDb().prepare("UPDATE person_executions SET state='interrupted',generation=generation+1 WHERE id=? AND generation=?").run(run.id, run.generation)
    interruptPersonAcceptance(run,'Studio stopped during acceptance; inspect and explicitly continue')
    interruptBotVerification(run,'Studio stopped during verification; inspect and explicitly continue')
    abort.abort(); for (const session of personAcceptanceSessions(run)) await personRuntime().stop(session)
  }
}
