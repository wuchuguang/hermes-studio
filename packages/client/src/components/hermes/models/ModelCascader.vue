<script setup lang="ts">
import { providerModelApiMode } from '@/utils/codingAgentProviders'
import { computed, nextTick, ref, shallowRef, useId, watch } from 'vue'
import { NButton, NInput, NModal, NSpin } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import type { AvailableModelGroup } from '@/api/hermes/system'
import type { ProviderApiMode } from '@/api/studio/provider-api-mode'
import { useAppStore } from '@/stores/hermes/app'
import { modelCascaderGroups } from '@/utils/model-cascader'

const props = withDefaults(defineProps<{
  groups: AvailableModelGroup[]
  allowMoa?: boolean
  provider?: string
  model?: string
  show?: boolean
  triggerElement?: HTMLElement | null
  disabled?: boolean
  loading?: boolean
  removableCustom?: boolean
  closeOnSelect?: boolean
  title?: string
  heading?: string
  customModels?: Record<string, string[]>
  displayName?: (model: string, provider: string) => string
}>(), { provider: '', model: '', show: undefined, triggerElement: null, allowMoa: false, closeOnSelect: true, title: '', heading: '' })
const emit = defineEmits<{
  'update:show': [show: boolean]
  select: [value: { provider: string; model: string; apiMode?: ProviderApiMode }]
}>()
const { t } = useI18n()
const appStore = useAppStore()
const inputThemeOverrides = {
  color: 'transparent',
  colorFocus: 'transparent',
  border: '1px solid var(--border-color)',
  borderHover: '1px solid var(--border-color)',
  borderFocus: '1px solid rgba(var(--accent-primary-rgb), 0.16)',
  boxShadowFocus: '0 0 0 2px rgba(var(--accent-primary-rgb), 0.08)',
  borderRadius: 'var(--theme-input-radius, var(--radius-component, 8px))',
}
const menuId = useId()
const internalShow = ref(false)
const shown = computed(() => !props.disabled && (props.show ?? internalShow.value))
const search = ref('')
const activeProvider = ref('')
const panel = ref<HTMLElement | null>(null)
let returnFocus: HTMLElement | null = null
const groups = computed(() => modelCascaderGroups(
  props.groups.filter(group => group.provider !== 'moa' || props.allowMoa),
  props.customModels ?? appStore.customModels,
  search.value,
  props.displayName ?? appStore.displayModelName,
))
const activeGroup = computed(() => groups.value.find(group => group.provider === activeProvider.value) || groups.value[0])
const MODEL_ROW_HEIGHT = 48
const MODEL_WINDOW = 80
const MODEL_WINDOW_THRESHOLD = 120
const modelScrollTop = shallowRef(0)
let pinningSelection = false
const listedModels = computed(() => activeGroup.value?.models || [])
const windowedModels = computed(() => listedModels.value.length > MODEL_WINDOW_THRESHOLD)
const modelWindowStart = computed(() => {
  if (!windowedModels.value) return 0
  const start = Math.floor(modelScrollTop.value / MODEL_ROW_HEIGHT) - 12
  const maxStart = Math.max(0, listedModels.value.length - MODEL_WINDOW)
  return Math.max(0, Math.min(start, maxStart))
})
const visibleModels = computed(() => windowedModels.value
  ? listedModels.value.slice(modelWindowStart.value, modelWindowStart.value + MODEL_WINDOW)
  : listedModels.value)
const modelOffset = computed(() => windowedModels.value ? modelWindowStart.value * MODEL_ROW_HEIGHT : 0)
const modelPad = computed(() => windowedModels.value
  ? Math.max(0, listedModels.value.length - modelWindowStart.value - visibleModels.value.length) * MODEL_ROW_HEIGHT
  : 0)

function modelPane() {
  return panel.value?.querySelector<HTMLElement>('.model-cascader-models') || null
}
function resetModelScroll() {
  modelScrollTop.value = 0
  const pane = modelPane()
  if (pane) pane.scrollTop = 0
}
function onModelsScroll(event: Event) {
  if (!windowedModels.value) return
  const top = (event.currentTarget as HTMLElement).scrollTop
  const start = Math.floor(top / MODEL_ROW_HEIGHT) - 12
  const current = Math.floor(modelScrollTop.value / MODEL_ROW_HEIGHT) - 12
  if (start !== current) modelScrollTop.value = top
}
async function revealModel(model: string) {
  const index = listedModels.value.indexOf(model)
  if (index < 0) return
  const pane = modelPane()
  if (!pane) return
  if (windowedModels.value) {
    const top = index * MODEL_ROW_HEIGHT
    pane.scrollTop = top
    modelScrollTop.value = top
    await nextTick()
  }
  pane.querySelector<HTMLElement>(`[data-model="${CSS.escape(model)}"] .model-cascader-item:not(:disabled)`)?.focus()
}

function setShow(show: boolean) {
  if (props.loading || (show && props.disabled)) return
  internalShow.value = show
  emit('update:show', show)
}
watch(shown, async show => {
  if (!show) return
  returnFocus = props.triggerElement || (document.activeElement instanceof HTMLElement ? document.activeElement : null)
  pinningSelection = true
  search.value = ''
  activeProvider.value = props.provider || props.groups[0]?.provider || ''
  modelScrollTop.value = 0
  await nextTick()
  const selectedIndex = props.provider === activeProvider.value ? listedModels.value.indexOf(props.model) : -1
  if (selectedIndex > 0 && windowedModels.value) {
    const pane = modelPane()
    const top = selectedIndex * MODEL_ROW_HEIGHT
    if (pane) pane.scrollTop = top
    modelScrollTop.value = top
    await nextTick()
  }
  pinningSelection = false
  focusPanel()
})
// Capture focus before Escape can reach an underlying mobile drawer.
watch(panel, element => { if (element) focusPanel() }, { flush: 'post' })
function focusPanel() {
  if (!shown.value) return
  panel.value?.focus()
  panel.value?.querySelector('.model-cascader-item.active')?.scrollIntoView({ block: 'nearest' })
}
function restoreFocus() {
  if (!shown.value && document.activeElement === document.body) returnFocus?.focus()
}
watch(groups, value => {
  if (value.some(group => group.provider === activeProvider.value)) return
  activeProvider.value = value.find(group => group.provider === props.provider)?.provider || value[0]?.provider || ''
  resetModelScroll()
})
watch(search, () => {
  if (shown.value && !pinningSelection) resetModelScroll()
})
watch(() => props.provider, provider => {
  if (!shown.value || !provider || provider === activeProvider.value) return
  if (!groups.value.some(group => group.provider === provider)) return
  activeProvider.value = provider
  resetModelScroll()
})

function selectProvider(provider: string) {
  if (props.loading || provider === activeProvider.value) return
  activeProvider.value = provider
  resetModelScroll()
}
function selectModel(model: string) {
  const group = activeGroup.value
  if (!group || props.loading || group.model_meta?.[model]?.disabled) return
  emit('select', { model, provider: group.provider, apiMode: providerModelApiMode(group, model) })
  if (props.closeOnSelect) setShow(false)
}
function isCustom(model: string) {
  return ((props.customModels ?? appStore.customModels)[activeGroup.value?.provider || ''] || []).includes(model)
}
function open(event: MouseEvent) {
  returnFocus = event.currentTarget as HTMLElement
  setShow(true)
}
function dismiss(event: KeyboardEvent) {
  event.preventDefault()
  event.stopPropagation()
  if (props.loading) return
  setShow(false)
}
function focusColumn(column: 'providers' | 'models') {
  const className = column === 'providers' ? 'model-cascader-provider' : 'model-cascader-item'
  const root = panel.value?.querySelector(`.model-cascader-${column}`)
  const target = root?.querySelector<HTMLElement>(`.${className}.active:not(:disabled)`) || root?.querySelector<HTMLElement>(`.${className}:not(:disabled)`)
  target?.focus()
}
function navigate(event: KeyboardEvent, column: 'providers' | 'models') {
  if (event.key === 'ArrowRight' && column === 'providers') { event.preventDefault(); focusColumn('models'); return }
  if (event.key === 'ArrowLeft' && column === 'models') { event.preventDefault(); focusColumn('providers'); return }
  if (column === 'models' && windowedModels.value && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault()
    const models = listedModels.value
    if (!models.length) return
    const current = (event.target as HTMLElement).closest('[data-model]')?.getAttribute('data-model') || ''
    const index = models.indexOf(current)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? models.length - 1 : index + (event.key === 'ArrowDown' ? 1 : -1)
    const clamped = (next + models.length) % models.length
    void revealModel(models[clamped] || '')
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const className = column === 'providers' ? 'model-cascader-provider' : 'model-cascader-item'
  const buttons = [...(panel.value?.querySelectorAll<HTMLElement>(`.model-cascader-${column} .${className}:not(:disabled)`) || [])]
  const index = buttons.indexOf(event.target as HTMLElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
  buttons[next]?.focus()
}
async function openWithKeyboard(event: KeyboardEvent) {
  event.preventDefault()
  returnFocus = event.currentTarget as HTMLElement
  setShow(true)
  await nextTick()
  focusColumn('providers')
}
</script>

<template>
  <slot name="trigger" :show="shown" :open="open" :open-with-keyboard="openWithKeyboard" />
  <NModal
    :show="shown" preset="card" class="model-cascader-modal" :aria-label="title || t('models.title')"
    :style="{ width: 'min(640px, calc(100vw - 24px))', height: 'min(560px, calc(100dvh - 24px))' }"
    :content-style="{ padding: '0', minHeight: '0', display: 'flex', overflow: 'hidden' }"
    :mask-closable="!loading" :close-on-esc="!loading" :closable="false" :bordered="false" :auto-focus="false"
    @update:show="setShow" @after-leave="restoreFocus"
  >
    <div ref="panel" class="model-cascader" role="group" :aria-label="title || heading || t('models.title')" tabindex="-1" @keydown.esc="dismiss">
      <div v-if="heading" class="model-cascader-title">{{ heading }}</div>
      <div class="model-cascader-search">
        <NInput v-model:value="search" :theme-overrides="inputThemeOverrides" :placeholder="t('models.searchPlaceholder')" :disabled="loading" clearable size="small" @keydown.down.prevent="focusColumn('providers')">
          <template #prefix>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></svg>
          </template>
        </NInput>
        <slot name="toolbar" />
        <NButton class="model-cascader-close" size="small" quaternary circle :disabled="loading" :aria-label="t('common.close')" :title="t('common.close')" @click="setShow(false)">
          <template #icon>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </template>
        </NButton>
      </div>
      <NSpin class="model-cascader-lists" content-class="model-cascader-list-content" :show="loading" :description="t('chat.modelSwitching')">
        <div class="model-cascader-columns" :aria-busy="loading">
          <div class="model-cascader-column model-cascader-providers" role="menu" :aria-label="t('models.providerColumn')" @keydown="navigate($event, 'providers')">
            <div class="model-cascader-heading">{{ t('models.providerColumn') }}</div>
            <button v-for="group in groups" :key="group.provider" type="button" role="menuitem"
              class="model-cascader-provider" :class="{ active: group.provider === activeGroup?.provider }"
              :disabled="loading" :aria-expanded="group.provider === activeGroup?.provider" aria-haspopup="menu" :aria-controls="menuId"
              :title="group.label || group.provider" @focus="selectProvider(group.provider)" @click="selectProvider(group.provider)">
              <span>{{ group.provider === 'moa' ? t('chat.moaPresets') : group.label || group.provider }}</span>
              <small>{{ group.models.filter(model => model !== '').length }}</small><span aria-hidden="true">›</span>
            </button>
          </div>
          <div class="model-cascader-model-pane">
            <div class="model-cascader-heading" :title="activeGroup?.label">{{ activeGroup?.label || t('models.title') }}</div>
            <div :id="menuId" class="model-cascader-column model-cascader-models" role="menu" :aria-label="t('models.title')" @scroll="onModelsScroll" @keydown="navigate($event, 'models')">
              <div v-if="windowedModels" class="model-cascader-spacer" :style="{ height: `${modelOffset}px` }" aria-hidden="true" />
              <div v-for="model in visibleModels" :key="model" class="model-cascader-model-row" :class="{ 'is-windowed': windowedModels }" :data-model="model">
                <button type="button" role="menuitemradio" class="model-cascader-item"
                  :class="{ active: model === props.model && activeGroup?.provider === props.provider }"
                  :aria-checked="model === props.model && activeGroup?.provider === props.provider"
                  :aria-disabled="loading || !!activeGroup?.model_meta?.[model]?.disabled"
                  :disabled="loading || !!activeGroup?.model_meta?.[model]?.disabled"
                  :title="activeGroup?.model_meta?.[model]?.disabled ? t('models.disabledTooltip') : model" @click="selectModel(model)">
                  <span class="model-cascader-item-label">
                    <span>{{ (displayName || appStore.displayModelName)(model, activeGroup!.provider) }}</span>
                    <small v-if="!displayName && appStore.getModelAlias(model, activeGroup!.provider)">{{ t('models.aliasCanonical', { model }) }}</small>
                    <span class="model-cascader-badges">
                      <small v-if="activeGroup?.model_meta?.[model]?.preview">{{ t('models.previewBadge') }}</small>
                      <small v-if="activeGroup?.model_meta?.[model]?.disabled">{{ t('models.disabledBadge') }}</small>
                      <small v-if="isCustom(model)">{{ t('models.customBadge') }}</small>
                    </span>
                  </span>
                  <span v-if="model === props.model && activeGroup?.provider === props.provider" aria-hidden="true">✓</span>
                </button>
                <button v-if="removableCustom && isCustom(model)" class="model-cascader-remove" type="button" :disabled="loading"
                  :aria-label="t('models.removeCustomModel')" :title="t('models.removeCustomModel')" @click="appStore.removeCustomModel(model, activeGroup!.provider)">×</button>
              </div>
              <div v-if="windowedModels" class="model-cascader-spacer" :style="{ height: `${modelPad}px` }" aria-hidden="true" />
              <div v-if="!listedModels.length" class="model-cascader-empty">{{ search ? t('models.noResults') : t('models.noModels') }}<slot name="empty" /></div>
            </div>
          </div>
        </div>
      </NSpin>
      <slot name="footer" />
    </div>
  </NModal>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;
.model-cascader-modal { background: var(--theme-card-bg, $bg-card); border-radius: var(--radius-component, 14px); overflow: hidden; }
.model-cascader { display: flex; flex-direction: column; width: 100%; min-height: 0; color: $text-primary; outline: none; }
.model-cascader-title { padding: 14px 14px 0; flex-shrink: 0; color: $text-primary; font-size: calc(var(--font-size-base, 14px) * 16 / 14); font-weight: 600; }
.model-cascader-search { display: flex; align-items: center; gap: calc(8px * var(--spacing-scale, 1)); padding: 14px; flex-shrink: 0; }
.model-cascader-search :deep(.n-input) { flex: 1; min-width: 0; }
.model-cascader-close { flex-shrink: 0; }
.model-cascader-lists { flex: 1; min-height: 0; margin: 0 12px 12px; border: var(--border-width, 1px) solid $border-color; border-radius: var(--radius-component, 10px); overflow: hidden; }
.model-cascader-lists :deep(.model-cascader-list-content) { height: 100%; }
.model-cascader-columns { display: grid; grid-template-columns: minmax(0, 38%) minmax(0, 1fr); height: 100%; min-height: 0; }
.model-cascader-column { overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; padding: calc(6px * var(--spacing-scale, 1)); min-width: 0; min-height: 0; }
.model-cascader-model-pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; border-inline-start: var(--border-width, 1px) solid $border-color; overflow: hidden; }
.model-cascader-models { flex: 1; overflow-anchor: none; }
.model-cascader-heading { flex-shrink: 0; padding: calc(6px * var(--spacing-scale, 1)) calc(8px * var(--spacing-scale, 1)) calc(8px * var(--spacing-scale, 1)); color: $text-muted; font-size: calc(var(--font-size-base, 14px) * 11 / 14); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-cascader-model-row.is-windowed { height: 48px; overflow: hidden; }
.model-cascader-model-row.is-windowed .model-cascader-item { height: 100%; overflow: hidden; }
.model-cascader-provider, .model-cascader-item { display: flex; align-items: center; gap: calc(6px * var(--spacing-scale, 1)); width: 100%; padding: calc(8px * var(--spacing-scale, 1)); border: 0; border-radius: $radius-sm; background: transparent; color: $text-secondary; cursor: pointer; text-align: start; font: inherit; font-size: calc(var(--font-size-base, 14px) * 12 / 14);
  &:hover:not(:disabled) { background: $bg-secondary; color: $text-primary; }
  &:focus-visible { outline: 2px solid $accent-primary; outline-offset: -2px; }
  &.active { color: $accent-primary; background: rgba(var(--accent-primary-rgb), 0.08); }
  &:disabled { opacity: 0.45; cursor: not-allowed; }
}
.model-cascader-provider > span:first-child { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-cascader-provider small { color: $text-muted; }
.model-cascader-model-row { display: flex; align-items: center; }
.model-cascader-item { flex: 1; min-width: 0; }
.model-cascader-item-label { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: calc(3px * var(--spacing-scale, 1)); overflow-wrap: anywhere;
  > small { color: $text-muted; font-size: calc(var(--font-size-base, 14px) * 10 / 14); }
}
.model-cascader-badges { display: flex; flex-wrap: wrap; gap: calc(4px * var(--spacing-scale, 1)); color: $text-muted; font-size: calc(var(--font-size-base, 14px) * 10 / 14); &:empty { display: none; } }
.model-cascader-remove { border: 0; border-radius: $radius-sm; background: transparent; color: $text-muted; cursor: pointer; padding: calc(4px * var(--spacing-scale, 1)); &:hover { color: $error; } }
.model-cascader-empty { display: flex; flex-direction: column; align-items: center; padding: calc(24px * var(--spacing-scale, 1)) calc(8px * var(--spacing-scale, 1)); font-size: calc(var(--font-size-base, 14px) * 12 / 14); color: $text-muted; text-align: center; }
@media (max-width: 600px) {
  .model-cascader-provider small { display: none; }
}
@media (max-width: 480px) {
  .model-cascader-search { padding: calc(10px * var(--spacing-scale, 1)); }
  .model-cascader-lists { margin: 0 8px 8px; }
  .model-cascader-columns { grid-template-columns: minmax(0, 35%) minmax(0, 1fr); }
}
</style>
