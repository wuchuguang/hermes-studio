<script setup lang="ts">
import { computed, ref } from 'vue'
import { NSwitch, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { isChatAgentHidden, setChatAgentHidden } from '@/utils/hidden-chat-agents'

const props = defineProps<{ agentId: string }>()
const { t } = useI18n()
const message = useMessage()
const saving = ref(false)
const shown = computed(() => !isChatAgentHidden(props.agentId))
const label = computed(() => t(shown.value ? 'agentManager.showInNewChat' : 'agentManager.hideFromNewChat'))

async function update(value: boolean) {
  if (saving.value) return
  saving.value = true
  try {
    await setChatAgentHidden(props.agentId, !value)
  } catch {
    message.error(t('agentManager.hideFromNewChatFailed'))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <label class="chat-agent-visibility" :title="label">
    <span>{{ t('agentManager.newChatVisibility') }}</span>
    <NSwitch size="small" :value="shown" :loading="saving" :disabled="saving" :aria-label="label" @update:value="update" />
  </label>
</template>

<style scoped>
.chat-agent-visibility {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.2;
  white-space: nowrap;
}
</style>
