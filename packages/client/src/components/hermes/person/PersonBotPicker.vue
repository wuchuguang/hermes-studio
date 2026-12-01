<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { PERSON_BOTS } from '../../../../../shared/person-bots'
import { deploymentUrl } from '@/utils/deployment-url'
import { personBotLabel } from '@/utils/person-bot-label'

const props = defineProps<{ value: string; disabled?: boolean }>()
const emit = defineEmits<{ 'update:value': [value: string] }>()

const viewport = ref<HTMLElement>()
const activeIndex = computed(() => Math.max(0, PERSON_BOTS.findIndex(bot => bot.type === props.value)))
let settleTimer: ReturnType<typeof setTimeout> | undefined

function center(index: number, smooth = false) {
  const strip = viewport.value
  const slot = strip?.children[index] as HTMLElement | undefined
  if (!strip || !slot) return
  strip.scrollTo({
    left: slot.offsetLeft - (strip.clientWidth - slot.clientWidth) / 2,
    behavior: smooth && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant',
  })
}

function select(index: number) {
  if (props.disabled) return
  const bot = PERSON_BOTS[index]
  if (!bot) return
  if (bot.type !== props.value) emit('update:value', bot.type)
  center(index, true)
}

/** After a swipe the nearest slot becomes the selection, so the ring always marks what is parked in the middle. */
function snapToNearest() {
  const strip = viewport.value
  if (!strip || props.disabled) return
  const middle = strip.scrollLeft + strip.clientWidth / 2
  let nearest = activeIndex.value
  let gap = Infinity
  for (const [index, slot] of Array.from(strip.children).entries()) {
    const el = slot as HTMLElement
    const distance = Math.abs(el.offsetLeft + el.clientWidth / 2 - middle)
    if (distance < gap) { gap = distance; nearest = index }
  }
  select(nearest)
}

function onScroll() {
  clearTimeout(settleTimer)
  settleTimer = setTimeout(snapToNearest, 120)
}

function onKeydown(event: KeyboardEvent) {
  if (props.disabled || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const last = PERSON_BOTS.length - 1
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? last
    : Math.min(last, Math.max(0, activeIndex.value + (event.key === 'ArrowRight' ? 1 : -1)))
  select(next)
}

onMounted(() => void nextTick(() => center(activeIndex.value)))
watch(() => props.value, () => void nextTick(() => center(activeIndex.value, true)))
</script>

<template>
  <div class="person-bot-picker" :class="{ 'is-disabled': disabled }">
    <div ref="viewport" class="person-bot-viewport" role="radiogroup" tabindex="0"
      @scroll.passive="onScroll" @keydown="onKeydown">
      <button v-for="(bot, index) in PERSON_BOTS" :key="bot.type" type="button" class="person-bot-option"
        :data-bot="bot.type" :class="{ selected: index === activeIndex }" role="radio"
        :aria-checked="index === activeIndex" :aria-label="personBotLabel(bot)" :disabled="disabled"
        @click="select(index)">
        <img :src="deploymentUrl(bot.idleFrame)" alt="" width="56" height="56" draggable="false" />
        <span class="person-bot-name">{{ personBotLabel(bot) }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;
.person-bot-picker { min-width: 0; }
.person-bot-viewport {
  display: flex;
  gap: 10px;
  overflow-x: auto;
  padding: 6px 2px 2px;
  scroll-snap-type: x mandatory;
  scrollbar-width: none;
  overscroll-behavior-x: contain;
  touch-action: pan-x pan-y;
  -webkit-tap-highlight-color: transparent;
  &::-webkit-scrollbar { display: none; }
  &:focus-visible { outline: 2px solid $accent-primary; outline-offset: 4px; border-radius: 14px; }
  .is-disabled & { overflow-x: hidden; touch-action: pan-y; }
}
.person-bot-option {
  flex: 0 0 auto;
  width: 64px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
  scroll-snap-align: center;
  -webkit-tap-highlight-color: transparent;
  img {
    width: 56px;
    height: 56px;
    border-radius: 18px;
    object-fit: cover;
    background: rgba(127, 127, 127, .10);
    transform: scale(.92);
    transition: transform .28s cubic-bezier(.22, .61, .36, 1), box-shadow .28s cubic-bezier(.22, .61, .36, 1);
  }
  &.selected img {
    transform: scale(1);
    box-shadow: 0 0 0 2px $accent-primary, 0 6px 16px rgba(var(--accent-primary-rgb), .22);
  }
  &:focus-visible { outline: 2px solid $accent-primary; outline-offset: 2px; border-radius: 20px; }
  &:disabled { cursor: default; img { opacity: .6; } }
}
.person-bot-name {
  max-width: 64px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 11px;
  color: $text-secondary;
  .selected & { color: $accent-primary; font-weight: 600; }
}
@media (prefers-reduced-motion: reduce) {
  .person-bot-option img { transition: none; }
}
</style>
