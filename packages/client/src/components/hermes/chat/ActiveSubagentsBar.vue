<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { SubagentStream } from '@/stores/hermes/chat'
import { buildSteerPiPrompt, dispatchChatPrefillInput } from '@/utils/chat-experience'

const props = defineProps<{
  streams: SubagentStream[]
  selectedSubagentId?: string | null
  isStopping: (subagentId: string) => boolean
}>()

const emit = defineEmits<{
  select: [subagentId: string]
  stop: [subagentId: string]
}>()

const { t } = useI18n()
const collapsed = ref(false)
const now = ref(Date.now())
const seenRunningIds = ref<Set<string>>(new Set())
const dismissedIds = ref<Set<string>>(new Set())
let elapsedTimer: ReturnType<typeof setInterval> | null = null

const RECENT_FINISHED_WINDOW_MS = 5 * 60 * 1000

const runningStreams = computed(() => {
  const result: SubagentStream[] = []
  for (const stream of props.streams) {
    if (stream.status === 'running') result.push(stream)
  }
  return result
})

const recentFinishedStreams = computed(() => {
  const cutoff = now.value - RECENT_FINISHED_WINDOW_MS
  const result: SubagentStream[] = []
  for (const stream of props.streams) {
    if (stream.status === 'running') continue
    if (dismissedIds.value.has(stream.subagentId)) continue
    const completedAt = stream.completedAt || stream.updatedAt || 0
    if (seenRunningIds.value.has(stream.subagentId) || (completedAt > 0 && completedAt >= cutoff)) {
      result.push(stream)
    }
  }
  return result.slice(-3).reverse()
})

const visibleStreams = computed(() => [...runningStreams.value, ...recentFinishedStreams.value])
const hasRunning = computed(() => runningStreams.value.length > 0)
const hasVisible = computed(() => visibleStreams.value.length > 0)

watch(
  () => props.streams.map(s => `${s.subagentId}:${s.status}`),
  () => {
    for (const stream of props.streams) {
      if (stream.status === 'running') {
        seenRunningIds.value.add(stream.subagentId)
        dismissedIds.value.delete(stream.subagentId)
      }
    }
  },
  { immediate: true },
)

function dismissFinished(subagentId: string) {
  const next = new Set(dismissedIds.value)
  next.add(subagentId)
  dismissedIds.value = next
}

function isPiStream(stream: SubagentStream): boolean {
  return stream.runtime === 'pi' || stream.subagentId.startsWith('pi:')
}

function handleSteer(stream: SubagentStream) {
  dispatchChatPrefillInput(buildSteerPiPrompt(stream.subagentId, stream.goal))
}

function finishedStatusLabel(stream: SubagentStream): string {
  if (stream.status === 'failed') return t('subagent.statusFailed')
  if (stream.status === 'interrupted') return t('subagent.statusInterrupted')
  return t('subagent.statusCompleted')
}

function stopElapsedTimer() {
  if (!elapsedTimer) return
  clearInterval(elapsedTimer)
  elapsedTimer = null
}

watch(
  hasRunning,
  (running) => {
    stopElapsedTimer()
    now.value = Date.now()
    if (running) {
      elapsedTimer = setInterval(() => {
        now.value = Date.now()
      }, 1000)
    }
  },
  { immediate: true },
)

onBeforeUnmount(stopElapsedTimer)

function formatElapsed(stream: SubagentStream): string {
  const endTs = stream.status === 'running' ? now.value : (stream.completedAt || stream.updatedAt || now.value)
  const totalSeconds = stream.durationSeconds != null && stream.status !== 'running'
    ? Math.max(0, Math.round(stream.durationSeconds))
    : Math.max(0, Math.floor((endTs - (stream.startedAt || endTs)) / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}h${minutes}m`
  if (minutes > 0) return `${minutes}m${seconds}s`
  return `${seconds}s`
}

function repoBasename(repo?: string): string {
  if (!repo) return ''
  const parts = repo.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || ''
}

function workerBadge(stream: SubagentStream): string {
  if (isPiStream(stream)) return 'pi'
  return t('subagent.workerBadge')
}

function workerPosition(stream: SubagentStream): string {
  return `${stream.taskIndex + 1}/${Math.max(1, stream.taskCount || 1)}`
}
</script>

<template>
  <section
    v-if="hasVisible"
    class="active-subagents-bar"
    data-theme-surface="card"
    :aria-label="t('subagent.workersTitle')"
  >
    <header class="active-subagents-header" @click="collapsed = !collapsed">
      <div class="active-subagents-summary">
        <span class="active-subagents-dot" :class="{ idle: !hasRunning }" aria-hidden="true" />
        <span class="active-subagents-heading">
          {{ hasRunning ? t('subagent.activeRunning', { count: runningStreams.length }) : t('subagent.recentFinished', { count: recentFinishedStreams.length }) }}
        </span>
        <span v-if="hasRunning" class="active-subagents-safe-hint">
          {{ t('subagent.backgroundSafeHint') }}
        </span>
      </div>
      <button
        type="button"
        class="active-subagents-toggle"
        :aria-expanded="!collapsed"
        :title="collapsed ? t('subagent.expand') : t('subagent.collapse')"
        @click.stop="collapsed = !collapsed"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" :class="{ collapsed }">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>
    </header>

    <div v-if="!collapsed" class="active-subagents-list">
      <div
        v-for="stream in visibleStreams"
        :key="stream.subagentId"
        class="active-subagent-row"
        :class="{ selected: selectedSubagentId === stream.subagentId, finished: stream.status !== 'running' }"
        role="button"
        tabindex="0"
        :title="t('subagent.open')"
        @click="emit('select', stream.subagentId)"
        @keydown.enter.prevent="emit('select', stream.subagentId)"
        @keydown.space.prevent="emit('select', stream.subagentId)"
      >
        <span class="worker-badge" :class="{ 'is-pi': isPiStream(stream) }">
          {{ workerBadge(stream) }}
        </span>
        <span class="worker-position">{{ workerPosition(stream) }}</span>
        <div class="worker-info">
          <div class="worker-goal" dir="auto">
            {{ stream.goal || t('subagent.noGoal') }}
          </div>
          <div v-if="stream.activeProgress || repoBasename(stream.repo)" class="worker-activity">
            <span v-if="repoBasename(stream.repo)" class="worker-repo">{{ repoBasename(stream.repo) }}</span>
            <span v-if="stream.activeProgress" class="worker-progress">{{ stream.activeProgress }}</span>
          </div>
        </div>
        <div class="worker-meta">
          <span v-if="stream.status !== 'running'" class="worker-terminal-status" :class="`status-${stream.status}`">
            {{ finishedStatusLabel(stream) }}
          </span>
          <span v-if="stream.model" class="worker-model">{{ stream.model }}</span>
          <span class="worker-elapsed">{{ formatElapsed(stream) }}</span>
        </div>
        <button
          v-if="stream.status === 'running'"
          type="button"
          class="worker-stop-btn"
          :disabled="isStopping(stream.subagentId)"
          :aria-label="t('subagent.stop')"
          :title="t('subagent.stop')"
          @click.stop="emit('stop', stream.subagentId)"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="6" y="6" width="12" height="12" rx="2" />
          </svg>
          <span>{{ isStopping(stream.subagentId) ? t('subagent.stopping') : t('subagent.stop') }}</span>
        </button>
        <template v-else>
          <button
            v-if="isPiStream(stream)"
            type="button"
            class="worker-steer-btn"
            @click.stop="handleSteer(stream)"
          >
            {{ t('subagent.steer') }}
          </button>
          <button
            type="button"
            class="worker-dismiss-btn"
            :aria-label="t('subagent.dismiss')"
            :title="t('subagent.dismiss')"
            @click.stop="dismissFinished(stream.subagentId)"
          >
            ×
          </button>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.active-subagents-bar {
  flex: 0 0 auto;
  width: min(820px, calc(100% - 24px));
  margin: 0 auto calc(8px * var(--spacing-scale, 1));
  background: $bg-card;
  color: $text-primary;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 10px);
  overflow: hidden;
  box-sizing: border-box;
}

.active-subagents-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: calc(8px * var(--spacing-scale, 1));
  padding: calc(7px * var(--spacing-scale, 1)) calc(12px * var(--spacing-scale, 1));
  cursor: pointer;
  user-select: none;

  &:hover {
    background: rgba(var(--accent-primary-rgb), 0.05);
  }
}

.active-subagents-summary {
  display: flex;
  align-items: center;
  gap: calc(8px * var(--spacing-scale, 1));
  min-width: 0;
}

.active-subagents-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: 0 0 auto;
  background: var(--accent-primary);
  box-shadow: 0 0 0 3px rgba(var(--accent-primary-rgb), 0.16);
  animation: worker-bar-pulse 1.6s ease-in-out infinite;
}

.active-subagents-heading {
  font-size: calc(var(--font-size-base, 14px) * 12 / 14);
  font-weight: 600;
  color: $text-secondary;
}

.active-subagents-toggle {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  border-radius: $radius-sm;
  background: transparent;
  color: $text-muted;
  cursor: pointer;

  &:hover {
    color: $text-primary;
    background: rgba(var(--accent-primary-rgb), 0.08);
  }

  svg {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
    transition: transform 0.16s ease;

    &.collapsed {
      transform: rotate(-90deg);
    }
  }
}

.active-subagents-list {
  display: flex;
  flex-direction: column;
  border-top: var(--border-width, 1px) solid $border-light;
  max-height: 184px;
  overflow-y: auto;
}

.active-subagent-row {
  display: flex;
  align-items: center;
  gap: calc(8px * var(--spacing-scale, 1));
  padding: calc(7px * var(--spacing-scale, 1)) calc(12px * var(--spacing-scale, 1));
  cursor: pointer;
  min-width: 0;
  border-bottom: var(--border-width, 1px) solid $border-light;

  &:last-child {
    border-bottom: none;
  }

  &:hover,
  &:focus-visible {
    outline: none;
    background: rgba(var(--accent-primary-rgb), 0.06);
  }

  &.selected {
    background: rgba(var(--accent-primary-rgb), 0.1);
  }
}

.worker-badge {
  flex: 0 0 auto;
  padding: 1px 6px;
  border-radius: 999px;
  font-family: var(--font-code, $font-code);
  font-size: calc(var(--font-size-base, 14px) * 10 / 14);
  font-weight: 600;
  color: $text-secondary;
  background: rgba(var(--accent-primary-rgb), 0.1);

  &.is-pi {
    color: var(--accent-primary);
    background: rgba(var(--accent-primary-rgb), 0.14);
  }
}

.worker-position {
  flex: 0 0 auto;
  font-family: var(--font-code, $font-code);
  font-size: calc(var(--font-size-base, 14px) * 11 / 14);
  color: $text-muted;
}

.worker-info {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.worker-goal {
  font-size: calc(var(--font-size-base, 14px) * 12 / 14);
  font-weight: 500;
  color: $text-primary;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.worker-activity {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: calc(var(--font-size-base, 14px) * 11 / 14);
  color: $text-muted;
}

.worker-repo {
  flex: 0 0 auto;
  font-family: var(--font-code, $font-code);
  color: $text-secondary;
}

.worker-progress {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-code, $font-code);
}

.worker-meta {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  font-family: var(--font-code, $font-code);
  font-size: calc(var(--font-size-base, 14px) * 11 / 14);
  color: $text-muted;
}

.worker-model {
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.worker-elapsed {
  min-width: 34px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.worker-stop-btn {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: calc(3px * var(--spacing-scale, 1)) calc(8px * var(--spacing-scale, 1));
  border: var(--border-width, 1px) solid rgba(var(--error-rgb), 0.3);
  border-radius: $radius-sm;
  background: rgba(var(--error-rgb), 0.08);
  color: $error;
  font-size: calc(var(--font-size-base, 14px) * 11 / 14);
  font-weight: 500;
  cursor: pointer;

  &:hover:not(:disabled),
  &:focus-visible:not(:disabled) {
    outline: none;
    background: rgba(var(--error-rgb), 0.16);
    border-color: rgba(var(--error-rgb), 0.5);
  }

  &:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  svg {
    width: 11px;
    height: 11px;
    fill: currentColor;
  }
}

@keyframes worker-bar-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}

@media (max-width: $breakpoint-mobile) {
  .active-subagents-bar {
    width: calc(100% - 16px);
  }

  .worker-model {
    display: none;
  }
}
.active-subagents-dot.idle {
  background: var(--success);
  box-shadow: none;
  animation: none;
}

.active-subagents-safe-hint {
  font-size: calc(var(--font-size-base, 14px) * 11.5 / 14);
  color: $text-muted;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.worker-terminal-status {
  font-size: calc(var(--font-size-base, 14px) * 11 / 14);
  font-weight: 600;
  color: var(--success);

  &.status-failed {
    color: var(--error);
  }

  &.status-interrupted {
    color: var(--warning);
  }
}

.worker-steer-btn,
.worker-dismiss-btn {
  flex-shrink: 0;
  padding: 2px 8px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 6px);
  background: transparent;
  color: $text-secondary;
  font-size: calc(var(--font-size-base, 14px) * 11.5 / 14);
  cursor: pointer;

  &:hover {
    color: var(--accent-primary);
    border-color: var(--accent-primary);
  }
}

.worker-dismiss-btn {
  padding: 1px 6px;
}

</style>
