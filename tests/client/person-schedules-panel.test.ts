// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { personMessages } from '../../packages/client/src/i18n/person-messages'
import PersonSchedulesPanel from '../../packages/client/src/components/hermes/person/PersonSchedulesPanel.vue'
import type { PersonSchedule } from '../../packages/client/src/api/person'

describe('PersonSchedulesPanel', () => {
  let wrapper: VueWrapper | undefined

  const i18n = createI18n({
    legacy: false,
    locale: 'zh',
    messages: {
      zh: {
        common: { edit: '编辑', delete: '删除', cancel: '取消', save: '保存' },
        person: personMessages.zh,
      },
    },
  })

  const sampleSchedules: PersonSchedule[] = [
    {
      id: 'sched-1',
      mode: 'assistant',
      task_id: null,
      session_id: 'person-main-1',
      session_title: '日报助手',
      title: '每日晨报',
      goal: '汇总昨天的提交和问题',
      kind: 'cron',
      expression: '0 9 * * *',
      timezone: 'Asia/Shanghai',
      next_at: Date.now() + 3600_000,
      state: 'active',
      revision: 1,
      misfire: 'run_latest',
      run_count: 2,
      last_run_at: Date.now() - 3600_000,
      last_state: 'finished',
      last_error: null,
      recent_occurrences: [
        { id: 'occ-1', scheduled_at: Date.now() - 3600_000, state: 'finished', execution_id: null, flow_id: 'flow-1', error: null },
      ],
    },
    {
      id: 'sched-2',
      mode: 'assistant',
      task_id: null,
      session_id: 'person-main-1',
      session_title: '日报助手',
      title: '已暂停周报',
      goal: '生成周报',
      kind: 'cron',
      expression: '0 10 * * 1',
      timezone: 'Asia/Shanghai',
      next_at: Date.now() + 86400_000,
      state: 'paused',
      revision: 0,
      misfire: 'skip',
      run_count: 1,
      last_run_at: Date.now() - 86400_000,
      last_state: 'failed',
      last_error: 'Workspace directory is unavailable',
      recent_occurrences: [],
    },
  ]

  afterEach(() => {
    wrapper?.unmount()
  })

  it('filters schedules by status, shows last error, and triggers run_now', async () => {
    wrapper = mount(PersonSchedulesPanel, {
      props: {
        sessionId: 'person-main-1',
        schedules: sampleSchedules,
        tasks: [],
        timezone: 'Asia/Shanghai',
        saving: false,
        save: vi.fn(async () => true),
      },
      global: { plugins: [i18n] },
    })

    expect(wrapper.findAll('.schedule-card')).toHaveLength(2)
    expect(wrapper.text()).toContain('Workspace directory is unavailable')

    // Click 'active' filter pill
    const pills = wrapper.findAll('.filter-pill')
    await pills[1].trigger('click')
    await nextTick()
    expect(wrapper.findAll('.schedule-card')).toHaveLength(1)
    expect(wrapper.find('.schedule-card-title').text()).toBe('每日晨报')

    // Click Run Now button
    const runNowBtn = wrapper.findAll('button').find(b => b.text().includes('立即运行'))
    expect(runNowBtn).toBeTruthy()
    await runNowBtn!.trigger('click')
    expect(wrapper.emitted('action')?.[0]).toEqual([sampleSchedules[0], 'run_now'])
  })
})
