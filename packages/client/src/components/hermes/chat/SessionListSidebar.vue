<script setup lang="ts">
import PageSidebar from '@/components/layout/PageSidebar.vue'
import PageSidebarFooter from '@/components/layout/PageSidebarFooter.vue'
import SidebarResizeHandle from '@/components/layout/SidebarResizeHandle.vue'

defineOptions({ inheritAttrs: false })
defineProps<{ expanded: boolean; navigation?: boolean; floating?: boolean }>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <PageSidebar>
    <div
      v-if="floating && expanded"
      class="session-list-scrim"
      aria-hidden="true"
      @click="emit('close')"
    />
    <aside
      v-bind="$attrs"
      class="session-list"
      :class="{
        collapsed: !expanded,
        'session-list--navigation': navigation,
        'session-list--floating': floating,
      }"
    >
      <SidebarResizeHandle v-if="!floating" session-list />
      <div v-if="expanded" class="page-sidebar-top"><slot name="header" /></div>
      <div v-if="expanded && !navigation" class="session-items"><slot /></div>
      <PageSidebarFooter v-if="expanded" />
    </aside>
  </PageSidebar>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.session-list-scrim {
  position: absolute;
  inset: 0;
  z-index: 108;
  background: rgba(var(--text-primary-rgb), 0.18);

  @media (max-width: $breakpoint-mobile) {
    display: none;
  }
}

.session-list {
  position: relative;
  width: $sidebar-width;
  min-height: 0;
  align-self: stretch;
  margin: 0;
  background: var(--theme-sidebar-bg, $bg-sidebar-surface);
  border-inline-end: var(--border-width, 1px) solid $border-color;
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  transition: width $transition-normal, opacity $transition-normal, transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
  overflow: hidden;

  &--floating {
    position: absolute;
    inset-block: calc(10px * var(--spacing-scale, 1));
    inset-inline-start: calc(10px * var(--spacing-scale, 1));
    width: min($sidebar-width, calc(100% - 20px));
    z-index: 110;
    border: var(--border-width, 1px) solid $border-color;
    border-radius: var(--radius-md, 14px);
    background: var(--theme-sidebar-bg, rgba(var(--bg-sidebar-surface-rgb), 0.9));
    -webkit-backdrop-filter: var(--theme-sidebar-filter, blur(18px) saturate(1.12));
    backdrop-filter: var(--theme-sidebar-filter, blur(18px) saturate(1.12));
    box-shadow: 0 18px 42px rgba(var(--text-primary-rgb), 0.16);

    &.collapsed {
      width: min($sidebar-width, calc(100% - 20px));
      transform: translateX(-110%);
      visibility: hidden;
      pointer-events: none;
      box-shadow: none;
    }
  }

  &--navigation .page-sidebar-top { flex: 1; overflow-y: auto; }

  &.collapsed {
    width: 0;
    margin-inline: 0;
    border: none;
    box-shadow: none;
    opacity: 0;
    pointer-events: none;
  }

  @media (max-width: $breakpoint-mobile) {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    height: auto;
    margin: 0;
    z-index: 120;
    // PageSidebar can also render outside the shared mobile drawer.
    width: min(58vw, 184px);

    &.collapsed { transform: translateX(-100%); opacity: 0; }
  }
}

.page-sidebar-top {
  flex-shrink: 0;
  padding: calc(12px * var(--spacing-scale, 1));
}

.session-items {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 calc(6px * var(--spacing-scale, 1)) calc(12px * var(--spacing-scale, 1));
}

.page-sidebar-top :deep(.session-close-btn),
.page-sidebar-top :deep(.session-pin-btn) {
  display: inline-flex;
  border: none;
  background: none;
  cursor: pointer;
  color: $text-secondary;
  padding: calc(4px * var(--spacing-scale, 1));
  border-radius: $radius-sm;
  height: 26px;
  min-height: 26px;
  min-width: 26px;
  align-items: center;
  justify-content: center;

  &:hover {
    background: rgba(var(--accent-primary-rgb), 0.08);
    color: $text-primary;
  }

  &.active {
    background: rgba(var(--accent-primary-rgb), 0.14);
    color: $accent-primary;
  }
}
</style>
