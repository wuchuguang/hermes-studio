import { getDb } from '../infrastructure/database'
import { USER_HIDDEN_CHAT_AGENTS_TABLE } from '../infrastructure/database/schemas'

function requireDb() {
  const db = getDb()
  if (!db) throw new Error('数据库不可用，无法读写新建会话 Agent 显示设置')
  return db
}

export function listHiddenChatAgentIds(userId: number): string[] {
  const rows = requireDb().prepare(
    `SELECT agent_id FROM ${USER_HIDDEN_CHAT_AGENTS_TABLE} WHERE user_id = ? ORDER BY agent_id`,
  ).all(userId) as Array<{ agent_id: string }>
  const ids: string[] = []
  for (const row of rows) {
    if (typeof row.agent_id === 'string' && row.agent_id && !ids.includes(row.agent_id)) ids.push(row.agent_id)
  }
  return ids
}

export function setHiddenChatAgent(userId: number, agentId: string, hidden: boolean): string[] {
  const db = requireDb()
  if (hidden) {
    db.prepare(
      `INSERT INTO ${USER_HIDDEN_CHAT_AGENTS_TABLE} (user_id, agent_id) VALUES (?, ?) ON CONFLICT(user_id, agent_id) DO NOTHING`,
    ).run(userId, agentId)
  } else {
    db.prepare(
      `DELETE FROM ${USER_HIDDEN_CHAT_AGENTS_TABLE} WHERE user_id = ? AND agent_id = ?`,
    ).run(userId, agentId)
  }
  return listHiddenChatAgentIds(userId)
}
