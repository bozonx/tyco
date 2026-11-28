import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { ProfileMemoryJournalEntry } from '@tyco/shared'

import MemoryChangeList from './MemoryChangeList.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ locale: { value: 'en-US' }, t: (key: string) => key }),
}))

const change = (
  patch: Partial<ProfileMemoryJournalEntry>
): ProfileMemoryJournalEntry => ({
  journalFile: '2026-11_desk.log',
  timestampMs: Date.parse('2026-11-28T10:00:00Z'),
  kind: 'add',
  file: 'core.md',
  added: [],
  removed: [],
  ...patch,
})

function mountList(
  props: Partial<InstanceType<typeof MemoryChangeList>['$props']>
) {
  return mount(MemoryChangeList, {
    props: {
      changes: [],
      isLoading: false,
      emptyText: 'Nothing yet',
      fileActionLabel: 'Open the file',
      ...props,
    },
    global: { stubs: { AppIcon: true, StateMessage: true } },
  })
}

describe('MemoryChangeList', () => {
  it('names the kind, the file and the text of each change', () => {
    const wrapper = mountList({
      changes: [
        change({ added: ['- Prefers tea'] }),
        change({ kind: 'replace', file: 'tools.md', removed: ['- Old fact'] }),
      ],
    })
    const items = wrapper.findAll('.memory-change')
    expect(items).toHaveLength(2)
    expect(items[0].text()).toContain('memoryJournal.kind.add')
    expect(items[0].text()).toContain('core.md')
    expect(items[0].text()).toContain('Prefers tea')
    expect(items[1].find('.is-removal').text()).toBe('Old fact')
  })

  it('hands out the file of a change', async () => {
    const wrapper = mountList({ changes: [change({ file: 'tools.md' })] })
    const file = wrapper.find('.memory-change-file')
    expect(file.attributes('aria-label')).toBe('Open the file: tools.md')
    expect(file.attributes('aria-pressed')).toBeUndefined()
    await file.trigger('click')
    expect(wrapper.emitted('selectFile')).toEqual([['tools.md']])
  })

  it('marks the file it is filtered by', () => {
    const wrapper = mountList({
      changes: [change({ file: 'core.md' })],
      selectedFile: 'core.md',
    })
    expect(wrapper.find('.memory-change-file').attributes('aria-pressed')).toBe(
      'true'
    )
  })

  it('says when there is nothing, and waits while loading', () => {
    expect(mountList({}).text()).toBe('Nothing yet')
    const loading = mountList({ isLoading: true })
    expect(loading.findComponent({ name: 'StateMessage' }).exists()).toBe(true)
  })
})
