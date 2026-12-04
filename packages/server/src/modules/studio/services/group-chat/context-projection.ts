import type { StoredMessage } from './types'
import { ALL_AGENTS_MENTION, escapeMentionName } from './mention-routing'

export type GroupHistoryMessage = { role: 'user' | 'assistant'; content: string }

export type ProjectableGroupChatMessage = Pick<
    StoredMessage,
    'senderId' | 'senderName' | 'content' | 'role' | 'tool_calls' | 'tool_name'
>

export type GroupChatProjectionAgent = {
    agentId?: string
    socketId?: string
    name: string
    participantNames?: string[]
}

export function isWorkspaceDiffToolMessage(message: Pick<ProjectableGroupChatMessage, 'role' | 'tool_name'>): boolean {
    return String(message.role || '') === 'tool' && String(message.tool_name || '') === 'workspace_diff'
}

export function isTaskPlanToolMessage(message: Pick<ProjectableGroupChatMessage, 'role' | 'tool_name'>): boolean {
    return String(message.role || '') === 'tool' && String(message.tool_name || '') === 'task_plan'
}

function summarizeWorkspaceDiff(content: string): string | null {
    try {
        const payload = JSON.parse(content) as {
            kind?: string
            files_changed?: number
            files?: Array<{ path?: string; status?: string; additions?: number; deletions?: number }>
        }
        if (!payload || payload.kind !== 'workspace_diff') return null
        const files = Array.isArray(payload.files) ? payload.files : []
        const total = Number(payload.files_changed || files.length || 0)
        if (total <= 0 && files.length === 0) return null
        const preview = files.slice(0, 15).map((file) => {
            const path = String(file.path || '').trim()
            if (!path) return null
            const status = String(file.status || 'modified')
            const add = Number(file.additions || 0)
            const del = Number(file.deletions || 0)
            return `${status} ${path} (+${add}/-${del})`
        }).filter(Boolean)
        const extra = files.length > 15 ? `, ...+${files.length - 15} more` : ''
        const body = preview.length > 0 ? `${preview.join(', ')}${extra}` : `${total} file(s) changed`
        return `[Workspace Changes (${total || files.length} files)]: ${body}`
    } catch {
        return null
    }
}

function summarizeTaskPlan(content: string): { planId: string; revision: number; text: string } | null {
    try {
        const plan = JSON.parse(content) as {
            plan_id?: string
            revision?: number
            execution_state?: string
            title?: string
            summary?: string
            items?: Array<{ title?: string; content?: string; text?: string; status?: string }>
            steps?: Array<{ title?: string; content?: string; text?: string; status?: string }>
        }
        if (!plan || typeof plan !== 'object') return null
        const planId = String(plan.plan_id || '')
        const revision = Number(plan.revision || 0)
        const state = String(plan.execution_state || 'running')
        const heading = String(plan.title || plan.summary || '').trim()
        const rawSteps = Array.isArray(plan.items) ? plan.items : (Array.isArray(plan.steps) ? plan.steps : [])
        const statusMark = (status?: string) => {
            const s = String(status || '').toLowerCase()
            if (s === 'completed' || s === 'done') return '[x]'
            if (s === 'in_progress' || s === 'running') return '[~]'
            if (s === 'failed' || s === 'blocked' || s === 'cancelled') return '[!]'
            return '[ ]'
        }
        const steps = rawSteps.slice(0, 12).map((step) => {
            const label = String(step.title || step.content || step.text || '').trim().slice(0, 120)
            return label ? `${statusMark(step.status)} ${label}` : null
        }).filter(Boolean)
        const extra = rawSteps.length > 12 ? `; ...+${rawSteps.length - 12} more` : ''
        const parts = [`[Task Plan (${state})]`]
        if (heading) parts.push(heading.slice(0, 160))
        if (steps.length > 0) parts.push(`Steps: ${steps.join('; ')}${extra}`)
        return { planId, revision, text: parts.join(' | ') }
    } catch {
        return null
    }
}

export function projectGroupChatMessage(
    message: ProjectableGroupChatMessage,
    ownAgent: GroupChatProjectionAgent,
): GroupHistoryMessage {
    const senderName = String(message.senderName || 'unknown')
    const senderId = typeof message.senderId === 'string' ? message.senderId.trim() : ''
    const ownAgentId = typeof ownAgent.agentId === 'string' ? ownAgent.agentId.trim() : ''
    const ownSocketId = typeof ownAgent.socketId === 'string' ? ownAgent.socketId.trim() : ''
    const role = String(message.role || 'user')
    const isOwnAgent = Boolean(
        (senderId && ownAgentId && senderId === ownAgentId)
        || (senderId && ownSocketId && senderId === ownSocketId)
        || (!senderId && senderName === ownAgent.name),
    )

    if (isWorkspaceDiffToolMessage(message)) {
        const summary = summarizeWorkspaceDiff(String(message.content || ''))
        return { role: 'user', content: `[${senderName}] ${summary || '[Workspace Changes]'}` }
    }

    if (isTaskPlanToolMessage(message)) {
        const summary = summarizeTaskPlan(String(message.content || ''))
        return { role: 'user', content: `[${senderName}] ${summary?.text || '[Task Plan]'}` }
    }

    if (role === 'tool') {
        const label = message.tool_name ? `Tool result: ${message.tool_name}` : 'Tool result'
        return { role: 'user', content: `[${senderName}] [${label}]\n${String(message.content || '')}` }
    }

    if (role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
        const toolsInfo = message.tool_calls.map((toolCall) => {
            const name = toolCall?.function?.name || 'unknown'
            let args = String(toolCall?.function?.arguments || '{}')
            if (args.length > 4000) args = `${args.slice(0, 4000)}...`
            return `[Calling tool: ${name} with arguments: ${args}]`
        }).join('\n')
        const content = String(message.content || '').trim()
        return {
            role: isOwnAgent ? 'assistant' : 'user',
            content: content
                ? `${formatAttributedContent(senderName, content, ownAgent.participantNames)}\n${formatAttributionPrefix(senderName)}${toolsInfo}`
                : `${formatAttributionPrefix(senderName)}${toolsInfo}`,
        }
    }

    return {
        role: isOwnAgent ? 'assistant' : 'user',
        content: formatAttributedContent(senderName, String(message.content || ''), ownAgent.participantNames),
    }
}

export function buildProjectedGroupChatHistory(
    summary: string,
    messages: ProjectableGroupChatMessage[],
    ownAgent: GroupChatProjectionAgent,
): GroupHistoryMessage[] {
    const history: GroupHistoryMessage[] = []

    if (summary) {
        history.push(
            { role: 'user', content: `[Previous conversation summary]\n${summary}` },
            { role: 'assistant', content: 'I have reviewed the conversation history and understand the context.' },
        )
    }

    // Keep only the latest revision per task plan id so stale plan snapshots do not bloat history.
    const latestPlanIndexById = new Map<string, { index: number; revision: number }>()
    messages.forEach((message, index) => {
        if (!isTaskPlanToolMessage(message)) return
        const parsed = summarizeTaskPlan(String(message.content || ''))
        if (!parsed || !parsed.planId) return
        const prev = latestPlanIndexById.get(parsed.planId)
        if (!prev || parsed.revision >= prev.revision) {
            latestPlanIndexById.set(parsed.planId, { index, revision: parsed.revision })
        }
    })

    messages.forEach((message, index) => {
        if (message.tool_name === 'run_usage') return
        if (isWorkspaceDiffToolMessage(message)) {
            if (!summarizeWorkspaceDiff(String(message.content || ''))) return
            history.push(projectGroupChatMessage(message, ownAgent))
            return
        }
        if (isTaskPlanToolMessage(message)) {
            const parsed = summarizeTaskPlan(String(message.content || ''))
            if (!parsed) return
            if (parsed.planId && latestPlanIndexById.get(parsed.planId)?.index !== index) return
            history.push(projectGroupChatMessage(message, ownAgent))
            return
        }
        history.push(projectGroupChatMessage(message, ownAgent))
    })

    return history
}

const AFTER_MENTION_BOUNDARY = /(?=$|[\s.,!?;:，。！？；：)\]}>])/

/**
 * Strip only explicit participant @mentions at safe boundaries so emails
 * (user@example.com), scoped npm packages (@vue/core), and code decorators
 * (@Component) are never corrupted in projected history.
 */
export function stripMentionsForContextProjection(content: string, participantNames?: string[]): string {
    const text = String(content || '')
    if (!text.includes('@')) return text.replace(/^\s+/, '')
    const targets = Array.from(new Set([
        ALL_AGENTS_MENTION,
        ...(Array.isArray(participantNames) ? participantNames : []),
    ].map(name => String(name || '').trim()).filter(Boolean)))
        .sort((a, b) => b.length - a.length)

    let result = text
    for (const name of targets) {
        const escaped = escapeMentionName(name)
        const pattern = new RegExp(`(^|[^a-zA-Z0-9_])@${escaped}${AFTER_MENTION_BOUNDARY.source}`, 'gi')
        result = result.replace(pattern, '$1')
    }
    return result
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/^\s+/, '')
}

function formatAttributedContent(senderName: string, content: string, participantNames?: string[]): string {
    return `${formatAttributionPrefix(senderName)}${stripMentionsForContextProjection(content, participantNames)}`
}

function formatAttributionPrefix(senderName: string): string {
    return `[${senderName}]: `
}
