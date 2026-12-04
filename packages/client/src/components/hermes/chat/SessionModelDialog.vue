<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { NButton, NInput, NSelect } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import type { AvailableModelGroup } from '@/api/hermes/system'
import ModelCascader from '@/components/hermes/models/ModelCascader.vue'
import { useModelsStore } from '@/stores/hermes/models'

const { show, groups, provider, model, allowMoa } = defineProps<{
  show: boolean
  groups: AvailableModelGroup[]
  provider: string
  model: string
  allowMoa: boolean
}>()

const emit = defineEmits<{
  'update:show': [show: boolean]
  select: [value: { provider: string; model: string }]
  refresh: []
}>()

const { t } = useI18n()
const modelsStore = useModelsStore()
const customProvider = shallowRef('')
const customModel = shallowRef('')

const providerOptions = computed(() => groups
  .filter(group => group.provider !== 'moa')
  .map(group => ({ label: group.label || group.provider, value: group.provider })))

watch(() => show, open => {
  if (!open) return
  customModel.value = ''
  customProvider.value = provider && provider !== 'moa'
    ? provider
    : providerOptions.value[0]?.value || ''
})

watch(providerOptions, options => {
  if (!options.some(option => option.value === customProvider.value)) {
    customProvider.value = provider !== 'moa' && options.some(option => option.value === provider)
      ? provider
      : options[0]?.value || ''
  }
})

function submitCustom() {
  const nextModel = customModel.value.trim()
  const nextProvider = customProvider.value
  if (!nextModel || !nextProvider) return
  emit('select', { provider: nextProvider, model: nextModel })
}
</script>

<template>
  <ModelCascader
    :show="show"
    :groups="groups"
    :allow-moa="allowMoa"
    :provider="provider"
    :model="model"
    :heading="t('chat.setModelTitle')"
    :title="t('chat.setModelTitle')"
    @update:show="emit('update:show', $event)"
    @select="emit('select', { provider: $event.provider, model: $event.model })"
  >
    <template #toolbar>
      <NButton
        size="tiny"
        quaternary
        class="session-model-dialog-refresh"
        :loading="modelsStore.refreshingModelCache"
        @click="emit('refresh')"
      >
        {{ t('models.refreshFromGateway') }}
      </NButton>
    </template>
    <template #footer>
      <div class="session-model-dialog-footer">
        <div class="session-model-dialog-custom">
          <NSelect
            v-model:value="customProvider"
            :options="providerOptions"
            size="small"
            class="session-model-dialog-provider"
          />
          <NInput
            v-model:value="customModel"
            :placeholder="t('models.customModelPlaceholder')"
            size="small"
            @keydown.enter="submitCustom"
          />
        </div>
        <div class="session-model-dialog-hint">{{ t('models.customModelHint') }}</div>
      </div>
    </template>
  </ModelCascader>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.session-model-dialog-refresh {
  flex-shrink: 0;
}

.session-model-dialog-footer {
  display: flex;
  flex-direction: column;
  gap: calc(8px * var(--spacing-scale, 1));
  padding: 0 14px 14px;
  flex-shrink: 0;
}

.session-model-dialog-custom {
  display: flex;
  align-items: center;
  gap: calc(8px * var(--spacing-scale, 1));
}

.session-model-dialog-provider {
  width: 42%;
  flex-shrink: 0;
}

.session-model-dialog-hint {
  color: $text-muted;
  font-size: calc(var(--font-size-base, 14px) * 11 / 14);
}
</style>
