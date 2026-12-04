<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ActiveUnfinishedPlanSummary } from '@/utils/chat-experience'

const props = defineProps<{
  summary: ActiveUnfinishedPlanSummary | null
}>()

const emit = defineEmits<{
  continueStep: [stepText: string]
}>()

const { t } = useI18n()
const expanded = ref(false)

watch(
  () => props.summary?.plan.plan_id,
  () => {
    expanded.value = false
  },
)
</script>

<template>
  <section
    v-if="summary"
    class="active-task-plan-bar"
    data-theme-surface="card"
    data-testid="active-task-plan-bar"
    :aria-label="t('taskPlan.title')"
  >
    <button
      type="button"
      class="active-task-plan-header"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      <span class="active-task-plan-badge">{{ t('taskPlan.title') }}</span>
      <span class="active-task-plan-progress">{{ summary.completed }}/{{ summary.total }}</span>
      <span class="active-task-plan-current" dir="auto">
        {{ t('taskPlan.stickyCurrent', { step: summary.currentStep.step }) }}
      </span>
      <span class="active-task-plan-chevron" aria-hidden="true">{{ expanded ? '▾' : '▸' }}</span>
    </button>

    <div v-if="expanded" class="active-task-plan-body">
      <ol class="active-task-plan-steps">
        <li
          v-for="step in summary.plan.plan"
          :key="step.id"
          class="active-task-plan-step"
          :class="step.status"
        >
          <span class="active-task-plan-icon" aria-hidden="true">
            {{ step.status === 'completed' ? '✓' : step.status === 'in_progress' ? '◉' : '○' }}
          </span>
          <span class="active-task-plan-text" dir="auto">{{ step.step }}</span>
          <button
            v-if="step.status !== 'completed'"
            type="button"
            class="active-task-plan-continue"
            @click.stop="emit('continueStep', step.step)"
          >
            {{ t('taskPlan.continueStep') }}
          </button>
          <span v-else class="active-task-plan-done">{{ t('taskPlan.completed') }}</span>
        </li>
      </ol>
    </div>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.active-task-plan-bar {
  flex: 0 0 auto;
  width: min(820px, calc(100% - 24px));
  margin: 0 auto calc(6px * var(--spacing-scale, 1));
  background: $bg-card;
  color: $text-primary;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 10px);
  overflow: hidden;
  box-sizing: border-box;
}

.active-task-plan-header {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 12px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: calc(var(--font-size-base, 14px) * 12.5 / 14);
  cursor: pointer;
  text-align: start;
}

.active-task-plan-header:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: -2px;
}

.active-task-plan-badge {
  font-weight: 600;
  flex-shrink: 0;
}

.active-task-plan-progress {
  flex-shrink: 0;
  color: var(--accent-primary);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.active-task-plan-current {
  flex: 1;
  min-width: 0;
  color: $text-secondary;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.active-task-plan-chevron {
  flex-shrink: 0;
  color: $text-secondary;
}

.active-task-plan-body {
  padding: 2px 12px 10px;
  border-top: var(--border-width, 1px) solid $border-light;
}

.active-task-plan-steps {
  list-style: none;
  margin: 0;
  padding: 0;
}

.active-task-plan-step {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
  font-size: calc(var(--font-size-base, 14px) * 12.5 / 14);
}

.active-task-plan-icon {
  flex: 0 0 14px;
  text-align: center;
}

.active-task-plan-step.completed .active-task-plan-icon {
  color: var(--success);
}

.active-task-plan-step.in_progress .active-task-plan-icon {
  color: var(--accent-primary);
}

.active-task-plan-text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.active-task-plan-step.completed .active-task-plan-text {
  color: $text-secondary;
}

.active-task-plan-continue {
  flex-shrink: 0;
  padding: 2px 8px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 6px);
  background: transparent;
  color: var(--accent-primary);
  font-size: calc(var(--font-size-base, 14px) * 11.5 / 14);
  cursor: pointer;

  &:hover {
    border-color: var(--accent-primary);
  }
}

.active-task-plan-done {
  flex-shrink: 0;
  font-size: calc(var(--font-size-base, 14px) * 11.5 / 14);
  color: $text-secondary;
}
</style>
