<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NAlert, NButton, NEmpty, NInput, NModal, NPopover, NSpin, NTag } from 'naive-ui'
import {
  fetchModelCapabilities,
  refreshModelCapabilities,
  type ImplementedScaffoldEntry,
  type ModelCapabilitiesPayload,
  type ModelCapabilityEntry,
  type ModelCapabilityTier,
} from '@/api/hermes/model-capabilities'

export interface CapabilityImplementRequest {
  capability: string
  reimplement: boolean
  model: string
  existing?: ImplementedScaffoldEntry
}

const props = defineProps<{
  show: boolean
}>()

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'request-implement', req: CapabilityImplementRequest): void
}>()

const { t } = useI18n()

const loading = ref(false)
const syncing = ref(false)
const error = ref('')
const search = ref('')
const tierFilter = ref<'all' | ModelCapabilityTier>('all')
const payload = ref<ModelCapabilitiesPayload | null>(null)

const visible = computed({
  get: () => props.show,
  set: (value: boolean) => emit('update:show', value),
})

const filteredModels = computed<ModelCapabilityEntry[]>(() => {
  const list = payload.value?.models || []
  const query = search.value.trim().toLowerCase()
  return list.filter(entry => {
    if (tierFilter.value !== 'all' && entry.tier !== tierFilter.value) return false
    if (!query) return true
    const haystack = [
      entry.model,
      entry.tier,
      ...entry.best_for,
      ...entry.internalized,
      ...entry.missing,
      entry.dispatch_hint,
      entry.review_hint,
    ].join(' ').toLowerCase()
    return haystack.includes(query)
  })
})

const updatedLabel = computed(() => {
  const raw = payload.value?.updated_at
  if (!raw) return ''
  const dt = new Date(raw)
  return Number.isNaN(dt.getTime()) ? raw : dt.toLocaleString()
})

function tierTagType(tier: ModelCapabilityTier): 'success' | 'info' | 'warning' {
  if (tier === 'high') return 'success'
  if (tier === 'medium') return 'info'
  return 'warning'
}

function tierLabel(tier: ModelCapabilityTier): string {
  if (tier === 'high') return t('person.modelCapabilitiesTierHigh')
  if (tier === 'medium') return t('person.modelCapabilitiesTierMedium')
  return t('person.modelCapabilitiesTierLow')
}

function implementedScaffold(capability: string): ImplementedScaffoldEntry | undefined {
  return payload.value?.scaffolds?.[capability]
}

function triggerImplement(capability: string, model: string) {
  const existing = implementedScaffold(capability)
  emit('request-implement', {
    capability,
    reimplement: Boolean(existing),
    model,
    existing,
  })
  visible.value = false
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    payload.value = await fetchModelCapabilities()
    if (payload.value.sync_error) error.value = payload.value.sync_error
  } catch (err: any) {
    error.value = err?.message || String(err)
  } finally {
    loading.value = false
  }
}

async function syncNow() {
  syncing.value = true
  error.value = ''
  try {
    payload.value = await refreshModelCapabilities()
    if (payload.value.sync_error) error.value = payload.value.sync_error
  } catch (err: any) {
    error.value = err?.message || String(err)
  } finally {
    syncing.value = false
  }
}

watch(
  () => props.show,
  open => {
    if (open) void load()
  },
  { immediate: true },
)
</script>

<template>
  <NModal
    v-model:show="visible"
    preset="card"
    :title="t('person.modelCapabilitiesTitle')"
    :bordered="false"
    class="model-cap-modal"
    style="width: min(880px, calc(100vw - 32px))"
  >
    <template #header-extra>
      <NButton
        size="small"
        secondary
        :loading="syncing"
        :disabled="loading"
        @click="syncNow"
      >
        {{ t('person.modelCapabilitiesSync') }}
      </NButton>
    </template>

    <div class="model-cap-body">
      <div class="model-cap-toolbar">
        <NInput
          v-model:value="search"
          clearable
          size="small"
          class="model-cap-search"
          :placeholder="t('person.modelCapabilitiesSearch')"
        />
        <div class="model-cap-filters" role="group" :aria-label="t('person.modelCapabilitiesTitle')">
          <NButton
            size="tiny"
            :type="tierFilter === 'all' ? 'primary' : 'default'"
            :secondary="tierFilter !== 'all'"
            @click="tierFilter = 'all'"
          >
            {{ t('person.modelCapabilitiesAll') }}
          </NButton>
          <NButton
            size="tiny"
            :type="tierFilter === 'high' ? 'primary' : 'default'"
            :secondary="tierFilter !== 'high'"
            @click="tierFilter = 'high'"
          >
            {{ t('person.modelCapabilitiesTierHigh') }}
          </NButton>
          <NButton
            size="tiny"
            :type="tierFilter === 'medium' ? 'primary' : 'default'"
            :secondary="tierFilter !== 'medium'"
            @click="tierFilter = 'medium'"
          >
            {{ t('person.modelCapabilitiesTierMedium') }}
          </NButton>
          <NButton
            size="tiny"
            :type="tierFilter === 'low' ? 'primary' : 'default'"
            :secondary="tierFilter !== 'low'"
            @click="tierFilter = 'low'"
          >
            {{ t('person.modelCapabilitiesTierLow') }}
          </NButton>
        </div>
      </div>

      <div v-if="payload" class="model-cap-meta">
        <span>{{ t('person.modelCapabilitiesCount', { shown: filteredModels.length, total: payload.total }) }}</span>
        <span v-if="updatedLabel">{{ t('person.modelCapabilitiesUpdated', { time: updatedLabel }) }}</span>
      </div>

      <NAlert v-if="error" type="warning" closable @close="error = ''">
        {{ error }}
      </NAlert>

      <NSpin :show="loading">
        <div v-if="filteredModels.length" class="model-cap-list">
          <article
            v-for="item in filteredModels"
            :key="item.model"
            class="model-cap-card"
            data-theme-surface="card"
          >
            <div class="model-cap-card-head">
              <div class="model-cap-title-row">
                <code class="model-cap-id">{{ item.model }}</code>
                <NTag size="small" :bordered="false" :type="tierTagType(item.tier)">
                  {{ tierLabel(item.tier) }}
                </NTag>
                <NTag size="tiny" :bordered="false">
                  {{ item.source }}
                </NTag>
              </div>
              <div class="model-cap-ranks">
                <span v-for="(score, kind) in item.rank" :key="kind" class="model-cap-rank-pill">
                  <span class="model-cap-rank-kind">{{ kind }}</span>
                  <strong>{{ score }}</strong>
                </span>
              </div>
            </div>

            <div class="model-cap-tags-grid">
              <div class="model-cap-tag-group">
                <span class="model-cap-label">{{ t('person.modelCapabilitiesInternalized') }}</span>
                <div class="model-cap-tags">
                  <NTag
                    v-for="habit in item.internalized"
                    :key="habit"
                    size="tiny"
                    type="success"
                    :bordered="false"
                  >
                    {{ habit }}
                  </NTag>
                  <span v-if="!item.internalized.length" class="model-cap-none">-</span>
                </div>
              </div>
              <div class="model-cap-tag-group">
                <span class="model-cap-label">{{ t('person.modelCapabilitiesMissing') }}</span>
                <div class="model-cap-tags">
                  <NPopover
                    v-for="gap in item.missing"
                    :key="gap"
                    trigger="click"
                    placement="top"
                    :style="{ maxWidth: '320px' }"
                  >
                    <template #trigger>
                      <button type="button" class="model-cap-gap-btn">
                        <NTag
                          size="tiny"
                          :type="implementedScaffold(gap) ? 'success' : 'warning'"
                          :bordered="false"
                        >
                          <span v-if="implementedScaffold(gap)" class="model-cap-check" aria-hidden="true">✓</span>
                          {{ gap }}
                        </NTag>
                      </button>
                    </template>
                    <div class="model-cap-popover">
                      <div class="model-cap-popover-head">
                        <code class="model-cap-popover-name">{{ gap }}</code>
                        <NTag
                          size="tiny"
                          :bordered="false"
                          :type="implementedScaffold(gap) ? 'success' : 'warning'"
                        >
                          {{ implementedScaffold(gap)?.source || 'missing' }}
                        </NTag>
                      </div>
                      <p class="model-cap-popover-status">
                        {{ implementedScaffold(gap) ? t('person.modelCapabilitiesImplemented') : t('person.modelCapabilitiesNotImplemented') }}
                      </p>
                      <div v-if="implementedScaffold(gap)" class="model-cap-popover-meta">
                        <div v-if="implementedScaffold(gap)?.skill">
                          <span class="model-cap-label">{{ t('person.modelCapabilitiesSkill') }}</span>
                          <code>{{ implementedScaffold(gap)?.skill }}</code>
                        </div>
                        <div v-if="implementedScaffold(gap)?.dispatch_fields.length">
                          <span class="model-cap-label">{{ t('person.modelCapabilitiesFields') }}</span>
                          <code>{{ implementedScaffold(gap)?.dispatch_fields.join(', ') }}</code>
                        </div>
                        <div v-if="implementedScaffold(gap)?.checkers.length">
                          <span class="model-cap-label">{{ t('person.modelCapabilitiesCheckers') }}</span>
                          <code>{{ implementedScaffold(gap)?.checkers.join(', ') }}</code>
                        </div>
                        <div v-if="implementedScaffold(gap)?.self_rule">
                          <span class="model-cap-label">{{ t('person.modelCapabilitiesRule') }}</span>
                          <span>{{ implementedScaffold(gap)?.self_rule }}</span>
                        </div>
                      </div>
                      <div class="model-cap-popover-actions">
                        <NButton
                          size="tiny"
                          :type="implementedScaffold(gap) ? 'default' : 'primary'"
                          secondary
                          @click="triggerImplement(gap, item.model)"
                        >
                          {{ implementedScaffold(gap) ? t('person.modelCapabilitiesReimplement') : t('person.modelCapabilitiesImplement') }}
                        </NButton>
                      </div>
                    </div>
                  </NPopover>
                  <span v-if="!item.missing.length" class="model-cap-none">-</span>
                </div>
              </div>
            </div>

            <div class="model-cap-hints">
              <div class="model-cap-hint-row">
                <span class="model-cap-label">{{ t('person.modelCapabilitiesDispatchHint') }}</span>
                <span class="model-cap-hint-text">{{ item.dispatch_hint }}</span>
              </div>
              <div class="model-cap-hint-row">
                <span class="model-cap-label">{{ t('person.modelCapabilitiesReviewHint') }}</span>
                <span class="model-cap-hint-text">{{ item.review_hint }}</span>
              </div>
            </div>
          </article>
        </div>
        <NEmpty
          v-else-if="!loading"
          :description="payload?.available ? t('person.modelCapabilitiesNoMatch') : t('person.modelCapabilitiesEmpty')"
        />
      </NSpin>
    </div>
  </NModal>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.model-cap-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: min(72vh, 680px);
}

.model-cap-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.model-cap-search {
  flex: 1;
  min-width: 200px;
}

.model-cap-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.model-cap-meta {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: $text-muted;
}

.model-cap-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  max-height: min(56vh, 520px);
  padding-inline-end: 2px;
}

.model-cap-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  background: $bg-card;
  color: $text-primary;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 8px);
}

.model-cap-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.model-cap-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.model-cap-id {
  font-size: 13px;
  font-weight: 600;
  color: $text-primary;
  word-break: break-all;
}

.model-cap-ranks {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.model-cap-rank-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: $text-secondary;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 6px);
}

.model-cap-rank-kind {
  color: $text-muted;
}

.model-cap-tags-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 8px 14px;
}

.model-cap-tag-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.model-cap-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.model-cap-label {
  font-size: 11px;
  font-weight: 600;
  color: $text-muted;
}

.model-cap-none {
  font-size: 12px;
  color: $text-muted;
}

.model-cap-hints {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 6px;
  border-top: var(--border-width, 1px) solid $border-light;
}

.model-cap-hint-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  font-size: 12px;
}

.model-cap-hint-text {
  color: $text-secondary;
  line-height: 1.45;
}

.model-cap-gap-btn {
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
}

.model-cap-check {
  margin-inline-end: 3px;
  font-weight: 700;
}

.model-cap-popover {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
  color: $text-primary;
}

.model-cap-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.model-cap-popover-name {
  font-weight: 600;
  color: $text-primary;
}

.model-cap-popover-status {
  margin: 0;
  color: $text-secondary;
  line-height: 1.45;
}

.model-cap-popover-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  color: $text-secondary;
}

.model-cap-popover-meta > div {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: baseline;
}

.model-cap-popover-actions {
  display: flex;
  justify-content: flex-end;
  padding-top: 4px;
  border-top: var(--border-width, 1px) solid $border-light;
}
</style>
