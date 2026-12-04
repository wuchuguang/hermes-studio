import { ref } from 'vue'
import { request } from '@/api/client'

export const hiddenChatAgentIds = ref<string[]>([])

let loaded: Promise<void> | null = null
let revision = 0

function canonicalChatAgentId(id: string): string {
  if (id === 'ekko') return 'ekko-agent'
  if (id === 'claude') return 'claude-code'
  return id
}

export interface SelectableAgentOption<T extends string = string> {
  value: T
  disabled?: boolean
}

export function isChatAgentHidden(id: string): boolean {
  const canonical = canonicalChatAgentId(id)
  for (const item of hiddenChatAgentIds.value) {
    if (canonicalChatAgentId(item) === canonical) return true
  }
  return false
}

export function filterVisibleAgentOptions<T extends SelectableAgentOption>(
  options: readonly T[],
): T[] {
  return options.filter(option => !isChatAgentHidden(option.value))
}

export function singleSelectableAgent<T extends string>(
  options: readonly SelectableAgentOption<T>[],
): T | null {
  const enabled = options.filter(option => !option.disabled)
  return enabled.length === 1 ? enabled[0].value : null
}

export function loadHiddenChatAgents(): Promise<void> {
  if (!loaded) {
    const seen = revision
    loaded = request<{ ids: string[] }>('/api/studio/me/hidden-chat-agents')
      .then(result => {
        if (seen !== revision) return
        hiddenChatAgentIds.value = Array.isArray(result.ids) ? result.ids : []
      })
      .catch(error => {
        loaded = null
        throw error
      })
  }
  return loaded
}

export async function setChatAgentHidden(id: string, hidden: boolean): Promise<void> {
  if (!id) return
  const previous = hiddenChatAgentIds.value
  const next = previous.filter(item => item !== id)
  if (hidden) next.push(id)
  revision += 1
  const seen = revision
  hiddenChatAgentIds.value = next
  try {
    const result = await request<{ ids: string[] }>('/api/studio/me/hidden-chat-agents', {
      method: 'PUT',
      body: JSON.stringify({ agentId: id, hidden }),
    })
    if (seen !== revision) return
    hiddenChatAgentIds.value = Array.isArray(result.ids) ? result.ids : next
  } catch (error) {
    if (seen === revision) hiddenChatAgentIds.value = previous
    throw error
  }
}
