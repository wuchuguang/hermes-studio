<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton } from 'naive-ui'
import {
  formatBytes,
  useClientBuildRefresh,
} from '@/composables/useClientBuildRefresh'
import { useAppStore } from '@/stores/hermes/app'
import { deploymentUrl } from '@/utils/deployment-url'

const { t } = useI18n()
const appStore = useAppStore()
const {
  newBuildAvailable,
  phase,
  progress,
  loadedBytes,
  totalBytes,
  completedFiles,
  totalFiles,
  errorMessage,
  targetVersion,
  isUpdating,
  startUpdate,
  forceReload,
  dismissError,
} = useClientBuildRefresh()

const showModal = computed(() => isUpdating.value || phase.value === 'error')
const showPill = computed(() =>
  !showModal.value && (newBuildAvailable.value || appStore.clientOutdated),
)

const displayVersion = computed(() => {
  if (targetVersion.value) return targetVersion.value
  if (appStore.clientOutdated && appStore.serverVersion) return appStore.serverVersion
  return ''
})

const modalTitle = computed(() =>
  displayVersion.value
    ? t('appUpdate.updatingVersionTitle', { version: displayVersion.value })
    : t('appUpdate.updatingTitle'),
)

const stageLabel = computed(() => {
  switch (phase.value) {
    case 'installing':
      return t('appUpdate.stageInstalling')
    case 'restarting':
      return t('appUpdate.stageRestarting')
    case 'preparing':
      return t('appUpdate.stagePreparing')
    case 'downloading':
      return t('appUpdate.stageDownloading')
    case 'applying':
      return t('appUpdate.stageApplying')
    case 'error':
      return t('appUpdate.stageError')
    default:
      return ''
  }
})

const detailLabel = computed(() => {
  if (phase.value === 'downloading' || phase.value === 'applying') {
    if (totalBytes.value > 0) {
      return `${formatBytes(loadedBytes.value)} / ${formatBytes(totalBytes.value)}`
    }
    if (totalFiles.value > 0) {
      return t('appUpdate.filesProgress', {
        completed: completedFiles.value,
        total: totalFiles.value,
      })
    }
  }
  return ''
})

// SVG circular ring geometry (r = 30, circumference ≈ 188.4956)
const RING_RADIUS = 30
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
const ringDashOffset = computed(() =>
  RING_CIRCUMFERENCE * (1 - Math.max(0, Math.min(100, progress.value)) / 100),
)

function handleStartUpdate() {
  void startUpdate({
    targetVersion: displayVersion.value || undefined,
  })
}

function handleRetry() {
  void startUpdate({
    targetVersion: displayVersion.value || undefined,
  })
}

function handleForceReload() {
  void forceReload()
}
</script>

<template>
  <Transition name="update-pill-slide">
    <button
      v-if="showPill"
      class="update-pill"
      data-theme-surface="card"
      type="button"
      @click="handleStartUpdate"
    >
      <span class="update-pill__dot" aria-hidden="true" />
      <span class="update-pill__text">{{ t('appUpdate.availableBadge') }}</span>
      <span class="update-pill__cta">{{ t('appUpdate.updateNow') }}</span>
    </button>
  </Transition>

  <Transition name="update-overlay-fade">
    <div
      v-if="showModal"
      class="update-overlay"
      role="dialog"
      aria-modal="true"
      :aria-label="modalTitle"
    >
      <div
        class="update-card"
        data-theme-surface="card"
        :class="{
          'update-card--done': phase === 'applying',
          'update-card--error': phase === 'error',
        }"
      >
        <div class="update-card__visual">
          <div class="update-card__ring-wrap">
            <svg
              class="update-card__ring-svg"
              viewBox="0 0 72 72"
              aria-hidden="true"
            >
              <circle
                class="update-card__ring-track"
                cx="36"
                cy="36"
                :r="RING_RADIUS"
              />
              <circle
                class="update-card__ring-progress"
                :class="{
                  'update-card__ring-progress--done': phase === 'applying',
                  'update-card__ring-progress--error': phase === 'error',
                }"
                cx="36"
                cy="36"
                :r="RING_RADIUS"
                :stroke-dasharray="RING_CIRCUMFERENCE"
                :stroke-dashoffset="ringDashOffset"
              />
            </svg>
            <div
              v-if="isUpdating && phase !== 'applying'"
              class="update-card__orbit"
              aria-hidden="true"
            />
            <div class="update-card__logo-badge">
              <svg
                v-if="phase === 'applying'"
                class="update-card__check-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2.5"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <polyline points="20 6 9 17 4 12" />
              </svg>
              <svg
                v-else-if="phase === 'error'"
                class="update-card__error-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2.2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <img
                v-else
                class="update-card__logo"
                :src="deploymentUrl('/logo.png')"
                alt=""
              />
            </div>
          </div>
        </div>

        <div class="update-card__header">
          <h3 class="update-card__title">{{ modalTitle }}</h3>
          <p class="update-card__stage">{{ stageLabel }}</p>
        </div>

        <div class="update-card__metrics">
          <span class="update-card__percent" data-testid="update-progress-value">
            {{ progress }}%
          </span>
          <span v-if="detailLabel" class="update-card__detail">
            {{ detailLabel }}
          </span>
        </div>

        <div
          class="update-card__progress-track"
          role="progressbar"
          :aria-valuenow="progress"
          aria-valuemin="0"
          aria-valuemax="100"
        >
          <div
            class="update-card__progress-fill"
            :class="{
              'update-card__progress-fill--done': phase === 'applying',
              'update-card__progress-fill--error': phase === 'error',
            }"
            :style="{ width: `${progress}%` }"
          >
            <span
              v-if="isUpdating && phase !== 'applying'"
              class="update-card__progress-sheen"
              aria-hidden="true"
            />
          </div>
        </div>

        <p v-if="phase === 'error' && errorMessage" class="update-card__error-msg">
          {{ errorMessage }}
        </p>

        <div v-if="phase === 'error'" class="update-card__actions">
          <NButton type="primary" size="small" @click="handleRetry">
            {{ t('appUpdate.retry') }}
          </NButton>
          <NButton size="small" @click="handleForceReload">
            {{ t('appUpdate.forceReload') }}
          </NButton>
          <NButton size="small" quaternary @click="dismissError">
            {{ t('appUpdate.dismiss') }}
          </NButton>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped lang="scss">
@use "@/styles/variables" as *;

.update-pill {
  position: fixed;
  top: calc(env(safe-area-inset-top, 0px) + 12px);
  right: calc(env(safe-area-inset-right, 0px) + 14px);
  z-index: 3000;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px 6px 12px;
  border: var(--border-width, 1px) solid rgba(var(--accent-primary-rgb), 0.35);
  border-radius: 999px;
  background: $bg-card;
  color: $text-primary;
  font-size: calc(var(--font-size-base, 14px) * 13 / 14);
  font-weight: 500;
  box-shadow: 0 8px 24px rgba(var(--text-primary-rgb), 0.14);
  cursor: pointer;
  transition: transform $transition-fast, box-shadow $transition-fast, border-color $transition-fast;

  &:hover {
    transform: translateY(-1px);
    border-color: $accent-primary;
    box-shadow: 0 10px 28px rgba(var(--text-primary-rgb), 0.18);
  }

  &:active {
    transform: translateY(0) scale(0.98);
  }
}

.update-pill__dot {
  position: relative;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: $accent-primary;
  flex-shrink: 0;

  &::after {
    content: "";
    position: absolute;
    inset: -3px;
    border-radius: 50%;
    border: 2px solid $accent-primary;
    animation: update-dot-pulse 1.8s cubic-bezier(0.22, 1, 0.36, 1) infinite;
  }
}

.update-pill__text {
  white-space: nowrap;
}

.update-pill__cta {
  padding: 3px 10px;
  border-radius: 999px;
  background: $accent-primary;
  color: var(--text-on-accent);
  font-size: calc(var(--font-size-base, 14px) * 12 / 14);
  font-weight: 600;
  white-space: nowrap;
}

.update-overlay {
  position: fixed;
  inset: 0;
  z-index: 3200;
  display: grid;
  place-items: center;
  padding: calc(env(safe-area-inset-top, 0px) + 16px) 16px calc(env(safe-area-inset-bottom, 0px) + 16px);
  background: var(--theme-overlay-bg, rgba(var(--text-primary-rgb), 0.32));
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.update-card {
  width: min(380px, 100%);
  padding: 26px 24px 22px;
  border-radius: var(--radius-component, $radius-lg);
  border: var(--border-width, 1px) solid $border-color;
  background: $bg-card;
  color: $text-primary;
  box-shadow: 0 20px 48px rgba(var(--text-primary-rgb), 0.22);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  text-align: center;
}

.update-card__visual {
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 2px;
}

.update-card__ring-wrap {
  position: relative;
  width: 72px;
  height: 72px;
  display: grid;
  place-items: center;
}

.update-card__ring-svg {
  position: absolute;
  inset: 0;
  width: 72px;
  height: 72px;
  transform: rotate(-90deg);
}

.update-card__ring-track {
  fill: none;
  stroke: rgba(var(--text-primary-rgb), 0.1);
  stroke-width: 4;
}

.update-card__ring-progress {
  fill: none;
  stroke: $accent-primary;
  stroke-width: 4;
  stroke-linecap: round;
  transition: stroke-dashoffset 240ms cubic-bezier(0.22, 1, 0.36, 1), stroke 220ms ease;

  &--done {
    stroke: $success;
  }

  &--error {
    stroke: $error;
  }
}

.update-card__orbit {
  position: absolute;
  inset: -4px;
  border-radius: 50%;
  border: 2px solid transparent;
  border-top-color: rgba(var(--accent-primary-rgb), 0.55);
  animation: update-orbit-spin 1.4s linear infinite;
  pointer-events: none;
}

.update-card__logo-badge {
  position: relative;
  width: 46px;
  height: 46px;
  border-radius: 14px;
  display: grid;
  place-items: center;
  overflow: hidden;
}

.update-card__logo {
  width: 42px;
  height: 42px;
  border-radius: 12px;
  object-fit: contain;
  animation: update-logo-float 2.2s ease-in-out infinite;
}

.update-card__check-icon {
  width: 28px;
  height: 28px;
  color: $success;
  animation: update-check-pop 320ms cubic-bezier(0.22, 1, 0.36, 1);
}

.update-card__error-icon {
  width: 28px;
  height: 28px;
  color: $error;
}

.update-card__header {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.update-card__title {
  margin: 0;
  font-size: calc(var(--font-size-base, 14px) * 16 / 14);
  font-weight: 600;
  color: $text-primary;
}

.update-card__stage {
  margin: 0;
  font-size: calc(var(--font-size-base, 14px) * 13 / 14);
  color: $text-secondary;
  min-height: 20px;
}

.update-card__metrics {
  width: 100%;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-top: 2px;
}

.update-card__percent {
  font-size: calc(var(--font-size-base, 14px) * 22 / 14);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
  color: $accent-primary;

  .update-card--done & {
    color: $success;
  }

  .update-card--error & {
    color: $error;
  }
}

.update-card__detail {
  font-size: calc(var(--font-size-base, 14px) * 12 / 14);
  font-variant-numeric: tabular-nums;
  color: $text-muted;
}

.update-card__progress-track {
  position: relative;
  width: 100%;
  height: 10px;
  border-radius: 999px;
  background: rgba(var(--text-primary-rgb), 0.1);
  overflow: hidden;
}

.update-card__progress-fill {
  position: relative;
  height: 100%;
  min-width: 0;
  border-radius: 999px;
  background: linear-gradient(90deg, $accent-primary, $accent-hover);
  transition: width 220ms cubic-bezier(0.22, 1, 0.36, 1), background 240ms ease;
  overflow: hidden;

  &--done {
    background: $success;
  }

  &--error {
    background: $error;
  }
}

.update-card__progress-sheen {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    110deg,
    transparent 20%,
    color-mix(in srgb, var(--text-on-accent) 48%, transparent) 50%,
    transparent 80%
  );
  transform: translateX(-100%);
  animation: update-sheen-sweep 1.35s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}

.update-card__error-msg {
  margin: 0;
  font-size: calc(var(--font-size-base, 14px) * 12 / 14);
  color: $error;
  word-break: break-word;
}

.update-card__actions {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
}

.update-pill-slide-enter-active,
.update-pill-slide-leave-active {
  transition: opacity 220ms ease, transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}

.update-pill-slide-enter-from,
.update-pill-slide-leave-to {
  opacity: 0;
  transform: translateY(-12px) scale(0.96);
}

.update-overlay-fade-enter-active,
.update-overlay-fade-leave-active {
  transition: opacity 220ms ease;

  .update-card {
    transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
  }
}

.update-overlay-fade-enter-from,
.update-overlay-fade-leave-to {
  opacity: 0;

  .update-card {
    transform: translateY(10px) scale(0.96);
  }
}

@keyframes update-dot-pulse {
  0% {
    transform: scale(0.8);
    opacity: 0.9;
  }
  70%, 100% {
    transform: scale(2.1);
    opacity: 0;
  }
}

@keyframes update-orbit-spin {
  to {
    transform: rotate(360deg);
  }
}

@keyframes update-logo-float {
  0%, 100% {
    transform: translateY(0) scale(1);
  }
  50% {
    transform: translateY(-2px) scale(1.03);
  }
}

@keyframes update-check-pop {
  0% {
    transform: scale(0.5);
    opacity: 0;
  }
  70% {
    transform: scale(1.15);
    opacity: 1;
  }
  100% {
    transform: scale(1);
    opacity: 1;
  }
}

@keyframes update-sheen-sweep {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(120%);
  }
}

@media (prefers-reduced-motion: reduce) {
  .update-pill__dot::after,
  .update-card__orbit,
  .update-card__logo,
  .update-card__progress-sheen {
    animation: none;
  }

  .update-card__orbit {
    display: none;
  }
}
</style>
