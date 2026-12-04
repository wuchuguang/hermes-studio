<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { NButton, NPopconfirm, useMessage } from 'naive-ui'
import { clearApiKey, rememberLoginTokens } from '@/api/client'
import {
  fetchRememberedSessions,
  kickOtherRememberedSessions,
  kickRememberedSession,
  type RememberedLoginSession,
} from '@/api/studio/auth'

const { t } = useI18n()
const message = useMessage()
const router = useRouter()
const sessions = ref<RememberedLoginSession[]>([])
const loading = ref(false)
const kickingId = ref('')

async function loadSessions() {
  loading.value = true
  try {
    sessions.value = await fetchRememberedSessions()
  } catch (err: any) {
    message.error(err.message || t('login.sessionsLoadFailed'))
  } finally {
    loading.value = false
  }
}

function formatSeen(value: number) {
  return new Date(value).toLocaleString()
}

async function kick(session: RememberedLoginSession) {
  kickingId.value = session.id
  try {
    const result = await kickRememberedSession(session.id)
    if (result.current || session.current) {
      clearApiKey()
      await router.replace({ name: 'login' })
      return
    }
    message.success(t('login.sessionKicked'))
    await loadSessions()
  } catch (err: any) {
    message.error(err.message || t('common.saveFailed'))
  } finally {
    kickingId.value = ''
  }
}

async function kickOthers() {
  loading.value = true
  try {
    const result = await kickOtherRememberedSessions()
    if (result.token) rememberLoginTokens(result.token, result.refreshToken)
    message.success(t('login.sessionOthersKicked'))
    await loadSessions()
  } catch (err: any) {
    message.error(err.message || t('common.saveFailed'))
  } finally {
    loading.value = false
  }
}

onMounted(() => { void loadSessions() })
onUnmounted(() => { kickingId.value = '' })
</script>

<template>
  <section class="remembered-sessions">
    <h3 class="section-title">{{ t('login.sessionsTitle') }}</h3>
    <p class="section-desc">{{ t('login.sessionsDescription') }}</p>
    <div class="action-row">
      <span class="action-label">{{ sessions.length }}</span>
      <div class="action-buttons">
        <NButton size="small" :loading="loading" @click="loadSessions">{{ t('common.retry') }}</NButton>
        <NPopconfirm @positive-click="kickOthers">
          <template #trigger>
            <NButton size="small" type="warning">{{ t('login.sessionKickOthers') }}</NButton>
          </template>
          {{ t('login.sessionKickOthersConfirm', { count: Math.max(sessions.length - 1, 0) }) }}
        </NPopconfirm>
      </div>
    </div>
    <p v-if="!loading && sessions.length === 0" class="empty-hint">{{ t('login.sessionsEmpty') }}</p>
    <div v-for="session in sessions" :key="session.id" class="session-row">
      <div class="session-copy">
        <div class="session-label">
          {{ session.label }}
          <span v-if="session.current" class="session-current">{{ t('login.sessionCurrent') }}</span>
        </div>
        <div class="session-meta">
          {{ session.origin === 'local' ? t('login.sessionLocal') : t('login.sessionRemote') }}
          · {{ session.ip }}
          · {{ t('login.sessionLastSeen', { time: formatSeen(session.lastSeenAt) }) }}
        </div>
      </div>
      <NPopconfirm @positive-click="kick(session)">
        <template #trigger>
          <NButton size="small" type="error" secondary :loading="kickingId === session.id">{{ t('login.sessionKick') }}</NButton>
        </template>
        {{ t('login.sessionKickConfirm', { label: session.label }) }}
      </NPopconfirm>
    </div>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.remembered-sessions {
  margin-top: 28px;
}

.section-title {
  margin: 0 0 8px;
  color: $text-primary;
  font-size: calc(var(--font-size-base, 14px) * 16 / 14);
}

.section-desc,
.empty-hint,
.session-meta {
  color: $text-muted;
  font-size: calc(var(--font-size-base, 14px) * 13 / 14);
}

.section-desc {
  margin: 0 0 12px;
  line-height: var(--line-height, 1.6);
}

.action-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}

.action-buttons {
  display: flex;
  gap: 8px;
}

.session-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0;
  border-bottom: var(--border-width, 1px) solid $border-color;
}

.session-label {
  color: $text-primary;
  font-size: calc(var(--font-size-base, 14px) * 14 / 14);
}

.session-current {
  margin-left: 8px;
  color: $accent-primary;
}

.session-meta {
  margin-top: 4px;
}
</style>
