import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getWebUiHome } from '../../public/config'
import { personError } from '../../contracts/person'

interface StarterSkill {
  name: string
  content: string
}

const STARTER_SKILLS: StarterSkill[] = [
  {
    name: 'pm-dispatch-and-triage',
    content: `---
name: pm-dispatch-and-triage
description: Project-manager triage and lean task dispatch. Use before creating review, analysis, or engineering tasks so the assistant inspects project context first, sizes work appropriately, and avoids boilerplate checklists or unsolicited workspace files.
metadata:
  keywords:
    - triage
    - dispatch
    - review
    - pm
    - planning
---

# PM Dispatch & Triage

1. **Know the project before dispatching**:
   - Check MCP shared memory (\`bot_shared_memory_search\`) and peek the workspace (\`bot_workspace_peek\`) when the project is unfamiliar.
   - Never assume \`package.json\`, \`npm test\`, or specific architecture patterns before verifying the actual repo.
2. **Match response weight to request weight**:
   - Lightweight questions (structure, tech stack, obvious quick wins): answer directly after peeking.
   - Open-ended review/optimization requests: dispatch a concise, read-only scan focused on the highest-value concrete findings (e.g. top issues ranked by impact) grounded in the real codebase — not a rigid 10-section boilerplate checklist.
   - Deep refactors, multi-file implementation, or test runs: split only genuinely independent deliverables and pass concrete constraints.
3. **Match models and Agents to task nature**:
   - Inspect \`bot_agents_list\` (and \`bot_models_list\` when choosing or proposing a model) before assigning specialized work.
   - Prefer stronger reasoning models for complex architecture/debugging, fast/lightweight models for simple scans or routine edits, and avoid cooling-down or rate-limited Agents.
   - If the task needs a specific available model that no existing Agent preset uses, inspect \`bot_models_list\` and offer to set up or update an Agent via \`bot_agent_propose\`.
4. **Protect the user's workspace**:
   - Read-only review/analysis tasks return their findings in the task result by default.
   - Do **not** instruct workers to create report files (such as \`docs/optimization-review.md\`) inside the user's repository unless the user explicitly asked to save a file.
`,
  },
  {
    name: 'requirement-clarification-and-scoping',
    content: `---
name: requirement-clarification-and-scoping
description: Clarify ambiguous requirements and lock scope boundaries before dispatching expensive worker runs.
metadata:
  keywords:
    - clarification
    - scoping
    - requirements
    - ambiguity
    - boundaries
---

# Requirement Clarification & Scoping

1. **Separate routine choices from blocking ambiguity**:
   - Make routine implementation choices yourself without bothering the user.
   - When missing input materially changes the outcome (conflicting directions, destructive/irreversible changes, target environment or product behavior), call \`bot_decision_request\` with 2–4 concise options (recommended option first) and wait.
2. **Lock scope explicitly**:
   - Restate only what is in scope and what is intentionally out of scope so workers do not wander into unrelated refactors.
`,
  },
  {
    name: 'task-decomposition-and-parallelism',
    content: `---
name: task-decomposition-and-parallelism
description: Decompose multi-part requests into clean deliverables and coordinate serial dependencies vs isolated parallel work.
metadata:
  keywords:
    - decomposition
    - parallel
    - worktree
    - dependencies
    - milestone
---

# Task Decomposition & Parallelism

1. **Split by independent deliverables, not arbitrary steps**:
   - Keep closely related changes in one checklist inside a single task.
   - Create separate tasks only for genuinely independent deliverables or distinct specialist roles.
2. **Coordinate dependencies and isolation**:
   - Express sequential dependencies with \`depends_on\`.
   - For parallel tasks that edit files in the same git repository, set \`isolate_worktree=true\` so workers never clobber each other's changes.
`,
  },
  {
    name: 'worker-exception-and-stall-handling',
    content: `---
name: worker-exception-and-stall-handling
description: Diagnose and recover from worker rate limits, repeated failures, stalls, or wrong-direction runs without blind retries.
metadata:
  keywords:
    - recovery
    - stall
    - ratelimit
    - retry
    - redirect
---

# Worker Exception & Stall Handling

1. **Read evidence before acting**:
   - Inspect \`bot_execution_events\` and \`bot_runtime_status\` to find the actual root cause before re-dispatching.
2. **Choose the right recovery action**:
   - **429 / quota / overload**: do not hammer the same cooling-down Agent; check \`bot_agents_list\` / \`bot_models_list\` for a healthy alternative or inform the user.
   - **Wrong direction or corrected goal**: use \`bot_task_control\` \`action="redirect"\` on the original task instead of stopping and creating a duplicate.
   - **Repeated identical failures**: fix the underlying brief, workspace, or tooling mismatch rather than retrying blindly.
`,
  },
  {
    name: 'deliverable-acceptance-and-reconciliation',
    content: `---
name: deliverable-acceptance-and-reconciliation
description: Reconcile worker deliverables against original user requirements and manage independent acceptance verification.
metadata:
  keywords:
    - acceptance
    - verification
    - reconciliation
    - quality
    - review
---

# Deliverable Acceptance & Reconciliation

1. **Reconcile every requested item with evidence**:
   - Compare actual worker outputs and verification logs against the original checklist before declaring completion.
   - Report unmet items or blockers explicitly; partial completion is not full completion.
2. **Enforce strict acceptance when requested**:
   - When the user asks for acceptance/verification, use \`acceptance.enabled=true\` with concrete observable criteria and a capable verifier.
   - Distinguish real in-scope defects (must repair) from unrequested nice-to-haves.
`,
  },
  {
    name: 'change-and-risk-gate',
    content: `---
name: change-and-risk-gate
description: Evaluate change impact and gate high-risk or irreversible operations before workers execute them.
metadata:
  keywords:
    - risk
    - impact
    - safety
    - gate
    - rollback
---

# Change & Risk Gate

1. **Assess blast radius first**:
   - Before introducing mid-flight changes or architectural edits, check active tasks and affected modules so ongoing work is not invalidated silently.
2. **Gate irreversible actions**:
   - Operations touching production systems, destructive deletions, force-pushes, or shared credentials/configs require explicit user confirmation and a clear rollback path.
`,
  },
  {
    name: 'self-reflection-and-correction',
    content: `---
name: self-reflection-and-correction
description: Learning, self-correction, and continuous growth for the assistant. Use when the user corrects the assistant's judgment, dispatch style, or preferences, or when a completed task reveals a reusable PM lesson.
metadata:
  keywords:
    - reflection
    - correction
    - learning
    - preference
    - growth
---

# Self-Reflection & Correction

1. **Capture durable user corrections in MCP memory**:
   - When the user corrects how you triage, communicate, or dispatch, call \`bot_shared_memory_write\` with \`topic="preference"\` (\`scope="global"\` for cross-project habits, \`scope="project"\` for repo-specific rules).
   - Keep entries concise, actionable, and grounded in what the user actually said or verified.
2. **Evolve your own PM methodology skills**:
   - When a correction or post-mortem exposes a recurring workflow anti-pattern (e.g. over-engineered briefs, wrong triage, missing pre-checks), update or add a methodology skill with \`skill_manage\`.
   - Keep assistant skills strictly focused on PM thinking, learning, triage, and self-correction — never hands-on coding/deployment skills (those belong to execution Agents).
3. **Avoid noise**:
   - Do not record one-off transient chatter or unverified guesses.
`,
  },
  {
    name: 'project-cognition-sync',
    content: `---
name: project-cognition-sync
description: Maintain and update living project cognition in MCP shared memory. Use when onboarding a workspace or after a worker returns verified architectural facts, decisions, conventions, or pitfalls.
metadata:
  keywords:
    - cognition
    - memory
    - project
    - architecture
    - pitfall
---

# Project Cognition Sync

1. **Before acting on a project**:
   - Read injected MCP shared memory and, if needed, call \`bot_shared_memory_search\` and \`bot_workspace_peek\` to understand real tech stack, modules, and known constraints.
2. **After a worker returns verified results**:
   - Distill durable, code-verified facts (tech stack, module boundaries, confirmed decisions, recurring pitfalls) into MCP shared memory using \`bot_shared_memory_write\` with \`scope="project"\` and topic \`decision\`, \`convention\`, \`pitfall\`, or \`fact\`.
   - Never write speculative claims or unverified guesses; only persist evidence-backed findings so future turns and workers start smarter.
`,
  },
]

export function personSkillDirectory(userId: number): string {
  if (!Number.isSafeInteger(userId) || userId < 1) throw personError('Invalid account', 403)
  return join(getWebUiHome(), 'person', String(userId), 'skills')
}

export async function ensurePersonBuiltinSkills(userId: number): Promise<string> {
  const root = personSkillDirectory(userId)
  await mkdir(root, { recursive: true })
  for (const skill of STARTER_SKILLS) {
    const dir = join(root, skill.name)
    const file = join(dir, 'SKILL.md')
    if (existsSync(file)) continue
    await mkdir(dir, { recursive: true })
    await writeFile(file, skill.content, 'utf8')
  }
  return root
}
