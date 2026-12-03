<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NAlert, NButton, NEmpty, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import McpServerCard from '@/components/hermes/mcp/McpServerCard.vue'
import {
  fetchMcpServers,
  mcpReload,
  mcpServerTest,
  mcpServerUpdate,
  type McpServerInfo,
} from '@/api/hermes/mcp'

const MEMORY_SERVER = 'shared-memory'

const { t } = useI18n()
const message = useMessage()
const router = useRouter()

const servers = ref<McpServerInfo[]>([])
const loading = ref(true)
const error = ref('')
const testing = ref(false)
let retryTimer: ReturnType<typeof setTimeout> | null = null
let retriedDisconnected = false

const memoryServer = computed(() => servers.value.find(server => server.name === MEMORY_SERVER) ?? null)

const toolsByServer = computed(() => {
  const server = memoryServer.value
  if (!server) return {}
  return {
    [server.name]: (server.tool_details || []).map(tool => ({
      name: tool.name,
      description: tool.description || '',
    })),
  }
})

const commandLine = computed(() => {
  const config = memoryServer.value?.raw_config
  if (!config) return ''
  if (config.url) return config.url
  const parts = [config.command, ...(config.args || [])].filter((part): part is string => Boolean(part))
  return parts.join(' ')
})

function clearRetry() {
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
}

async function loadServers() {
  loading.value = true
  error.value = ''
  try {
    const data = await fetchMcpServers()
    servers.value = data.servers ?? []
    const server = memoryServer.value
    if (!retriedDisconnected && server && server.raw_config.enabled !== false && !server.connected) {
      retriedDisconnected = true
      clearRetry()
      retryTimer = setTimeout(() => {
        retryTimer = null
        void loadServers()
      }, 2000)
    }
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : ''
    error.value = detail || t('mcp.loadFailed')
  } finally {
    loading.value = false
  }
}

async function handleToggle(server: McpServerInfo) {
  const enabled = server.raw_config.enabled === false
  try {
    const res = await mcpServerUpdate(server.name, { ...server.raw_config, enabled })
    if (!res.ok) {
      message.error(res.error || t('mcp.updateFailed'))
      return
    }
    message.success(t(enabled ? 'mcp.enabled' : 'mcp.disabled', { name: server.name }))
    await mcpReload(server.name)
    await loadServers()
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : ''
    message.error(detail || t('mcp.updateFailed'))
  }
}

async function handleTest(server: McpServerInfo) {
  testing.value = true
  try {
    const res = await mcpServerTest(server.name)
    if (res.ok && res.tools) {
      message.success(t('mcp.testOk', { count: res.tools.length }))
    } else {
      message.warning(res.error || t('mcp.testEmpty'))
    }
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : ''
    message.error(detail || t('mcp.testFailed'))
  } finally {
    testing.value = false
  }
}

async function handleReload(name: string) {
  try {
    const res = await mcpReload(name)
    if (!res.ok) {
      message.error(res.error || t('mcp.reloadFailed'))
      return
    }
    message.success(t('mcp.reloaded', { server: name }))
    await loadServers()
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : ''
    message.error(detail || t('mcp.reloadFailed'))
  }
}

function openMcpManager() {
  void router.push({ name: 'hermes.mcp' })
}

onMounted(() => {
  void loadServers()
})

onUnmounted(clearRetry)
</script>

<template>
  <section class="memory-mcp">
    <div class="memory-copy">
      <h3 class="memory-title">{{ t('settings.memory.source') }}</h3>
      <p class="memory-hint">{{ t('settings.memory.sourceHint') }}</p>
    </div>

    <NAlert v-if="error" type="error">{{ error }}</NAlert>

    <p v-if="loading && !memoryServer" class="memory-hint">{{ t('mcp.loading') }}</p>

    <McpServerCard
      v-if="memoryServer"
      :server="memoryServer"
      :tools-by-server="toolsByServer"
      :testing="testing"
      readonly
      allow-readonly-toggle
      :show-manage-tools="false"
      :show-reload="true"
      @test="handleTest"
      @reload="handleReload"
      @toggle-enabled="handleToggle"
    />

    <NEmpty v-else-if="!loading" :description="t('settings.memory.missing')" />

    <p v-if="commandLine" class="memory-command">
      <span class="memory-command-label">{{ t('settings.memory.command') }}</span>
      <span class="memory-command-value">{{ commandLine }}</span>
    </p>

    <div class="memory-actions">
      <NButton size="small" @click="openMcpManager">{{ t('settings.memory.openMcp') }}</NButton>
    </div>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.memory-mcp {
  margin-top: 16px;
  display: flex;
  flex-direction: column;
  gap: calc(12px * var(--spacing-scale, 1));
}

.memory-title {
  margin: 0;
  font-size: calc(var(--font-size-base, 14px) * 15 / 14);
  font-weight: 600;
  color: $text-primary;
}

.memory-hint {
  margin: 4px 0 0;
  font-size: calc(var(--font-size-base, 14px) * 12 / 14);
  color: $text-muted;
}

.memory-command {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: calc(var(--font-size-base, 14px) * 12 / 14);
  color: $text-secondary;
}

.memory-command-label {
  color: $text-muted;
}

.memory-command-value {
  word-break: break-all;
}

.memory-actions {
  display: flex;
}
</style>
