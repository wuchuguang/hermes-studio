import type { Context } from 'koa'
import { logger } from '../public/logging'
import { listHiddenChatAgentIds, setHiddenChatAgent } from '../repositories/hidden-chat-agent-store'

const AGENT_ID = /^(?:[a-z][a-z0-9-]{0,63}|plugin:[a-z0-9][a-z0-9._/-]{0,120})$/i

function currentUserId(ctx: Context): number | null {
  const id = ctx.state.user?.id
  return typeof id === 'number' && Number.isInteger(id) ? id : null
}

export function list(ctx: Context) {
  const userId = currentUserId(ctx)
  if (userId == null) {
    ctx.status = 401
    ctx.body = { error: '需要登录后才能读取新建会话显示设置' }
    return
  }
  try {
    ctx.body = { ids: listHiddenChatAgentIds(userId) }
  } catch (error) {
    logger.warn({ err: error, userId }, '读取用户新建会话 Agent 显示设置失败')
    ctx.status = 503
    ctx.body = { error: '读取新建会话显示设置失败' }
  }
}

export function update(ctx: Context) {
  const userId = currentUserId(ctx)
  if (userId == null) {
    ctx.status = 401
    ctx.body = { error: '需要登录后才能保存新建会话显示设置' }
    return
  }
  const body = ctx.request.body as { agentId?: unknown; hidden?: unknown } | undefined
  const agentId = typeof body?.agentId === 'string' ? body.agentId.trim() : ''
  if (!AGENT_ID.test(agentId) || typeof body?.hidden !== 'boolean') {
    ctx.status = 400
    ctx.body = { error: '新建会话显示设置参数无效' }
    return
  }
  try {
    const ids = setHiddenChatAgent(userId, agentId, body.hidden)
    logger.info({ userId, agentId, hidden: body.hidden }, '已保存用户在新建会话中的 Agent 显示设置')
    ctx.body = { ids }
  } catch (error) {
    logger.warn({ err: error, userId, agentId, hidden: body.hidden }, '保存用户新建会话 Agent 显示设置失败')
    ctx.status = 503
    ctx.body = { error: '保存新建会话显示设置失败' }
  }
}
