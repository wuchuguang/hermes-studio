<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { NButton, NSelect, NSwitch, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '@/stores/hermes/settings'
import { useProfilesStore } from '@/stores/hermes/profiles'
import { fetchProfileRuntimeStatus, restartProfileGateway } from '@/api/hermes/profiles'
import SettingRow from './SettingRow.vue'

const settingsStore = useSettingsStore()
const profilesStore = useProfilesStore()
const message = useMessage()
const { t } = useI18n()

const restarting = ref(false)
const activeProfileName = computed(() => profilesStore.activeProfileName || profilesStore.activeProfile?.name || 'default')

async function handleRestartGateway() {
  restarting.value = true
  try {
    const gw = await restartProfileGateway(activeProfileName.value)
    if (gw && gw.started_at != null) lastRestartAt.value = gw.started_at
    nowTick.value = Date.now()
    if (gw?.restart_pending) {
      message.info(t('profiles.runtime.gatewayRestartDeferred', {
        name: activeProfileName.value,
        count: Math.max(1, Number(gw.active_work) || 1),
      }))
    } else if (gw?.hard_cut_reason === 'windows') {
      message.warning(t('profiles.runtime.gatewayRestartHardWindows', { name: activeProfileName.value }))
    } else if (gw?.hard_cut) {
      message.warning(t('profiles.runtime.gatewayRestartHardCut', { name: activeProfileName.value }))
    } else {
      message.success(t('profiles.runtime.gatewayRestarted', { name: activeProfileName.value }))
    }
  } catch (err: any) {
    message.error(err?.message || t('profiles.runtime.gatewayRestartFailed'))
  } finally {
    restarting.value = false
  }
}

const lastRestartAt = ref<number | undefined>()
const nowTick = ref(Date.now())
let restartTick: ReturnType<typeof setInterval> | undefined
function pad2(n: number) { return String(n).padStart(2, '0') }
const lastRestartText = computed(() => {
  if (lastRestartAt.value == null) return '—'
  const d = new Date(lastRestartAt.value)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
})
const lastRestartAgo = computed(() => {
  if (lastRestartAt.value == null) return ''
  const s = Math.floor(Math.max(0, nowTick.value - lastRestartAt.value) / 1000)
  if (s < 60) return t('settings.gatewayAutoStart.agoJustNow')
  const m = Math.floor(s / 60); if (m < 60) return t('settings.gatewayAutoStart.agoMinutes', { n: m })
  const h = Math.floor(m / 60); if (h < 24) return t('settings.gatewayAutoStart.agoHours', { n: h })
  return t('settings.gatewayAutoStart.agoDays', { n: Math.floor(h / 24) })
})
async function loadGatewayRuntime() {
  try {
    const st = await fetchProfileRuntimeStatus(activeProfileName.value)
    lastRestartAt.value = st.gateway.started_at
  } catch { /* best-effort */ }
}
onMounted(() => { void loadGatewayRuntime(); restartTick = setInterval(() => { nowTick.value = Date.now() }, 60000) })
onUnmounted(() => { if (restartTick) clearInterval(restartTick) })
withDefaults(defineProps<{ standalone?: boolean }>(), {
  standalone: false,
})

const enabled = computed(() => settingsStore.gatewayAutoStart.enabled === true)
const mode = computed(() => Array.isArray(settingsStore.gatewayAutoStart.include) ? 'include' : 'all')
const managementEnabled = computed(() => settingsStore.gatewayAutoStart.management === 'unified')
const includeProfiles = computed(() => settingsStore.gatewayAutoStart.include || [])
const excludeProfiles = computed(() => settingsStore.gatewayAutoStart.exclude || [])
const isDefaultProfile = computed(() => (profilesStore.activeProfileName || profilesStore.activeProfile?.name || 'default') === 'default')
const profileOptions = computed(() =>
  profilesStore.profiles.map(profile => ({
    label: profile.name,
    value: profile.name,
  })),
)
const modeOptions = computed(() => [
  { label: t('settings.gatewayAutoStart.modeAll'), value: 'all' },
  { label: t('settings.gatewayAutoStart.modeInclude'), value: 'include' },
])

function normalizeProfileList(raw: string[]): string[] {
  const seen = new Set<string>()
  const names: string[] = []
  for (const part of raw) {
    const name = String(part || '').trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    names.push(name)
  }
  return names
}

async function save(values: Record<string, any>) {
  try {
    settingsStore.updateLocal('gatewayAutoStart', values)
    await settingsStore.saveSection('gatewayAutoStart', values, { restart: false })
    await settingsStore.fetchSettings()
    message.success(t('settings.saved'))
  } catch {
    message.error(t('settings.saveFailed'))
  }
}

function saveMode(value: string) {
  void save(value === 'include'
    ? { include: settingsStore.gatewayAutoStart.include || [], exclude: null }
    : { include: null })
}

function saveManagement(value: boolean) {
  void save({ management: value ? 'unified' : 'per_profile' })
}

function saveInclude(value: string[]) {
  void save({ include: normalizeProfileList(value), exclude: null })
}

function saveExclude(value: string[]) {
  const exclude = normalizeProfileList(value)
  void save({ exclude: exclude.length > 0 ? exclude : null })
}
</script>

<template>
  <section class="settings-section gateway-auto-start-settings" :class="{ standalone }">
    <h3 class="section-title">{{ t('settings.gatewayAutoStart.title') }}</h3>
    <p class="section-hint">{{ t('settings.gatewayAutoStart.description') }}</p>

    <SettingRow :label="t('profiles.runtime.restartGateway')" :hint="t('profiles.runtime.gateway')">
      <NButton type="primary" size="small" :loading="restarting" :disabled="restarting" @click="handleRestartGateway">
        {{ t('profiles.runtime.restartGateway') }}
      </NButton>
    </SettingRow>

    <SettingRow :label="t('settings.gatewayAutoStart.lastRestarted')" :hint="t('settings.gatewayAutoStart.lastRestartedHint')">
      <span class="gateway-last-restart">{{ lastRestartText }}<template v-if="lastRestartAgo"> · {{ lastRestartAgo }}</template></span>
    </SettingRow>

    <SettingRow :label="t('settings.gatewayAutoStart.enabled')" :hint="t('settings.gatewayAutoStart.enabledHint')">
      <NSwitch :value="enabled" @update:value="value => save({ enabled: value })" />
    </SettingRow>

    <SettingRow
      v-if="isDefaultProfile"
      :label="t('settings.gatewayAutoStart.management')"
      :hint="t('settings.gatewayAutoStart.managementHint')"
    >
      <NSwitch :value="managementEnabled" @update:value="saveManagement" />
    </SettingRow>

    <SettingRow :label="t('settings.gatewayAutoStart.mode')" :hint="t('settings.gatewayAutoStart.modeHint')">
      <NSelect
        :value="mode"
        :options="modeOptions"
        size="small"
        class="input-md"
        @update:value="saveMode"
      />
    </SettingRow>

    <SettingRow
      v-if="mode === 'include'"
      :label="t('settings.gatewayAutoStart.include')"
      :hint="t('settings.gatewayAutoStart.includeHint')"
    >
      <NSelect
        multiple
        filterable
        :value="includeProfiles"
        :options="profileOptions"
        size="small"
        class="input-md"
        :placeholder="t('settings.gatewayAutoStart.profileListPlaceholder')"
        @update:value="saveInclude"
      />
    </SettingRow>

    <SettingRow
      v-if="mode === 'all'"
      :label="t('settings.gatewayAutoStart.exclude')"
      :hint="t('settings.gatewayAutoStart.excludeHint')"
    >
      <NSelect
        multiple
        filterable
        :value="excludeProfiles"
        :options="profileOptions"
        size="small"
        class="input-md"
        :placeholder="t('settings.gatewayAutoStart.profileListPlaceholder')"
        @update:value="saveExclude"
      />
    </SettingRow>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.settings-section {
  margin-top: 16px;
}

.gateway-auto-start-settings {
  padding-top: calc(16px * var(--spacing-scale, 1));
  border-top: var(--border-width, 1px) solid var(--border-color);

  &.standalone {
    margin-top: 0;
    padding-top: 0;
    border-top: 0;
  }
}

.section-title {
  margin: 0 0 6px;
  font-size: calc(var(--font-size-base, 14px) * 15 / 14);
  font-weight: 600;
  color: var(--text-color);
}

.section-hint {
  margin: 0 0 12px;
  color: var(--text-color-secondary);
  font-size: calc(var(--font-size-base, 14px) * 13 / 14);
}

.input-md {
  max-width: 320px;
}
</style>
