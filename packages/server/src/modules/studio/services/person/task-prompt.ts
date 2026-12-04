import type { PersonInteraction, PersonTask } from '../../contracts/person'
import { personRequirements } from '../../contracts/person-flow'

export function personTaskPrompt(
  task: Pick<PersonTask, 'title' | 'requirements_json'>,
  decisions: Pick<PersonInteraction, 'question' | 'answer' | 'answered_by'>[],
): string {
  const { goal, handoff, acceptance } = personRequirements(task)
  const isChinese = /[\u4e00-\u9fff]/.test(`${task.title}\n${goal}`)
  const workspaceNote = isChinese
    ? '## 工作目录说明\n\n当前工作目录即本任务的工作区，请优先使用相对路径。若某个工具提示未检测到项目/Git 根目录，或同一工具连续两次以相同方式失败，请停止重试并改用其他可用工具。'
    : '## Working directory\n\nYour working directory is this task\'s workspace; use relative paths inside it. If a tool reports that no project/git root was detected, or any tool fails the same way twice, stop calling it and continue with the tools that work — never retry a failing tool in a loop.'
  const sections = [`# ${task.title}`, goal, workspaceNote]
  if (acceptance) sections.push('## Development handoff\n\nDeliver runnable artifacts, their paths, startup instructions and known limitations. Your assignment is implementation and development checks. The host assigns independent acceptance to a separate verifier; do not perform or report that acceptance.')
  if (handoff) {
    const context = [
      handoff.execution_id ? `Source execution: ${handoff.execution_id}` : '',
      handoff.message,
      handoff.output ? `### Previous result\n\n${handoff.output}` : '',
    ].filter(Boolean)
    if (context.length) sections.push(`## Previous stage handoff\n\n${context.join('\n\n')}`)
  }
  if (decisions.length) {
    sections.push(`## Answered questions\n\n${decisions.map(decision =>
      `### ${decision.question}\n\nAnswer (${decision.answered_by}): ${decision.answer}`,
    ).join('\n\n')}`)
  }
  return sections.join('\n\n')
}
