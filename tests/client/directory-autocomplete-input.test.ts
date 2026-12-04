// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick, ref } from 'vue'

const mocks = vi.hoisted(() => ({
  autocompleteWorkspaceDirs: vi.fn(),
  initWorkspaces: vi.fn(),
}))

vi.mock('../../packages/client/src/api/studio/workspace-directories', () => ({
  autocompleteWorkspaceDirs: mocks.autocompleteWorkspaceDirs,
  sameWorkspaceDirectoryPath: (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, ''),
}))

vi.mock('../../packages/client/src/composables/useDefaultWorkspace', () => ({
  useDefaultWorkspace: () => ({
    init: mocks.initWorkspaces,
    recentWorkspaces: ref([]),
    defaultWorkspaces: ref([]),
    recordWorkspaceUsage: vi.fn(),
  }),
}))

import DirectoryAutocompleteInput from '../../packages/client/src/components/common/DirectoryAutocompleteInput.vue'

describe('DirectoryAutocompleteInput', () => {
  let wrapper: VueWrapper | undefined

  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    messages: {
      en: {
        common: { delete: 'Delete' },
        chat: {
          dirAutocompletePlaceholder: 'Type path prefix',
          dirAutocompleteComplete: 'Complete',
          dirAutocompleteHint: 'Tab to complete',
          dirSearchSearching: 'Searching...',
          dirSearchNoResults: 'No matching directories',
        },
      },
    },
  })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetAllMocks()
    mocks.initWorkspaces.mockResolvedValue(undefined)
  })

  afterEach(() => {
    wrapper?.unmount()
    vi.useRealTimers()
  })

  it('lists prefix suggestions, completes on Tab, and selects on Enter', async () => {
    mocks.autocompleteWorkspaceDirs
      .mockResolvedValueOnce({
        base: '/Users/dev',
        parentDir: '/Users/dev/git-repo',
        items: [
          { path: '/Users/dev/git-repo/hermes-docs', name: 'hermes-docs', parent: '/Users/dev/git-repo', matchType: 'prefix' },
          { path: '/Users/dev/git-repo/hermes-studio', name: 'hermes-studio', parent: '/Users/dev/git-repo', matchType: 'prefix' },
        ],
      })
      .mockResolvedValueOnce({
        base: '/Users/dev',
        parentDir: '/Users/dev/git-repo/hermes-studio',
        items: [
          { path: '/Users/dev/git-repo/hermes-studio/packages', name: 'packages', parent: '/Users/dev/git-repo/hermes-studio', matchType: 'prefix' },
        ],
      })

    wrapper = mount(DirectoryAutocompleteInput, {
      props: { modelValue: '/Users/dev/git-repo/her' },
      global: { plugins: [i18n] },
    })

    const input = wrapper.find('input')
    await input.trigger('focus')
    await flushPromises()
    await nextTick()

    const rows = wrapper.findAll('.dir-ac-row')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('hermes-docs')
    expect(rows[1].text()).toContain('hermes-studio')

    // ArrowDown to second item, then Tab to complete & drill into subfolders
    await input.trigger('keydown', { key: 'ArrowDown' })
    await input.trigger('keydown', { key: 'Tab' })
    await flushPromises()
    await nextTick()

    expect(wrapper.emitted('complete')?.[0]).toEqual(['/Users/dev/git-repo/hermes-studio'])
    expect((input.element as HTMLInputElement).value).toBe('/Users/dev/git-repo/hermes-studio/')
    expect(mocks.autocompleteWorkspaceDirs).toHaveBeenLastCalledWith('/Users/dev/git-repo/hermes-studio/', 30)

    // Enter selects the top child directory
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('select')?.[0]).toEqual(['/Users/dev/git-repo/hermes-studio/packages'])
  })

  it('filters out excludePaths and clears input when clearOnSelect is true', async () => {
    mocks.autocompleteWorkspaceDirs.mockResolvedValue({
      base: '/Users/dev',
      parentDir: '/Users/dev',
      items: [
        { path: '/Users/dev/repo-a', name: 'repo-a', parent: '/Users/dev', matchType: 'prefix' },
        { path: '/Users/dev/repo-b', name: 'repo-b', parent: '/Users/dev', matchType: 'prefix' },
      ],
    })

    wrapper = mount(DirectoryAutocompleteInput, {
      props: {
        modelValue: '',
        clearOnSelect: true,
        excludePaths: ['/Users/dev/repo-a'],
      },
      global: { plugins: [i18n] },
    })

    const input = wrapper.find('input')
    await input.trigger('focus')
    await flushPromises()
    await nextTick()

    const rows = wrapper.findAll('.dir-ac-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('repo-b')

    await rows[0].trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['/Users/dev/repo-b'])
    expect((input.element as HTMLInputElement).value).toBe('')
  })
})
