<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NAlert, NButton, NInputNumber, NSelect, NSwitch } from 'naive-ui'
import { personRequest, type PersonAgentPreset, type PersonGeneralSettings, type PersonModel, type PersonModelGroup, type PersonSnapshot } from '@/api/person'
import type { AvailableModelGroup } from '@/api/hermes/system'
import type { ProviderApiMode } from '@/api/studio/provider-api-mode'
import ModelCascader from '@/components/hermes/models/ModelCascader.vue'
import ModelProtocolModal from '@/components/hermes/models/ModelProtocolModal.vue'
import { useModelProtocolSelection } from '@/composables/useModelProtocolSelection'
import { isAuthModelProvider } from '@/utils/codingAgentProviders'
import { modelReasoningEfforts } from '@/utils/model-reasoning-effort'
import PersonPanelIcon from './PersonPanelIcon.vue'

const props = defineProps<{
  settings: PersonGeneralSettings
  defaultModel?: PersonModel | null
  defaultEffectiveModel?: PersonModel | null
  defaultReasoningEffort?: string
  defaultReasoningEfforts?: string[]
  defaultNewBotAgentId?: string | null
  agents?: PersonAgentPreset[]
  compression: PersonSnapshot['compression']
  contextTokens: number
  modelLabel: string
  saving: boolean
  busy: boolean
  saveError?: string
  save: (patch: Record<string, unknown>) => Promise<boolean>
}>()
const { t, te } = useI18n()
const keys = ['compressionThreshold', 'maxSteps', 'maxConcurrentTasks', 'taskTimeoutMinutes', 'timezone'] as const
const sameModel = (left: PersonModel | null | undefined, right: PersonModel | null | undefined) => (
  (!left && !right) || (!!left && !!right
    && left.profile === right.profile
    && left.provider === right.provider
    && left.model === right.model
    && (left.apiMode || '') === (right.apiMode || ''))
)
const pickSettings = (): PersonGeneralSettings => ({ maxSteps: props.settings.maxSteps,
  maxConcurrentTasks: props.settings.maxConcurrentTasks, taskTimeoutMinutes: props.settings.taskTimeoutMinutes, timezone: props.settings.timezone, compressionThreshold: props.settings.compressionThreshold })
const draft = ref<{
  compressionThreshold: number | null
  maxSteps: number | null
  maxConcurrentTasks: number | null
  taskTimeoutMinutes: number | null
  timezone: string
  defaultModel: PersonModel | null
  defaultReasoningEffort: string
  defaultNewBotAgentId: string | null
}>({
  ...pickSettings(),
  defaultModel: props.defaultModel ? { ...props.defaultModel } : null,
  defaultReasoningEffort: props.defaultReasoningEffort ?? '',
  defaultNewBotAgentId: props.defaultNewBotAgentId ?? null,
})
const saved = ref(false)
const generalDirty = computed(() => keys.some(key => draft.value[key] !== props.settings[key]))
const defaultsDirty = computed(() => !sameModel(draft.value.defaultModel, props.defaultModel ?? null)
  || draft.value.defaultReasoningEffort !== (props.defaultReasoningEffort ?? '')
  || draft.value.defaultNewBotAgentId !== (props.defaultNewBotAgentId ?? null))
const dirty = computed(() => generalDirty.value || defaultsDirty.value)
const blockedByBusy = computed(() => props.busy && generalDirty.value)
// Live updates refresh untouched fields without discarding this tab's draft.
watch(pickSettings, (next, previous) => {
  for (const key of keys) {
    if (draft.value[key] !== previous[key]) continue
    if (key === 'timezone') draft.value.timezone = next.timezone
    else draft.value[key] = next[key]
  }
})
watch(() => props.defaultModel ?? null, (next, previous) => {
  if (sameModel(draft.value.defaultModel, previous)) draft.value.defaultModel = next ? { ...next } : null
}, { deep: true })
watch(() => props.defaultReasoningEffort ?? '', (next, previous) => {
  if (draft.value.defaultReasoningEffort === previous) draft.value.defaultReasoningEffort = next
})
watch(() => props.defaultNewBotAgentId ?? null, (next, previous) => {
  if (draft.value.defaultNewBotAgentId === previous) draft.value.defaultNewBotAgentId = next
})
watch(draft, () => { saved.value = false }, { deep: true })

const showDefaultModelPicker = ref(false)
const modelsLoading = ref(false)
const defaultModelTrigger = ref<HTMLElement | null>(null)
const modelGroups = ref<PersonModelGroup[]>([])
const modelKey = (profile: string, provider: string) => JSON.stringify([profile, provider])
const pickerGroups = computed<AvailableModelGroup[]>(() => modelGroups.value.map(group => ({
  ...group,
  provider: modelKey(group.profile, group.provider),
  label: new Set(modelGroups.value.map(item => item.profile)).size > 1 ? `${group.label} · ${group.profile}` : group.label,
  base_url: '',
  api_key: '',
})))
const effectiveDraftModel = computed(() => draft.value.defaultModel ?? props.defaultEffectiveModel ?? null)
const defaultPickerProvider = computed(() => effectiveDraftModel.value ? modelKey(effectiveDraftModel.value.profile, effectiveDraftModel.value.provider) : '')
function displayModel(model: string, provider: string) {
  return pickerGroups.value.find(group => group.provider === provider)?.model_meta?.[model]?.alias || model
}
const defaultModelLabel = computed(() => {
  if (draft.value.defaultModel) {
    return displayModel(draft.value.defaultModel.model, modelKey(draft.value.defaultModel.profile, draft.value.defaultModel.provider))
  }
  if (props.defaultEffectiveModel) {
    const resolved = displayModel(props.defaultEffectiveModel.model, modelKey(props.defaultEffectiveModel.profile, props.defaultEffectiveModel.provider))
    return `${t('person.followingGlobalModel')} · ${resolved}`
  }
  return t('person.followingGlobalModel')
})
const availableDefaultEfforts = computed(() => {
  if (draft.value.defaultModel && !sameModel(draft.value.defaultModel, props.defaultModel ?? null)) {
    return modelReasoningEfforts(pickerGroups.value, modelKey(draft.value.defaultModel.profile, draft.value.defaultModel.provider), draft.value.defaultModel.model)
  }
  return props.defaultReasoningEfforts ?? []
})
const effortOptions = computed(() => [
  { label: t('person.defaultEffort'), value: '' },
  ...availableDefaultEfforts.value.map(value => {
    const key = `chat.reasoningEffort.options.${value}`
    return { label: te(key) ? t(key) : value, value }
  }),
])
const agentSelectOptions = computed(() => [
  { label: t('person.agentSmartMatch'), value: '' },
  ...(props.agents || []).map(agent => ({ label: agent.name, value: agent.id })),
])
async function openDefaultModels(event: MouseEvent) {
  defaultModelTrigger.value = event.currentTarget as HTMLElement
  showDefaultModelPicker.value = true
  modelsLoading.value = true
  try {
    modelGroups.value = (await personRequest<{ groups: PersonModelGroup[] }>('/models', undefined, 'GET')).groups
  } finally {
    modelsLoading.value = false
  }
}
const modelProtocol = useModelProtocolSelection(applyDefaultModel, computed(() => modelsLoading.value || props.saving))
const { show: showModelProtocol, apiMode: selectedModelApiMode } = modelProtocol
watch(showDefaultModelPicker, value => { if (!value) modelProtocol.cancel() })
function selectDefaultModel(selection: { provider: string; model: string; apiMode?: ProviderApiMode }) {
  const group = modelGroups.value.find(group => modelKey(group.profile, group.provider) === selection.provider)
  if (!group) return
  if (isAuthModelProvider(group.provider)) { applyDefaultModel(selection); return }
  modelProtocol.select(selection, effectiveDraftModel.value ? { ...effectiveDraftModel.value, provider: defaultPickerProvider.value } : undefined, !!group.api_mode_by_model)
}
function applyDefaultModel(selection: { provider: string; model: string; apiMode?: ProviderApiMode }) {
  const group = modelGroups.value.find(group => modelKey(group.profile, group.provider) === selection.provider)
  if (!group) return
  draft.value.defaultModel = { profile: group.profile, provider: group.provider, model: selection.model, apiMode: selection.apiMode }
  const nextEfforts = modelReasoningEfforts(pickerGroups.value, selection.provider, selection.model)
  if (draft.value.defaultReasoningEffort && !nextEfforts.includes(draft.value.defaultReasoningEffort)) {
    draft.value.defaultReasoningEffort = ''
  }
  showDefaultModelPicker.value = false
}
function resetToGlobalDefaultModel() {
  draft.value.defaultModel = null
  if (draft.value.defaultReasoningEffort && !(props.defaultReasoningEfforts ?? []).includes(draft.value.defaultReasoningEffort)) {
    draft.value.defaultReasoningEffort = ''
  }
}

const supportedTimezones = (Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone')
  || ['Asia/Shanghai', 'Asia/Tokyo', 'Europe/London', 'America/New_York', 'America/Los_Angeles']
const timezones = computed(() => [...new Set(['UTC', props.settings.timezone, ...supportedTimezones])].map(value => ({ label: value, value })))
const integerInRange = (value: number | null, min: number, max: number) => value !== null && Number.isSafeInteger(value) && value >= min && value <= max
const compressionPercent = computed(() => Math.round((draft.value.compressionThreshold ?? props.compression.globalThreshold) * 100))
const compressionTokens = computed(() => Math.floor(props.contextTokens * compressionPercent.value / 100).toLocaleString())
const valid = computed(() => integerInRange(draft.value.maxSteps, 2, 30) && integerInRange(draft.value.maxConcurrentTasks, 1, 12) && !!draft.value.timezone
  && (draft.value.taskTimeoutMinutes === -1 || integerInRange(draft.value.taskTimeoutMinutes, 1, 35_791))
  && (draft.value.compressionThreshold === null || (draft.value.compressionThreshold >= 0.05 && draft.value.compressionThreshold <= 0.95)))
function reset() {
  draft.value = {
    ...pickSettings(),
    defaultModel: props.defaultModel ? { ...props.defaultModel } : null,
    defaultReasoningEffort: props.defaultReasoningEffort ?? '',
    defaultNewBotAgentId: props.defaultNewBotAgentId ?? null,
  }
  saved.value = false
}
async function submit() {
  if (!valid.value || !dirty.value || blockedByBusy.value || props.saving) return
  const patch: Record<string, unknown> = Object.fromEntries(keys.filter(key => draft.value[key] !== props.settings[key]).map(key => [key, draft.value[key]]))
  if (!sameModel(draft.value.defaultModel, props.defaultModel ?? null)) {
    patch.default_model = draft.value.defaultModel
  }
  if (draft.value.defaultReasoningEffort !== (props.defaultReasoningEffort ?? '')) {
    patch.default_reasoning_effort = draft.value.defaultReasoningEffort
  }
  if (draft.value.defaultNewBotAgentId !== (props.defaultNewBotAgentId ?? null)) {
    patch.default_bot_agent_id = draft.value.defaultNewBotAgentId
  }
  saved.value = await props.save(patch)
}
</script>

<template>
  <form class="person-panel person-general-settings" @submit.prevent="submit">
    <header class="panel-heading"><div><h2>{{ t('person.generalSettings') }}</h2><p>{{ t('person.generalSettingsHint') }}</p></div></header>
    <NAlert v-if="saveError" class="panel-error" type="error">{{ saveError }}</NAlert>
    <NAlert v-if="blockedByBusy" class="panel-error" type="info">{{ t('person.settingsBusy') }}</NAlert>
    <div class="panel-grid">
      <section class="panel-tile context-card" data-theme-surface="card" aria-labelledby="person-new-bot-defaults-title">
        <div class="setting-heading"><span class="tile-icon"><PersonPanelIcon name="settings" /></span><div><h3 id="person-new-bot-defaults-title">{{ t('person.newBotDefaults') }}</h3><p>{{ t('person.newBotDefaultsHint') }}</p></div></div>
        <div class="setting-fields">
          <div class="default-model-field">
            <span class="field-label">{{ t('person.newBotDefaultModel') }}</span>
            <div class="default-model-row">
              <NButton secondary size="small" :disabled="saving" :aria-expanded="showDefaultModelPicker" @click="openDefaultModels">
                <span class="default-model-label">{{ defaultModelLabel }}</span>
              </NButton>
              <NButton v-if="draft.defaultModel" quaternary size="small" :disabled="saving" @click="resetToGlobalDefaultModel">
                {{ t('person.useGlobalModel') }}
              </NButton>
            </div>
          </div>
          <label v-if="availableDefaultEfforts.length">
            <span>{{ t('person.newBotDefaultEffort') }}</span>
            <NSelect v-model:value="draft.defaultReasoningEffort" :options="effortOptions" :disabled="saving" :aria-label="t('person.newBotDefaultEffort')" />
          </label>
          <label>
            <span>{{ t('person.newBotDefaultAgent') }}</span>
            <NSelect :value="draft.defaultNewBotAgentId || ''" :options="agentSelectOptions" :disabled="saving" :aria-label="t('person.newBotDefaultAgent')" @update:value="value => { draft.defaultNewBotAgentId = value || null }" />
          </label>
        </div>
      </section>
      <section class="panel-tile context-card" data-theme-surface="card" aria-labelledby="person-context-title">
        <div class="setting-heading"><span class="tile-icon"><PersonPanelIcon name="memory" /></span><div><h3 id="person-context-title">{{ t('person.contextBudget') }}</h3><p>{{ t('person.contextBudgetHint') }}</p></div></div>
        <div class="model-context"><span class="model-context-name" :title="modelLabel">{{ modelLabel }}</span><span class="model-context-capacity"><strong>{{ contextTokens ? contextTokens.toLocaleString() : '—' }}</strong> tokens</span></div>
        <p class="setting-note">{{ t('person.contextBudgetLimit') }}</p>
        <div class="compression-setting">
          <div class="compression-heading"><label for="person-compression-threshold">{{ t('settings.compression.threshold') }}</label><span class="compression-inherit">{{ t('person.followGlobalCompression') }}<NSwitch :value="draft.compressionThreshold === null" :disabled="saving" :aria-label="t('person.followGlobalCompression')" @update:value="draft.compressionThreshold = $event ? null : compressionPercent / 100" /></span></div>
          <NInputNumber id="person-compression-threshold" :value="compressionPercent" :min="5" :max="95" :step="5" :precision="0" :disabled="saving || draft.compressionThreshold === null" :input-props="{ 'aria-label': t('settings.compression.threshold') }" @update:value="value => { if (value !== null) draft.compressionThreshold = value / 100 }"><template #suffix>%</template></NInputNumber>
          <p class="setting-note">{{ compression.enabled ? t('person.compressionThresholdHint', { percent: compressionPercent, tokens: compressionTokens }) : t('person.compressionDisabled') }}</p>
        </div>
      </section>
      <section class="panel-tile" data-theme-surface="card" aria-labelledby="person-runtime-title">
        <div class="setting-heading"><span class="tile-icon"><PersonPanelIcon name="agents" /></span><h3 id="person-runtime-title">{{ t('person.runLimits') }}</h3></div>
        <div class="setting-fields">
          <label><span>{{ t('person.maxSteps') }}</span><NInputNumber v-model:value="draft.maxSteps" :min="2" :max="30" :precision="0" :disabled="saving" :input-props="{ 'aria-label': t('person.maxSteps') }" /><small>{{ t('person.maxStepsHint') }}</small></label>
          <label><span>{{ t('person.taskTimeoutMinutes') }}</span><NInputNumber v-model:value="draft.taskTimeoutMinutes" :min="-1" :max="35791" :precision="0" :disabled="saving" :input-props="{ 'aria-label': t('person.taskTimeoutMinutes') }" /><small>{{ t('person.taskTimeoutMinutesHint') }}</small></label>
          <label><span>{{ t('person.maxConcurrentTasks') }}</span><NInputNumber v-model:value="draft.maxConcurrentTasks" :min="1" :max="12" :precision="0" :disabled="saving" :input-props="{ 'aria-label': t('person.maxConcurrentTasks') }" /><small>{{ t('person.maxConcurrentTasksHint') }}</small></label>
        </div>
      </section>
      <section class="panel-tile" data-theme-surface="card" aria-labelledby="person-timezone-title">
        <div class="setting-heading"><span class="tile-icon"><PersonPanelIcon name="schedule" /></span><h3 id="person-timezone-title">{{ t('person.timezone') }}</h3></div>
        <NSelect v-model:value="draft.timezone" filterable :options="timezones" :disabled="saving" :aria-label="t('person.timezone')" />
        <p class="setting-note">{{ t('person.timezoneHint') }}</p>
      </section>
    </div>
    <footer class="editor-actions general-actions">
      <span class="save-status" role="status">{{ saved ? t('person.settingsSaved') : dirty ? t('person.unsavedSettings') : '' }}</span>
      <NButton :disabled="saving || !dirty" @click="reset">{{ t('common.cancel') }}</NButton>
      <NButton attr-type="submit" type="primary" :loading="saving" :disabled="blockedByBusy || saving || !dirty || !valid">{{ t('common.save') }}</NButton>
    </footer>
    <ModelCascader v-model:show="showDefaultModelPicker" :groups="pickerGroups" :custom-models="{}" :display-name="displayModel"
      :provider="defaultPickerProvider" :model="effectiveDraftModel?.model" :loading="modelsLoading || saving" :trigger-element="defaultModelTrigger"
      :close-on-select="false" :title="t('chat.setModelTitle')" @select="selectDefaultModel" />
    <ModelProtocolModal v-model:show="showModelProtocol" v-model:value="selectedModelApiMode"
      @confirm="modelProtocol.confirm" @cancel="modelProtocol.cancel" />
  </form>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;
@use './person-panels';
.context-card { grid-column: 1 / -1; }
.setting-heading { display: flex; align-items: center; gap: 14px; margin-bottom: 24px; }
.setting-heading p { margin: 6px 0 0; color: $text-secondary; font-size: 13px; line-height: 1.7; }
.model-context { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 24px; }
.model-context-name { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; }
.model-context-capacity { color: $text-secondary; font-size: 12px; }
.model-context-capacity strong { color: $text-primary; font-size: 24px; font-weight: 600; font-variant-numeric: tabular-nums; }
.default-model-field { display: flex; flex-direction: column; gap: 8px; font-size: 13px; }
.default-model-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.default-model-label { max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.setting-note, .setting-fields small { color: $text-secondary; font-size: 12px; line-height: 1.8; }
.setting-note { margin: 16px 0 0; }
.compression-setting { margin-top: 24px; padding-top: 20px; border-top: 1px solid $border-light; }
.compression-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; font-size: 13px; }
.compression-inherit { display: flex; align-items: center; gap: 10px; font-size: 12px; color: $text-secondary; }
.compression-setting .n-input-number { max-width: 240px; }
.setting-fields { display: flex; flex-direction: column; gap: 20px; }
.setting-fields label { display: flex; flex-direction: column; gap: 8px; font-size: 13px; }
.save-status { margin-inline-end: auto; font-size: 12px; color: $text-secondary; }
@media (max-width: 640px) {
  .setting-heading { align-items: flex-start; }
  .general-actions { flex-wrap: wrap; }
}
</style>
