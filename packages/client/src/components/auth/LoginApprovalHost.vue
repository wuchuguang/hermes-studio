<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NModal, useMessage } from 'naive-ui'
import { hasApiKey } from '@/api/client'
import { desktopBridge, isDesktopShell } from '@/utils/desktop-bridge'
import {
  approvePendingLogin,
  denyPendingLogin,
  fetchPendingLoginChallenges,
  type PendingLoginChallenge,
} from '@/api/studio/auth'

const { t } = useI18n()
const message = useMessage()
const challenges = ref<PendingLoginChallenge[]>([])
const decidingId = ref('')
let timer: ReturnType<typeof setInterval> | undefined

function isLocalConsolePage(): boolean {
  if (typeof window === 'undefined') return false
  const host = window.location.hostname
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1'
  if (!loopback) return false
  if (isDesktopShell() && desktopBridge()?.remoteMode === true) return false
  return true
}

async function refresh() {
  if (!isLocalConsolePage() || !hasApiKey()) {
    challenges.value = []
    return
  }
  try {
    challenges.value = await fetchPendingLoginChallenges()
  } catch {
    challenges.value = []
  }
}

async function decide(challenge: PendingLoginChallenge, allow: boolean) {
  decidingId.value = challenge.id
  try {
    if (allow) await approvePendingLogin(challenge.id)
    else await denyPendingLogin(challenge.id)
    await refresh()
  } catch (err: any) {
    message.error(err.message || t('common.saveFailed'))
  } finally {
    decidingId.value = ''
  }
}

onMounted(() => {
  void refresh()
  timer = setInterval(() => { void refresh() }, 3000)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <NModal :show="challenges.length > 0" :mask-closable="false" :close-on-esc="false">
    <section class="login-approval" data-theme-surface="card">
      <h2 class="approval-title">{{ t('login.approveTitle') }}</h2>
      <p class="approval-desc">{{ t('login.approveDescription') }}</p>
      <article v-for="challenge in challenges" :key="challenge.id" class="approval-item">
        <div class="approval-copy">
          <div class="approval-label">{{ t('login.approveFrom', { label: challenge.label, ip: challenge.ip }) }}</div>
          <div v-if="challenge.host" class="approval-host">{{ t('login.approveHost', { host: challenge.host }) }}</div>
        </div>
        <div class="approval-actions">
          <NButton size="small" :disabled="decidingId === challenge.id" @click="decide(challenge, false)">{{ t('login.approveDeny') }}</NButton>
          <NButton size="small" type="primary" :loading="decidingId === challenge.id" @click="decide(challenge, true)">{{ t('login.approveAllow') }}</NButton>
        </div>
      </article>
    </section>
  </NModal>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.login-approval {
  width: min(480px, calc(100vw - 32px));
  padding: 24px;
  background: $bg-card;
  color: $text-primary;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 8px);
}

.approval-title {
  margin: 0 0 8px;
  font-size: calc(var(--font-size-base, 14px) * 18 / 14);
}

.approval-desc,
.approval-host {
  margin: 0;
  color: $text-muted;
  font-size: calc(var(--font-size-base, 14px) * 13 / 14);
  line-height: var(--line-height, 1.6);
}

.approval-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 16px;
}

.approval-label {
  color: $text-primary;
}

.approval-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}
</style>
