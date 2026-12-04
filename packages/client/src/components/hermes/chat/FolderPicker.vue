<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import DirectoryAutocompleteInput from '@/components/common/DirectoryAutocompleteInput.vue'
import StarIcon from '@/components/common/StarIcon.vue'
import { useDefaultWorkspace } from '@/composables/useDefaultWorkspace'

/**
 * Primary workspace directory picker powered by DirectoryAutocompleteInput.
 * Supports prefix-based path auto-completion, keyword search, keyboard
 * navigation (Tab/Enter/Arrows), and favorite pinning.
 */
const props = defineProps<{
  modelValue: string | null
  showFavorite?: boolean
  favorite?: boolean
  favoriteDisabled?: boolean
  favoriteTitle?: string
  rememberSelection?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string | null]
  'toggle-favorite': []
}>()

const { t } = useI18n()
const { recordWorkspaceUsage } = useDefaultWorkspace()
const selectedPath = ref(props.modelValue || '')
const inputText = ref(props.modelValue || '')

watch(
  () => props.modelValue,
  (v) => {
    const next = v || ''
    selectedPath.value = next
    if (next !== inputText.value) {
      inputText.value = next
    }
  },
)

function looksLikePath(value: string): boolean {
  return (
    value.startsWith('/')
    || value.startsWith('~/')
    || value.startsWith('./')
    || value.startsWith('../')
    || /^[a-zA-Z]:[\\/]/.test(value)
  )
}

function updateSelectedPath(value: string | null) {
  const next = String(value || '').trim()
  selectedPath.value = next
  emit('update:modelValue', next || null)
}

function handleInputChange(value: string) {
  inputText.value = value
  const trimmed = value.trim()
  if (!trimmed) {
    updateSelectedPath(null)
    return
  }
  if (looksLikePath(trimmed)) {
    updateSelectedPath(trimmed)
  }
}

function handleSelect(path: string) {
  inputText.value = path
  updateSelectedPath(path)
  if (props.rememberSelection !== false) {
    void recordWorkspaceUsage(path)
  }
}

function clearSelected() {
  inputText.value = ''
  updateSelectedPath(null)
}
</script>

<template>
  <div class="folder-picker">
    <DirectoryAutocompleteInput
      :model-value="inputText"
      @update:model-value="handleInputChange"
      @select="handleSelect"
    />

    <!-- Selected path display -->
    <div v-if="selectedPath" class="folder-selected">
      <span class="folder-selected-label">{{ t('chat.folderPickerSelected') }}</span>
      <span class="folder-selected-path" :title="selectedPath">{{ selectedPath }}</span>
      <button
        class="folder-selected-clear"
        type="button"
        :title="t('common.delete')"
        aria-label="clear"
        @click.stop="clearSelected"
      >×</button>
      <button
        v-if="props.showFavorite"
        class="folder-selected-favorite"
        :class="{ 'is-pinned': props.favorite }"
        type="button"
        :disabled="props.favoriteDisabled"
        :title="props.favoriteTitle"
        :aria-label="props.favoriteTitle"
        :aria-pressed="Boolean(props.favorite)"
        @click.stop="emit('toggle-favorite')"
      >
        <StarIcon :filled="props.favorite" />
      </button>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.folder-picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.folder-selected {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: var(--radius-sm, 8px);
  border: var(--border-width, 1px) solid $border-light;
  background: rgba(var(--accent-primary-rgb), 0.06);
  color: $text-primary;
}

.folder-selected-label {
  flex-shrink: 0;
  font-size: 11px;
  color: $text-muted;
}

.folder-selected-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}

.folder-selected-clear {
  flex-shrink: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 0 3px;
  color: $text-muted;

  &:hover {
    color: $text-primary;
  }
}

.folder-selected-favorite {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 4px;
  color: var(--text-muted);
  background: transparent;
  cursor: pointer;
  transition: background 0.15s, transform 0.15s, color 0.15s;

  &:hover:not(:disabled) {
    color: var(--accent-primary);
    background: rgba(var(--accent-primary-rgb), 0.08);
    transform: scale(1.08);
  }

  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  &.is-pinned {
    color: var(--accent-primary);
  }
}
</style>
