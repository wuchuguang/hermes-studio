<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import FolderIcon from '@/components/common/FolderIcon.vue'
import {
  autocompleteWorkspaceDirs,
  sameWorkspaceDirectoryPath,
  type DirAutocompleteItem,
} from '@/api/studio/workspace-directories'
import { useDefaultWorkspace } from '@/composables/useDefaultWorkspace'

/**
 * Reusable directory path input with prefix-based auto-completion.
 *
 * Renders inline below the input (normal document flow) so it remains stable
 * under mobile/iOS PWA keyboard viewport resizes. Supports path-prefix
 * completion (`/foo/ba`, `~/git/`), keyword search, keyboard navigation
 * (ArrowUp/ArrowDown/Tab/Enter/Escape), and one-tap subfolder drill-down.
 */
const props = withDefaults(defineProps<{
  modelValue?: string
  placeholder?: string
  excludePaths?: string[]
  clearOnSelect?: boolean
  disabled?: boolean
  limit?: number
  showHint?: boolean
}>(), {
  modelValue: '',
  placeholder: '',
  excludePaths: () => [],
  clearOnSelect: false,
  disabled: false,
  limit: 30,
  showHint: true,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
  select: [path: string]
  complete: [path: string]
}>()

const { t } = useI18n()
const workspaceStore = useDefaultWorkspace()

const inputRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLElement | null>(null)
const inputValue = ref(props.modelValue || '')
const items = ref<DirAutocompleteItem[]>([])
const loading = ref(false)
const loaded = ref(false)
const open = ref(false)
const activeIndex = ref(0)

let requestSeq = 0
let debounceTimer: ReturnType<typeof setTimeout> | null = null

watch(
  () => props.modelValue,
  (val) => {
    const next = val || ''
    if (next !== inputValue.value) {
      inputValue.value = next
    }
  },
)

const effectivePlaceholder = computed(
  () => props.placeholder || t('chat.dirAutocompletePlaceholder'),
)

const matchNeedle = computed(() => {
  const raw = inputValue.value.trim()
  if (!raw || raw === '~' || raw.endsWith('/') || raw.endsWith('\\')) return ''
  const lastSep = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'))
  return lastSep >= 0 ? raw.slice(lastSep + 1) : raw
})

function splitHighlight(text: string): { before: string; match: string; after: string } {
  const needle = matchNeedle.value
  if (!needle) return { before: text, match: '', after: '' }
  const idx = text.toLowerCase().indexOf(needle.toLowerCase())
  if (idx < 0) return { before: text, match: '', after: '' }
  return {
    before: text.slice(0, idx),
    match: text.slice(idx, idx + needle.length),
    after: text.slice(idx + needle.length),
  }
}

function appendTrailingSep(dirPath: string): string {
  if (!dirPath) return ''
  if (dirPath.endsWith('/') || dirPath.endsWith('\\')) return dirPath
  const sep = dirPath.includes('\\') && !dirPath.includes('/') ? '\\' : '/'
  return `${dirPath}${sep}`
}

function rankWithFrecency(rawItems: DirAutocompleteItem[]): DirAutocompleteItem[] {
  const recents = workspaceStore.recentWorkspaces.value
  if (!recents.length) return rawItems
  const recentOrder = new Map(recents.map((entry, idx) => [entry.path, idx]))
  const typeWeight: Record<DirAutocompleteItem['matchType'], number> = {
    exact: 0,
    prefix: 1,
    search: 2,
  }
  return [...rawItems].sort((a, b) => {
    const tw = typeWeight[a.matchType] - typeWeight[b.matchType]
    if (tw !== 0) return tw
    const ra = recentOrder.get(a.path)
    const rb = recentOrder.get(b.path)
    if (ra !== undefined || rb !== undefined) {
      return (ra ?? Number.MAX_SAFE_INTEGER) - (rb ?? Number.MAX_SAFE_INTEGER)
    }
    return 0
  })
}

async function fetchSuggestions(query: string) {
  const seq = ++requestSeq
  loading.value = true
  try {
    const res = await autocompleteWorkspaceDirs(query, props.limit)
    if (seq !== requestSeq) return
    const excluded = props.excludePaths || []
    const filtered = excluded.length
      ? res.items.filter(item => !excluded.some(p => sameWorkspaceDirectoryPath(p, item.path)))
      : res.items
    items.value = rankWithFrecency(filtered)
    loaded.value = true
    activeIndex.value = items.value.length > 0 ? 0 : -1
  } finally {
    if (seq === requestSeq) loading.value = false
  }
}

function scheduleFetch(query: string, immediate = false) {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (immediate) {
    void fetchSuggestions(query)
    return
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    void fetchSuggestions(query)
  }, 120)
}

function onInput() {
  emit('update:modelValue', inputValue.value)
  open.value = true
  scheduleFetch(inputValue.value, false)
}

function onFocus() {
  if (props.disabled) return
  void workspaceStore.init()
  open.value = true
  scheduleFetch(inputValue.value, true)
}

function onBlur() {
  open.value = false
}

function scrollActiveIntoView() {
  void nextTick(() => {
    const container = listRef.value
    if (!container || activeIndex.value < 0) return
    const el = container.querySelector<HTMLElement>(`[data-ac-index="${activeIndex.value}"]`)
    el?.scrollIntoView?.({ block: 'nearest' })
  })
}

function selectItem(item: DirAutocompleteItem) {
  const nextPath = item.path
  if (props.clearOnSelect) {
    inputValue.value = ''
    emit('update:modelValue', '')
  } else {
    inputValue.value = nextPath
    emit('update:modelValue', nextPath)
  }
  emit('select', nextPath)
  open.value = false
}

function completeItem(item: DirAutocompleteItem) {
  const completed = appendTrailingSep(item.path)
  inputValue.value = completed
  emit('update:modelValue', completed)
  emit('complete', item.path)
  open.value = true
  scheduleFetch(completed, true)
  void nextTick(() => {
    inputRef.value?.focus()
    const len = completed.length
    inputRef.value?.setSelectionRange(len, len)
  })
}

function clearInput() {
  inputValue.value = ''
  emit('update:modelValue', '')
  open.value = true
  scheduleFetch('', true)
  inputRef.value?.focus()
}

function onKeydown(event: KeyboardEvent) {
  if (props.disabled) return

  if (event.key === 'ArrowDown') {
    if (!open.value) {
      open.value = true
      scheduleFetch(inputValue.value, true)
      return
    }
    if (!items.value.length) return
    event.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % items.value.length
    scrollActiveIntoView()
    return
  }

  if (event.key === 'ArrowUp') {
    if (!open.value || !items.value.length) return
    event.preventDefault()
    activeIndex.value = activeIndex.value <= 0
      ? items.value.length - 1
      : activeIndex.value - 1
    scrollActiveIntoView()
    return
  }

  if (event.key === 'Tab') {
    if (open.value && items.value.length > 0) {
      event.preventDefault()
      const idx = activeIndex.value >= 0 ? activeIndex.value : 0
      const target = items.value[idx]
      if (target) completeItem(target)
    }
    return
  }

  if (event.key === 'Enter') {
    event.preventDefault()
    if (open.value && activeIndex.value >= 0 && items.value[activeIndex.value]) {
      selectItem(items.value[activeIndex.value])
      return
    }
    const trimmed = inputValue.value.trim()
    if (trimmed) {
      emit('select', trimmed)
      if (props.clearOnSelect) {
        inputValue.value = ''
        emit('update:modelValue', '')
      }
      open.value = false
    }
    return
  }

  if (event.key === 'Escape') {
    if (open.value) {
      event.preventDefault()
      open.value = false
    }
  }
}

onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer)
})

defineExpose({
  focus: () => inputRef.value?.focus(),
})
</script>

<template>
  <div class="dir-autocomplete">
    <div class="dir-ac-input-wrap">
      <input
        ref="inputRef"
        v-model="inputValue"
        class="dir-ac-input"
        data-theme-surface="input"
        type="text"
        :placeholder="effectivePlaceholder"
        :disabled="disabled"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        spellcheck="false"
        enterkeyhint="done"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="open && (items.length > 0 || loading)"
        @input="onInput"
        @focus="onFocus"
        @blur="onBlur"
        @keydown="onKeydown"
      >
      <button
        v-if="inputValue && !disabled"
        type="button"
        class="dir-ac-clear"
        :title="t('common.delete')"
        aria-label="clear"
        @mousedown.prevent
        @click="clearInput"
      >
        ×
      </button>
    </div>

    <div v-if="open && loading && !items.length" class="dir-ac-status">
      {{ t('chat.dirSearchSearching') }}
    </div>
    <div v-else-if="open && loaded && !items.length && inputValue.trim()" class="dir-ac-status">
      {{ t('chat.dirSearchNoResults') }}
    </div>

    <div
      v-if="open && items.length"
      ref="listRef"
      class="dir-ac-list"
      data-theme-surface="card"
      role="listbox"
    >
      <div
        v-for="(item, idx) in items"
        :key="item.path"
        :data-ac-index="idx"
        class="dir-ac-row"
        :class="{ 'is-active': idx === activeIndex }"
        role="option"
        :aria-selected="idx === activeIndex"
        @mouseenter="activeIndex = idx"
        @mousedown.prevent
        @click="selectItem(item)"
      >
        <div class="dir-ac-main">
          <div class="dir-ac-name-line">
            <FolderIcon class="dir-ac-icon" width="14" height="14" />
            <span class="dir-ac-name">
              <template v-if="splitHighlight(item.name).match">
                {{ splitHighlight(item.name).before }}<mark class="dir-ac-match">{{ splitHighlight(item.name).match }}</mark>{{ splitHighlight(item.name).after }}
              </template>
              <template v-else>{{ item.name }}</template>
            </span>
          </div>
          <span class="dir-ac-path" :title="item.path">{{ item.path }}</span>
        </div>
        <button
          type="button"
          class="dir-ac-drill"
          :title="t('chat.dirAutocompleteComplete')"
          :aria-label="t('chat.dirAutocompleteComplete')"
          @mousedown.prevent
          @click.stop="completeItem(item)"
        >
          Tab ↵
        </button>
      </div>
      <div v-if="showHint" class="dir-ac-hint">
        {{ t('chat.dirAutocompleteHint') }}
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.dir-autocomplete {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  min-width: 0;
}

.dir-ac-input-wrap {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
}

.dir-ac-input {
  width: 100%;
  box-sizing: border-box;
  padding: 7px 28px 7px 10px;
  border: var(--border-width, 1px) solid var(--input-border-color, $border-light);
  border-radius: var(--radius-sm, 8px);
  color: $text-primary;
  font-size: 13px;
  font-family: inherit;
  outline: none;
  transition: border-color 0.15s ease;

  &::placeholder {
    color: var(--input-placeholder-color, $text-muted);
  }

  &:hover:not(:disabled) {
    border-color: var(--input-border-hover-color, $border-color);
  }

  &:focus {
    border-color: var(--input-border-focus-color, var(--accent-primary));
  }

  &:disabled {
    cursor: not-allowed;
    color: $text-muted;
  }
}

.dir-ac-clear {
  position: absolute;
  right: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: $text-muted;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;

  &:hover {
    color: $text-primary;
    background: rgba(var(--accent-primary-rgb), 0.1);
  }
}

.dir-ac-status {
  font-size: 12px;
  color: $text-muted;
  padding: 2px 4px;
}

.dir-ac-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 210px;
  overflow-y: auto;
  padding: 4px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-sm, 8px);
  background: $bg-card;
  color: $text-primary;
}

.dir-ac-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.12s ease;

  &:hover,
  &.is-active {
    background: rgba(var(--accent-primary-rgb), 0.12);
  }
}

.dir-ac-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.dir-ac-name-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.dir-ac-icon {
  flex-shrink: 0;
  color: var(--accent-primary);
}

.dir-ac-name {
  font-size: 13px;
  font-weight: 600;
  color: $text-primary;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dir-ac-match {
  background: rgba(var(--accent-primary-rgb), 0.18);
  color: var(--accent-primary);
  border-radius: 3px;
  padding: 0 1px;
}

.dir-ac-path {
  font-size: 11px;
  color: $text-muted;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dir-ac-drill {
  flex-shrink: 0;
  padding: 2px 6px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: 4px;
  background: transparent;
  color: $text-secondary;
  font-size: 11px;
  line-height: 1.3;
  cursor: pointer;
  transition: color 0.12s ease, border-color 0.12s ease, background 0.12s ease;

  &:hover {
    color: var(--accent-primary);
    border-color: var(--accent-primary);
    background: rgba(var(--accent-primary-rgb), 0.08);
  }
}

.dir-ac-hint {
  font-size: 11px;
  color: $text-muted;
  padding: 4px 6px 2px;
  border-top: var(--border-width, 1px) solid $border-light;
  margin-top: 2px;
}
</style>
