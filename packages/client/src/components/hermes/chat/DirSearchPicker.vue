<script setup lang="ts">
import { ref } from 'vue'
import DirectoryAutocompleteInput from '@/components/common/DirectoryAutocompleteInput.vue'
import { useDefaultWorkspace } from '@/composables/useDefaultWorkspace'

/**
 * Multi-directory picker for extra workspace dirs, powered by
 * DirectoryAutocompleteInput for prefix-based path auto-completion.
 */
const props = defineProps<{
  modelValue: string[]
  /** Hide the selected-chips row (host renders its own chips list). */
  hideChips?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>()

const { recordWorkspaceUsage } = useDefaultWorkspace()
const input = ref('')

function removeDir(dir: string) {
  emit('update:modelValue', props.modelValue.filter((d) => d !== dir))
}

function pick(path: string) {
  if (!props.modelValue.includes(path)) {
    emit('update:modelValue', [...props.modelValue, path])
    void recordWorkspaceUsage(path)
  }
  input.value = ''
}
</script>

<template>
  <div class="dir-search-picker">
    <DirectoryAutocompleteInput
      v-model="input"
      clear-on-select
      :exclude-paths="modelValue"
      @select="pick"
    />
    <div v-if="!hideChips && modelValue.length" class="dir-search-chips">
      <span v-for="dir in modelValue" :key="dir" class="dir-chip" :title="dir">
        {{ dir.split('/').pop() || dir }}
        <button class="dir-chip-x" type="button" @click="removeDir(dir)">×</button>
      </span>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.dir-search-picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dir-search-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.dir-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 6px;
  border-radius: 6px;
  border: var(--border-width, 1px) solid $border-light;
  font-size: 12px;
  color: $text-primary;
  background: rgba(var(--accent-primary-rgb), 0.08);
}

.dir-chip-x {
  border: none;
  background: transparent;
  cursor: pointer;
  font-size: 13px;
  line-height: 1;
  padding: 0 2px;
  color: $text-muted;

  &:hover {
    color: $text-primary;
  }
}
</style>
