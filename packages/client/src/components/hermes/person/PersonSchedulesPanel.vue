<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NAlert, NButton, NDatePicker, NInput, NInputNumber, NModal, NSelect, NTag, NTimePicker, NTooltip } from 'naive-ui'
import type { PersonSchedule, PersonScheduleOccurrence, PersonTask } from '@/api/person'
import PersonPanelIcon from './PersonPanelIcon.vue'
import { clientUuid } from '@/utils/secure-uuid'
import { chatSessionAgentAvatar, personAvatarStyle } from '@/utils/chat-agent-avatar'

const props = defineProps<{
  sessionId: string
  schedules: PersonSchedule[]
  tasks: PersonTask[]
  timezone: string
  saving: boolean
  saveError?: string
  save: (input: Record<string, unknown>) => Promise<boolean>
}>()

const emit = defineEmits<{
  action: [schedule: PersonSchedule, action: string]
  'open-flow': [flowId: string]
  'open-task': [taskId: string]
  'open-conversation': [sessionId: string]
}>()

const { t, locale } = useI18n()

// ── Filters & Search ──────────────────────────────────────────────────────────
type StatusFilter = 'all' | 'active' | 'paused' | 'ended'
const statusFilter = ref<StatusFilter>('all')
const searchQuery = ref('')

const counts = computed(() => {
  let active = 0
  let paused = 0
  let ended = 0
  for (const s of props.schedules) {
    if (s.state === 'active') active++
    else if (s.state === 'paused') paused++
    else ended++
  }
  return { all: props.schedules.length, active, paused, ended }
})

const filteredSchedules = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return props.schedules.filter((s) => {
    if (statusFilter.value === 'active' && s.state !== 'active') return false
    if (statusFilter.value === 'paused' && s.state !== 'paused') return false
    if (statusFilter.value === 'ended' && s.state !== 'exhausted' && s.state !== 'cancelled') return false
    if (!q) return true
    const haystack = [
      scheduleTitle(s),
      scheduleGoal(s),
      ownerName(s),
      s.expression,
    ].join(' ').toLowerCase()
    return haystack.includes(q)
  })
})

// ── Modals State ──────────────────────────────────────────────────────────────
const editorOpen = ref(false)
const editing = ref<PersonSchedule | null>(null)
const deleteTarget = ref<PersonSchedule | null>(null)
const detailId = ref<string | null>(null)
const detail = computed(() => props.schedules.find(schedule => schedule.id === detailId.value))
const localSaveError = ref('')

watch(() => props.schedules, (schedules) => {
  if (deleteTarget.value && !schedules.some(schedule => schedule.id === deleteTarget.value?.id)) deleteTarget.value = null
  if (editing.value && !schedules.some(schedule => schedule.id === editing.value?.id)) {
    editing.value = null
    editorOpen.value = false
  }
})

// ── Visual Schedule Builder State ─────────────────────────────────────────────
type Cadence = 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'custom'

const mode = ref<'assistant' | 'worker'>('assistant')
const taskId = ref<string | null>(null)
const title = ref('')
const goal = ref('')
const kind = ref<'cron' | 'once'>('cron')
const cadence = ref<Cadence>('daily')
const time = ref('09:00')
const intervalHours = ref<number>(1)
const minuteOfHour = ref<number>(0)
const weekDays = ref<number[]>([1])
const dayOfMonth = ref<number>(1)
const date = ref<number | null>(null)
const customExpression = ref('')
const misfire = ref<'run_latest' | 'skip'>('run_latest')
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const zone = ref(props.timezone || localZone)

const COMMON_TIMEZONES = [
  'Asia/Shanghai',
  'Asia/Hong_Kong',
  'Asia/Taipei',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Asia/Singapore',
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Australia/Sydney',
]

const timezoneOptions = computed(() => {
  const set = new Set<string>([localZone, props.timezone, zone.value, ...COMMON_TIMEZONES].filter(Boolean))
  return [...set].map(tz => ({
    label: tz === localZone ? `${tz} (Local)` : tz,
    value: tz,
  }))
})

const weekdayItems = computed(() => {
  const isZh = locale.value.startsWith('zh')
  const labels = isZh
    ? ['日', '一', '二', '三', '四', '五', '六']
    : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  return [1, 2, 3, 4, 5, 6, 0].map(day => ({ value: day, label: labels[day] }))
})

const cronQuickPresets = computed(() => {
  const isZh = locale.value.startsWith('zh')
  return [
    { label: isZh ? '每30分钟' : 'Every 30m', expr: '*/30 * * * *' },
    { label: isZh ? '每天 09:00' : 'Daily 09:00', expr: '0 9 * * *' },
    { label: isZh ? '工作日 09:30' : 'Weekdays 09:30', expr: '30 9 * * 1-5' },
    { label: isZh ? '每周一 10:00' : 'Mon 10:00', expr: '0 10 * * 1' },
  ]
})

const tasks = computed(() => {
  const options = props.tasks
    .filter(task => task.status === 'open' || task.id === editing.value?.task_id)
    .map(task => ({ label: task.title, value: task.id }))
  const schedule = editing.value
  if (schedule?.task_id && !options.some(task => task.value === schedule.task_id)) {
    options.push({ label: schedule.task_title || schedule.title, value: schedule.task_id })
  }
  return options
})

const targetSessionId = computed(() => editing.value?.session_id || props.sessionId)
const ownerName = (schedule: PersonSchedule) => schedule.session_title || t('person.chat')
const avatar = (schedule: PersonSchedule) => chatSessionAgentAvatar({ id: schedule.session_id, bot_type: schedule.bot_type || undefined })
const scheduleTitle = (schedule: PersonSchedule) =>
  schedule.title || schedule.task_title || props.tasks.find(task => task.id === schedule.task_id)?.title || t('person.tasks')
const scheduleGoal = (schedule: PersonSchedule) =>
  schedule.goal || schedule.task_goal || props.tasks.find(task => task.id === schedule.task_id)?.summary || t('person.scheduleGoalUnavailable')

const cadenceOptions = computed(() => [
  { value: 'daily', label: t('person.daily') },
  { value: 'weekdays', label: t('person.weekdays') },
  { value: 'weekly', label: t('person.weekly') },
  { value: 'monthly', label: t('person.monthly') },
  { value: 'hourly', label: t('person.hourly') },
  { value: 'custom', label: t('person.custom') },
])

function toggleWeekDay(day: number) {
  if (weekDays.value.includes(day)) {
    if (weekDays.value.length > 1) {
      weekDays.value = weekDays.value.filter(d => d !== day)
    }
  } else {
    weekDays.value = [...weekDays.value, day].sort((a, b) => a - b)
  }
}

function isValidCron(expr: string): boolean {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) return false
  const limits: Array<[number, number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]]
  return fields.every((field, idx) => {
    const [min, max] = limits[idx]
    return field.split(',').every((part) => {
      const [range, stepRaw] = part.split('/')
      if (stepRaw !== undefined) {
        const step = Number(stepRaw)
        if (!Number.isInteger(step) || step < 1) return false
      }
      if (range === '*') return true
      const [fromRaw, toRaw] = range.split('-')
      const from = Number(fromRaw)
      const to = toRaw === undefined ? from : Number(toRaw)
      return Number.isInteger(from) && Number.isInteger(to) && from >= min && to <= max && from <= to
    })
  })
}

const expression = computed(() => {
  if (kind.value === 'once') {
    return date.value === null || !Number.isFinite(date.value) ? '' : new Date(date.value).toISOString()
  }
  if (cadence.value === 'custom') return customExpression.value.trim()
  if (cadence.value === 'hourly') {
    const h = Math.max(1, Math.min(23, Math.floor(intervalHours.value || 1)))
    const m = Math.max(0, Math.min(59, Math.floor(minuteOfHour.value || 0)))
    return `${m} ${h === 1 ? '*' : `*/${h}`} * * *`
  }
  const [hour = 9, minute = 0] = time.value.split(':').map(Number)
  if (cadence.value === 'daily') return `${minute} ${hour} * * *`
  if (cadence.value === 'weekdays') return `${minute} ${hour} * * 1-5`
  if (cadence.value === 'weekly') {
    const days = weekDays.value.length ? [...weekDays.value].sort((a, b) => a - b).join(',') : '1'
    return `${minute} ${hour} * * ${days}`
  }
  if (cadence.value === 'monthly') {
    const dom = Math.max(1, Math.min(31, Math.floor(dayOfMonth.value || 1)))
    return `${minute} ${hour} ${dom} * *`
  }
  return ''
})

const validationError = computed(() => {
  if (kind.value === 'once') {
    if (date.value === null || !Number.isFinite(date.value)) return ''
    if (date.value <= Date.now()) return t('person.schedulePastDate')
    return ''
  }
  if (cadence.value === 'custom' && customExpression.value.trim() && !isValidCron(customExpression.value)) {
    return t('person.scheduleInvalidCron')
  }
  return ''
})

const validTarget = computed(() =>
  mode.value === 'worker'
    ? !!taskId.value
    : !!targetSessionId.value && !!title.value.trim() && !!goal.value.trim(),
)

const canSubmit = computed(() =>
  !props.saving
  && validTarget.value
  && Boolean(expression.value)
  && Boolean(zone.value.trim())
  && !validationError.value
  && (kind.value === 'once' || isValidCron(expression.value)),
)

function parseCronIntoBuilder(expr: string) {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) {
    cadence.value = 'custom'
    customExpression.value = expr
    return
  }
  const [min, hour, dom, mon, dow] = fields
  if (/^\d+$/.test(min) && (/^\*$/.test(hour) || /^\*\/\d+$/.test(hour)) && dom === '*' && mon === '*' && dow === '*') {
    cadence.value = 'hourly'
    minuteOfHour.value = Number(min)
    intervalHours.value = hour === '*' ? 1 : Number(hour.slice(2))
    return
  }
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && mon === '*') {
    const hhmm = `${hour.padStart(2, '0')}:${min.padStart(2, '0')}`
    if (dom === '*' && dow === '*') {
      cadence.value = 'daily'
      time.value = hhmm
      return
    }
    if (dom === '*' && dow === '1-5') {
      cadence.value = 'weekdays'
      time.value = hhmm
      return
    }
    if (dom === '*' && /^[0-6](,[0-6])*$/.test(dow)) {
      cadence.value = 'weekly'
      time.value = hhmm
      weekDays.value = dow.split(',').map(Number)
      return
    }
    if (/^\d+$/.test(dom) && dow === '*') {
      cadence.value = 'monthly'
      time.value = hhmm
      dayOfMonth.value = Number(dom)
      return
    }
  }
  cadence.value = 'custom'
  customExpression.value = expr
}

function startEdit(schedule?: PersonSchedule) {
  localSaveError.value = ''
  editing.value = schedule || null
  mode.value = schedule?.mode || 'assistant'
  title.value = schedule?.title || ''
  goal.value = schedule?.goal || ''
  taskId.value = schedule?.task_id || null
  zone.value = schedule?.timezone || props.timezone || localZone
  misfire.value = schedule?.misfire === 'skip' ? 'skip' : 'run_latest'
  kind.value = schedule ? (/\s/.test(schedule.expression) ? 'cron' : 'once') : 'cron'
  if (schedule && kind.value === 'once') {
    const parsed = Date.parse(schedule.expression)
    date.value = Number.isFinite(parsed) ? parsed : null
  } else {
    date.value = Date.now() + 3600_000
  }
  customExpression.value = schedule?.expression || ''
  time.value = '09:00'
  intervalHours.value = 1
  minuteOfHour.value = 0
  weekDays.value = [1]
  dayOfMonth.value = 1
  if (!schedule) {
    cadence.value = 'daily'
  } else if (kind.value === 'cron') {
    parseCronIntoBuilder(schedule.expression)
  }
  editorOpen.value = true
}

async function submit() {
  if (!canSubmit.value) return
  localSaveError.value = ''
  const ok = await props.save({
    action: editing.value ? 'update' : 'create',
    mode: mode.value,
    ...(mode.value === 'worker'
      ? { task_id: taskId.value }
      : { session_id: targetSessionId.value, title: title.value.trim(), goal: goal.value.trim() }),
    schedule_id: editing.value?.id,
    expected_revision: editing.value?.revision,
    kind: kind.value,
    expression: expression.value,
    timezone: zone.value.trim(),
    misfire: misfire.value,
    idempotency_key: clientUuid(),
  })
  if (ok) {
    editorOpen.value = false
  } else {
    localSaveError.value = props.saveError || ''
  }
}

function confirmDelete() {
  if (props.saving || !deleteTarget.value) return false
  emit('action', deleteTarget.value, 'delete')
  deleteTarget.value = null
}

// ── Human-Readable Formatting ─────────────────────────────────────────────────
function formatCronLabel(expr: string): string {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) return t('person.once')
  const [min, hour, dom, mon, dow] = fields
  const isZh = locale.value.startsWith('zh')
  if (/^\d+$/.test(min) && (/^\*$/.test(hour) || /^\*\/\d+$/.test(hour)) && dom === '*' && mon === '*' && dow === '*') {
    const step = hour === '*' ? 1 : Number(hour.slice(2))
    const mm = min.padStart(2, '0')
    return isZh
      ? (step === 1 ? `每小时 :${mm}` : `每 ${step} 小时 :${mm}`)
      : (step === 1 ? `Hourly :${mm}` : `Every ${step}h :${mm}`)
  }
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && mon === '*') {
    const hhmm = `${hour.padStart(2, '0')}:${min.padStart(2, '0')}`
    if (dom === '*' && dow === '*') return `${t('person.daily')} ${hhmm}`
    if (dom === '*' && dow === '1-5') return `${t('person.weekdays')} ${hhmm}`
    if (dom === '*' && /^[0-6](,[0-6])*$/.test(dow)) {
      const names = isZh ? ['日', '一', '二', '三', '四', '五', '六'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
      const dayText = dow.split(',').map(d => names[Number(d)] || d).join(isZh ? '、' : ', ')
      return isZh ? `每周${dayText} ${hhmm}` : `Weekly (${dayText}) ${hhmm}`
    }
    if (/^\d+$/.test(dom) && dow === '*') {
      return isZh ? `每月 ${dom} 日 ${hhmm}` : `Monthly day ${dom} · ${hhmm}`
    }
  }
  return expr
}

function scheduleLabel(schedule: PersonSchedule) {
  return /\s/.test(schedule.expression) ? formatCronLabel(schedule.expression) : t('person.once')
}

function formatDateTime(ts: number | null | undefined, tz?: string): string {
  if (!ts || !Number.isFinite(ts)) return '—'
  try {
    return new Intl.DateTimeFormat(locale.value, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      ...(tz ? { timeZone: tz } : {}),
    }).format(ts)
  } catch {
    return new Date(ts).toLocaleString()
  }
}

function nextDate(schedule: PersonSchedule) {
  if (!schedule.next_at || ['cancelled', 'exhausted'].includes(schedule.state)) return '—'
  return formatDateTime(schedule.next_at, schedule.timezone)
}

function relativeCountdown(ts: number | null | undefined): string {
  if (!ts) return ''
  const diff = ts - Date.now()
  if (diff <= 0) return ''
  const mins = Math.round(diff / 60_000)
  const isZh = locale.value.startsWith('zh')
  if (mins < 1) return isZh ? '即将执行' : 'soon'
  if (mins < 60) return isZh ? `${mins} 分钟后` : `in ${mins}m`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  if (hours < 24) {
    return isZh
      ? (remMins ? `${hours} 小时 ${remMins} 分后` : `${hours} 小时后`)
      : (remMins ? `in ${hours}h ${remMins}m` : `in ${hours}h`)
  }
  const days = Math.floor(hours / 24)
  return isZh ? `${days} 天后` : `in ${days}d`
}

function scheduleStateTagType(state: string): 'success' | 'warning' | 'default' | 'error' {
  if (state === 'active') return 'success'
  if (state === 'paused') return 'warning'
  if (state === 'cancelled') return 'error'
  return 'default'
}

function occurrenceTagType(state: string): 'success' | 'warning' | 'error' | 'info' | 'default' {
  if (state === 'finished') return 'success'
  if (state === 'failed') return 'error'
  if (state === 'queued' || state === 'awaiting_acceptance') return 'info'
  if (state === 'interrupted' || state === 'skipped') return 'warning'
  return 'default'
}

function occurrenceLabel(state: string): string {
  const key = `person.states.${state}`
  const translated = t(key)
  if (translated !== key) return translated
  const isZh = locale.value.startsWith('zh')
  const map: Record<string, [string, string]> = {
    queued: ['已入队', 'Queued'],
    finished: ['成功', 'Finished'],
    failed: ['失败', 'Failed'],
    interrupted: ['已中断', 'Interrupted'],
    skipped: ['已跳过', 'Skipped'],
    awaiting_acceptance: ['待验收', 'Awaiting acceptance'],
  }
  const hit = map[state]
  return hit ? (isZh ? hit[0] : hit[1]) : state
}

function openOccurrence(occ: PersonScheduleOccurrence, schedule: PersonSchedule) {
  if (occ.flow_id) {
    detailId.value = null
    emit('open-flow', occ.flow_id)
    return
  }
  if (schedule.task_id) {
    detailId.value = null
    emit('open-task', schedule.task_id)
    return
  }
  detailId.value = null
  emit('open-conversation', schedule.session_id)
}
</script>

<template>
  <section class="person-panel schedules-panel">
    <header class="panel-heading">
      <div>
        <h2>{{ t('person.schedulesTitle') }}</h2>
        <p>{{ t('person.schedulesHint') }}</p>
      </div>
      <NButton type="primary" :disabled="saving" @click="startEdit()">
        <template #icon><PersonPanelIcon name="plus" :size="18" /></template>
        {{ t('person.addSchedule') }}
      </NButton>
    </header>

    <!-- Filter pills & Search bar -->
    <div v-if="schedules.length" class="schedules-controls">
      <div class="schedules-filter-tabs" role="tablist">
        <button
          type="button"
          class="filter-pill"
          :class="{ 'is-active': statusFilter === 'all' }"
          @click="statusFilter = 'all'"
        >
          {{ t('person.scheduleFilterAll') }}
          <span class="filter-count">{{ counts.all }}</span>
        </button>
        <button
          type="button"
          class="filter-pill"
          :class="{ 'is-active': statusFilter === 'active' }"
          @click="statusFilter = 'active'"
        >
          {{ t('person.states.active') }}
          <span class="filter-count">{{ counts.active }}</span>
        </button>
        <button
          type="button"
          class="filter-pill"
          :class="{ 'is-active': statusFilter === 'paused' }"
          @click="statusFilter = 'paused'"
        >
          {{ t('person.states.paused') }}
          <span class="filter-count">{{ counts.paused }}</span>
        </button>
        <button
          type="button"
          class="filter-pill"
          :class="{ 'is-active': statusFilter === 'ended' }"
          @click="statusFilter = 'ended'"
        >
          {{ t('person.scheduleFilterEnded') }}
          <span class="filter-count">{{ counts.ended }}</span>
        </button>
      </div>
      <NInput
        v-model:value="searchQuery"
        size="small"
        clearable
        class="schedules-search"
        :placeholder="t('person.scheduleSearchPlaceholder')"
      />
    </div>

    <!-- Schedule Cards -->
    <div v-if="filteredSchedules.length" class="schedules-list">
      <article
        v-for="schedule in filteredSchedules"
        :key="schedule.id"
        class="schedule-card"
        :class="{ 'is-paused': schedule.state === 'paused', 'is-ended': schedule.state === 'cancelled' || schedule.state === 'exhausted' }"
        data-theme-surface="card"
      >
        <div class="schedule-card-head">
          <button
            type="button"
            class="schedule-owner-btn"
            :title="ownerName(schedule)"
            @click="emit('open-conversation', schedule.session_id)"
          >
            <img :src="avatar(schedule).src" :style="personAvatarStyle(avatar(schedule))" alt="" width="28" height="28" />
            <span class="schedule-owner-name">{{ ownerName(schedule) }}</span>
          </button>
          <div class="schedule-head-tags">
            <NTag :bordered="false" size="small" round>
              {{ t(schedule.mode === 'assistant' ? 'person.assistantSchedule' : 'person.workerSchedule') }}
            </NTag>
            <NTag :bordered="false" size="small" round :type="scheduleStateTagType(schedule.state)">
              {{ t(`person.states.${schedule.state}`) }}
            </NTag>
          </div>
        </div>

        <div class="schedule-card-body" @click="detailId = schedule.id">
          <h3 class="schedule-card-title">{{ scheduleTitle(schedule) }}</h3>
          <p class="schedule-card-goal">{{ scheduleGoal(schedule) }}</p>
        </div>

        <!-- Timing & Closed-Loop Status Strip -->
        <div class="schedule-metrics">
          <div class="metric-item">
            <span class="metric-label">{{ t('person.frequency') }}</span>
            <span class="metric-value">{{ scheduleLabel(schedule) }}</span>
            <span class="metric-sub">{{ schedule.timezone }}</span>
          </div>
          <div class="metric-item">
            <span class="metric-label">{{ t('person.nextRun') }}</span>
            <span class="metric-value metric-time">{{ nextDate(schedule) }}</span>
            <span v-if="schedule.state === 'active' && relativeCountdown(schedule.next_at)" class="metric-sub metric-accent">
              {{ relativeCountdown(schedule.next_at) }}
            </span>
          </div>
          <div class="metric-item">
            <span class="metric-label">{{ t('person.lastRun') }}</span>
            <div v-if="schedule.last_state" class="metric-last-row">
              <NTag :bordered="false" size="tiny" round :type="occurrenceTagType(schedule.last_state)">
                {{ occurrenceLabel(schedule.last_state) }}
              </NTag>
              <span class="metric-sub">{{ formatDateTime(schedule.last_run_at, schedule.timezone) }}</span>
            </div>
            <span v-else class="metric-sub">{{ t('person.noRunsYet') }}</span>
            <span v-if="schedule.run_count" class="metric-sub">{{ t('person.runCount', { count: schedule.run_count }) }}</span>
          </div>
        </div>

        <div v-if="schedule.last_state === 'failed' && schedule.last_error" class="schedule-error-bar" :title="schedule.last_error">
          {{ schedule.last_error }}
        </div>

        <footer class="schedule-card-footer">
          <div class="schedule-footer-left">
            <NTooltip v-if="schedule.state !== 'cancelled'">
              <template #trigger>
                <NButton size="small" secondary type="primary" :disabled="saving" @click="emit('action', schedule, 'run_now')">
                  {{ t('person.runNow') }}
                </NButton>
              </template>
              {{ t('person.runNow') }}
            </NTooltip>
            <NButton v-if="schedule.state === 'active'" size="small" quaternary :disabled="saving" @click="emit('action', schedule, 'pause')">
              {{ t('person.pause') }}
            </NButton>
            <NButton v-if="schedule.state === 'paused'" size="small" quaternary type="primary" :disabled="saving" @click="emit('action', schedule, 'resume')">
              {{ t('person.resume') }}
            </NButton>
            <NButton size="small" quaternary :disabled="saving || schedule.state === 'cancelled'" @click="startEdit(schedule)">
              {{ t('common.edit') }}
            </NButton>
          </div>
          <div class="schedule-footer-right">
            <NButton size="small" quaternary @click="detailId = schedule.id">
              {{ t('person.runHistory') }}
              <span v-if="schedule.run_count" class="history-badge">{{ schedule.run_count }}</span>
            </NButton>
            <NButton size="small" quaternary type="error" :disabled="saving" @click="deleteTarget = schedule">
              {{ t('common.delete') }}
            </NButton>
          </div>
        </footer>
      </article>
    </div>

    <div v-else class="panel-empty">
      <PersonPanelIcon name="schedule" :size="36" />
      <h3>{{ t('person.empty') }}</h3>
      <p>{{ t('person.scheduleEmpty') }}</p>
    </div>

    <!-- Visual Schedule Editor Modal -->
    <NModal
      :show="editorOpen"
      preset="card"
      :title="editing ? t('common.edit') : t('person.addSchedule')"
      :mask-closable="!saving"
      :closable="!saving"
      :style="{ width: 'min(640px, calc(100vw - 32px))' }"
      @update:show="show => { if (!show && !saving) editorOpen = false }"
    >
      <form class="schedule-form" @submit.prevent="submit">
        <p v-if="editing" class="schedule-editor-owner">
          {{ t('person.botName') }} · <strong>{{ ownerName(editing) }}</strong>
        </p>

        <!-- Mode Selector Cards -->
        <div class="form-section">
          <span class="form-section-label">{{ t('person.scheduleMode') }}</span>
          <div class="mode-cards">
            <button
              type="button"
              class="mode-card"
              :class="{ 'is-selected': mode === 'assistant' }"
              :disabled="saving || !!editing"
              @click="mode = 'assistant'"
            >
              <strong>{{ t('person.assistantSchedule') }}</strong>
              <span>{{ t('person.assistantScheduleDesc') }}</span>
            </button>
            <button
              type="button"
              class="mode-card"
              :class="{ 'is-selected': mode === 'worker' }"
              :disabled="saving || !!editing"
              @click="mode = 'worker'"
            >
              <strong>{{ t('person.workerSchedule') }}</strong>
              <span>{{ t('person.workerScheduleDesc') }}</span>
            </button>
          </div>
        </div>

        <!-- Target Fields -->
        <div v-if="mode === 'assistant'" class="form-section">
          <label class="form-field">
            <span>{{ t('person.scheduleTitle') }}</span>
            <NInput
              v-model:value="title"
              :maxlength="200"
              :disabled="saving"
              :placeholder="t('person.scheduleTitle')"
              :input-props="{ 'aria-label': t('person.scheduleTitle') }"
            />
          </label>
          <label class="form-field">
            <span>{{ t('person.scheduleGoal') }}</span>
            <NInput
              v-model:value="goal"
              type="textarea"
              :autosize="{ minRows: 3, maxRows: 6 }"
              :maxlength="8000"
              :disabled="saving"
              :placeholder="t('person.assistantScheduleHint')"
              :input-props="{ 'aria-label': t('person.scheduleGoal') }"
            />
          </label>
        </div>
        <div v-else class="form-section">
          <label class="form-field">
            <span>{{ t('person.tasks') }}</span>
            <NSelect
              v-model:value="taskId"
              filterable
              :options="tasks"
              :disabled="saving || !!editing"
              :placeholder="t('person.tasks')"
              :aria-label="t('person.tasks')"
            />
          </label>
        </div>

        <!-- Timing Builder -->
        <div class="form-section">
          <div class="form-grid-2">
            <label class="form-field">
              <span>{{ t('person.schedules') }}</span>
              <NSelect
                v-model:value="kind"
                :disabled="saving"
                :options="[
                  { label: t('person.recurring'), value: 'cron' },
                  { label: t('person.once'), value: 'once' },
                ]"
                :aria-label="t('person.schedules')"
              />
            </label>
            <label v-if="kind === 'cron'" class="form-field">
              <span>{{ t('person.frequency') }}</span>
              <NSelect
                v-model:value="cadence"
                :options="cadenceOptions"
                :disabled="saving"
                :aria-label="t('person.frequency')"
              />
            </label>
            <label v-else class="form-field">
              <span>{{ t('person.dateTime') }} · {{ localZone }}</span>
              <NDatePicker v-model:value="date" type="datetime" clearable :disabled="saving" />
            </label>
          </div>

          <!-- Hourly options -->
          <div v-if="kind === 'cron' && cadence === 'hourly'" class="form-grid-2">
            <label class="form-field">
              <span>{{ t('person.intervalHours') }}</span>
              <NInputNumber v-model:value="intervalHours" :min="1" :max="23" :disabled="saving" />
            </label>
            <label class="form-field">
              <span>{{ t('person.minuteOfHour') }}</span>
              <NInputNumber v-model:value="minuteOfHour" :min="0" :max="59" :disabled="saving" />
            </label>
          </div>

          <!-- Weekly day chips -->
          <div v-if="kind === 'cron' && cadence === 'weekly'" class="form-field">
            <span>{{ t('person.daysOfWeek') }}</span>
            <div class="weekday-chips">
              <button
                v-for="item in weekdayItems"
                :key="item.value"
                type="button"
                class="weekday-chip"
                :class="{ 'is-selected': weekDays.includes(item.value) }"
                :disabled="saving"
                @click="toggleWeekDay(item.value)"
              >
                {{ item.label }}
              </button>
            </div>
          </div>

          <!-- Monthly day -->
          <div v-if="kind === 'cron' && cadence === 'monthly'" class="form-grid-2">
            <label class="form-field">
              <span>{{ t('person.dayOfMonth') }}</span>
              <NInputNumber v-model:value="dayOfMonth" :min="1" :max="31" :disabled="saving" />
            </label>
            <label class="form-field">
              <span>{{ t('person.dateTime') }}</span>
              <NTimePicker v-model:formatted-value="time" format="HH:mm" :clearable="false" :disabled="saving" />
            </label>
          </div>

          <!-- Time picker for daily / weekdays / weekly -->
          <label v-if="kind === 'cron' && ['daily', 'weekdays', 'weekly'].includes(cadence)" class="form-field">
            <span>{{ t('person.dateTime') }}</span>
            <NTimePicker v-model:formatted-value="time" format="HH:mm" :clearable="false" :disabled="saving" />
          </label>

          <!-- Custom Cron input + quick presets -->
          <div v-if="kind === 'cron' && cadence === 'custom'" class="form-field">
            <span>{{ t('person.expression') }}</span>
            <NInput
              v-model:value="customExpression"
              :disabled="saving"
              :placeholder="t('person.cronHint')"
              :input-props="{ 'aria-label': t('person.expression') }"
            />
            <div class="cron-presets">
              <button
                v-for="preset in cronQuickPresets"
                :key="preset.expr"
                type="button"
                class="cron-preset-chip"
                :disabled="saving"
                @click="customExpression = preset.expr"
              >
                {{ preset.label }}
              </button>
            </div>
          </div>

          <!-- Live Preview Strip -->
          <div v-if="expression" class="schedule-preview-bar">
            <span class="preview-label">{{ t('person.schedulePreview') }}</span>
            <span class="preview-summary">
              {{ kind === 'cron' ? formatCronLabel(expression) : formatDateTime(date, zone) }}
            </span>
            <code class="preview-expr">{{ expression }}</code>
          </div>
        </div>

        <!-- Timezone & Misfire -->
        <div class="form-section form-grid-2">
          <label class="form-field">
            <span>{{ t('person.timezone') }}</span>
            <NSelect
              v-model:value="zone"
              filterable
              tag
              :options="timezoneOptions"
              :disabled="saving"
              :aria-label="t('person.timezone')"
            />
          </label>
          <label class="form-field">
            <span>{{ t('person.misfirePolicy') }}</span>
            <NSelect
              v-model:value="misfire"
              :disabled="saving"
              :options="[
                { label: t('person.misfireRunLatest'), value: 'run_latest' },
                { label: t('person.misfireSkip'), value: 'skip' },
              ]"
              :aria-label="t('person.misfirePolicy')"
            />
          </label>
        </div>

        <NAlert v-if="validationError || localSaveError" type="error" :show-icon="false">
          {{ validationError || localSaveError }}
        </NAlert>

        <footer class="form-actions">
          <NButton :disabled="saving" @click="editorOpen = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" attr-type="submit" :loading="saving" :disabled="!canSubmit">
            {{ t('common.save') }}
          </NButton>
        </footer>
      </form>
    </NModal>

    <!-- Detail & Execution History Modal -->
    <NModal
      :show="!!detail"
      preset="card"
      :title="detail ? scheduleTitle(detail) : ''"
      :aria-label="t('person.details')"
      :style="{ width: 'min(680px, calc(100vw - 32px))' }"
      @update:show="show => { if (!show) detailId = null }"
    >
      <div v-if="detail" class="schedule-detail">
        <div class="detail-header-row">
          <div class="schedule-owner">
            <img :src="avatar(detail).src" :style="personAvatarStyle(avatar(detail))" alt="" width="34" height="34" />
            <span>{{ ownerName(detail) }}</span>
            <NTag :bordered="false" size="small" round :type="scheduleStateTagType(detail.state)">
              {{ t(`person.states.${detail.state}`) }}
            </NTag>
          </div>
          <div class="detail-header-actions">
            <NButton v-if="detail.state !== 'cancelled'" size="small" type="primary" secondary :disabled="saving" @click="emit('action', detail, 'run_now')">
              {{ t('person.runNow') }}
            </NButton>
            <NButton v-if="detail.state !== 'cancelled'" size="small" quaternary :disabled="saving" @click="emit('action', detail, 'cancel')">
              {{ t('person.cancelSchedule') }}
            </NButton>
          </div>
        </div>

        <h4>{{ t('person.scheduleGoal') }}</h4>
        <p class="schedule-goal-full">{{ scheduleGoal(detail) }}</p>

        <dl class="schedule-detail-meta">
          <div>
            <dt>{{ t('person.scheduleMode') }}</dt>
            <dd>{{ t(detail.mode === 'assistant' ? 'person.assistantSchedule' : 'person.workerSchedule') }}</dd>
          </div>
          <div>
            <dt>{{ t('person.frequency') }}</dt>
            <dd>{{ scheduleLabel(detail) }} <code class="inline-code">{{ detail.expression }}</code></dd>
          </div>
          <div>
            <dt>{{ t('person.timezone') }}</dt>
            <dd>{{ detail.timezone }}</dd>
          </div>
          <div>
            <dt>{{ t('person.nextRun') }}</dt>
            <dd>{{ nextDate(detail) }}</dd>
          </div>
          <div>
            <dt>{{ t('person.misfirePolicy') }}</dt>
            <dd>{{ detail.misfire === 'skip' ? t('person.misfireSkip') : t('person.misfireRunLatest') }}</dd>
          </div>
        </dl>

        <h4>{{ t('person.runHistory') }}</h4>
        <div v-if="detail.recent_occurrences?.length" class="occurrence-list">
          <div v-for="occ in detail.recent_occurrences" :key="occ.id" class="occurrence-row">
            <div class="occurrence-main">
              <NTag :bordered="false" size="small" round :type="occurrenceTagType(occ.state)">
                {{ occurrenceLabel(occ.state) }}
              </NTag>
              <time class="occurrence-time">{{ formatDateTime(occ.scheduled_at, detail.timezone) }}</time>
            </div>
            <NButton
              v-if="occ.flow_id || occ.execution_id"
              size="tiny"
              quaternary
              type="primary"
              @click="openOccurrence(occ, detail)"
            >
              {{ t('person.viewRun') }}
            </NButton>
            <p v-if="occ.error" class="occurrence-error">{{ occ.error }}</p>
          </div>
        </div>
        <p v-else class="occurrence-empty">{{ t('person.noRunsYet') }}</p>
      </div>
    </NModal>

    <!-- Delete Confirmation Modal -->
    <NModal
      :show="!!deleteTarget"
      preset="dialog"
      :title="t('common.delete')"
      :content="t('person.deleteScheduleConfirm')"
      :positive-text="t('common.delete')"
      :negative-text="t('common.cancel')"
      :positive-button-props="{ type: 'error', disabled: saving }"
      :mask-closable="!saving"
      :closable="!saving"
      :style="{ width: 'min(420px, calc(100vw - 32px))' }"
      @positive-click="confirmDelete"
      @negative-click="deleteTarget = null"
      @update:show="show => { if (!show) deleteTarget = null }"
    />
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;
@use './person-panels';

.schedules-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}

.schedules-filter-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.filter-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: 999px;
  background: transparent;
  color: $text-secondary;
  font-size: 12px;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;

  &:hover {
    color: $text-primary;
    border-color: $border-color;
  }

  &.is-active {
    color: var(--accent-primary);
    border-color: var(--accent-primary);
    background: rgba(var(--accent-primary-rgb), 0.1);
    font-weight: 600;
  }
}

.filter-count {
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  color: $text-muted;
}

.schedules-search {
  width: 220px;
  max-width: 100%;
}

.schedules-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.schedule-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 12px);
  background: $bg-card;
  transition: border-color 0.15s ease;

  &:hover {
    border-color: $border-color;
  }

  &.is-paused {
    border-style: dashed;
  }

  &.is-ended .schedule-card-title {
    color: $text-secondary;
  }
}

.schedule-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.schedule-owner-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 2px 6px 2px 2px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: $text-secondary;
  cursor: pointer;
  min-width: 0;

  &:hover {
    color: $text-primary;
    background: rgba(var(--accent-primary-rgb), 0.08);
  }

  img {
    flex: none;
    object-fit: contain;
    border-radius: 50%;
  }
}

.schedule-owner-name {
  font-size: 12px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.schedule-head-tags {
  display: flex;
  align-items: center;
  gap: 6px;
}

.schedule-card-body {
  cursor: pointer;
}

.schedule-card-title {
  margin: 0 0 4px;
  font-size: 15px;
  font-weight: 600;
  color: $text-primary;
  line-height: 1.4;
}

.schedule-card-goal {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: $text-secondary;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.schedule-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-sm, 8px);
  border: var(--border-width, 1px) solid $border-light;
  background: rgba(var(--accent-primary-rgb), 0.04);
}

.metric-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.metric-label {
  font-size: 11px;
  color: $text-muted;
}

.metric-value {
  font-size: 13px;
  font-weight: 600;
  color: $text-primary;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.metric-time {
  font-variant-numeric: tabular-nums;
}

.metric-sub {
  font-size: 11px;
  color: $text-muted;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.metric-accent {
  color: var(--accent-primary);
  font-weight: 500;
}

.metric-last-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.schedule-error-bar {
  padding: 6px 10px;
  border-radius: 6px;
  border: var(--border-width, 1px) solid var(--error);
  color: var(--error);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.schedule-card-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 10px;
  border-top: var(--border-width, 1px) solid $border-light;
  flex-wrap: wrap;
}

.schedule-footer-left,
.schedule-footer-right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.history-badge {
  margin-inline-start: 4px;
  font-size: 11px;
  color: $text-muted;
  font-variant-numeric: tabular-nums;
}

// ── Modal Form Styles ─────────────────────────────────────────────────────────
.schedule-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.schedule-editor-owner {
  margin: 0;
  font-size: 13px;
  color: $text-secondary;
}

.form-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.form-section-label {
  font-size: 12px;
  font-weight: 600;
  color: $text-secondary;
}

.mode-cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.mode-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 12px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-sm, 8px);
  background: transparent;
  color: $text-primary;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;

  strong {
    font-size: 13px;
    font-weight: 600;
  }

  span {
    font-size: 12px;
    line-height: 1.5;
    color: $text-secondary;
  }

  &:hover:not(:disabled) {
    border-color: $border-color;
  }

  &.is-selected {
    border-color: var(--accent-primary);
    background: rgba(var(--accent-primary-rgb), 0.08);
  }

  &:disabled {
    cursor: not-allowed;
    color: $text-muted;
  }
}

.form-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.form-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
  color: $text-secondary;

  :deep(.n-date-picker),
  :deep(.n-time-picker),
  :deep(.n-input-number) {
    width: 100%;
  }
}

.weekday-chips,
.cron-presets {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.weekday-chip,
.cron-preset-chip {
  padding: 4px 10px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: 999px;
  background: transparent;
  color: $text-secondary;
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.12s ease, background 0.12s ease, color 0.12s ease;

  &:hover:not(:disabled) {
    border-color: var(--accent-primary);
    color: $text-primary;
  }

  &.is-selected {
    border-color: var(--accent-primary);
    background: rgba(var(--accent-primary-rgb), 0.14);
    color: var(--accent-primary);
    font-weight: 600;
  }
}

.schedule-preview-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border-radius: var(--radius-sm, 8px);
  border: var(--border-width, 1px) solid $border-light;
  background: rgba(var(--accent-primary-rgb), 0.06);
  font-size: 12px;
}

.preview-label {
  color: $text-muted;
}

.preview-summary {
  font-weight: 600;
  color: $text-primary;
}

.preview-expr,
.inline-code {
  margin-inline-start: auto;
  padding: 2px 6px;
  border-radius: 4px;
  border: var(--border-width, 1px) solid $border-light;
  font-size: 11px;
  color: var(--accent-primary);
}

.form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding-top: 12px;
  border-top: var(--border-width, 1px) solid $border-light;
}

// ── Detail & History Modal ────────────────────────────────────────────────────
.schedule-detail {
  max-height: 72vh;
  overflow-y: auto;
}

.detail-header-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.detail-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.schedule-owner {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;

  img {
    flex: none;
    object-fit: contain;
    border-radius: 50%;
  }

  span {
    overflow-wrap: anywhere;
    font-size: 13px;
    font-weight: 500;
  }
}

.schedule-detail h4 {
  margin: 20px 0 8px;
  font-size: 13px;
  color: $text-secondary;
}

.schedule-goal-full {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.7;
  color: $text-primary;
  font-size: 13px;
}

.schedule-detail-meta {
  display: grid;
  gap: 10px;
  margin: 18px 0 0;
  padding: 12px;
  border-radius: var(--radius-sm, 8px);
  border: var(--border-width, 1px) solid $border-light;

  div {
    display: grid;
    grid-template-columns: minmax(90px, auto) minmax(0, 1fr);
    gap: 14px;
    font-size: 13px;
  }

  dt {
    color: $text-muted;
  }

  dd {
    margin: 0;
    overflow-wrap: anywhere;
    color: $text-primary;
  }
}

.occurrence-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.occurrence-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: var(--radius-sm, 8px);
  border: var(--border-width, 1px) solid $border-light;
}

.occurrence-main {
  display: flex;
  align-items: center;
  gap: 8px;
}

.occurrence-time {
  font-size: 12px;
  color: $text-secondary;
  font-variant-numeric: tabular-nums;
}

.occurrence-error {
  flex-basis: 100%;
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--error);
  overflow-wrap: anywhere;
}

.occurrence-empty {
  margin: 0;
  font-size: 13px;
  color: $text-muted;
}

@media (max-width: 640px) {
  .schedule-metrics {
    grid-template-columns: minmax(0, 1fr);
  }

  .mode-cards,
  .form-grid-2 {
    grid-template-columns: minmax(0, 1fr);
  }

  .schedules-search {
    width: 100%;
  }
}
</style>
