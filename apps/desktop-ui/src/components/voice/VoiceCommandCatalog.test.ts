import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { createCommand } from '../../lib/commands/command-config'
import { i18n } from '../../lib/i18n'
import { testOperations } from '../../lib/operations/testing'
import VoiceCommandCatalog from './VoiceCommandCatalog.vue'

vi.mock('../../stores/operations', () => ({
  useOperationsStore: () => testOperations(),
}))

const commands = [
  {
    ...createCommand('script', 'cmd-1'),
    name: 'First',
    phrases: ['first phrase'],
  },
  {
    ...createCommand('script', 'cmd-2'),
    name: 'Second',
    phrases: ['second phrase'],
  },
]

describe('VoiceCommandCatalog', () => {
  it('picks a command via slot key in both recording and review stages', () => {
    for (const stage of ['recording', 'review']) {
      const wrapper = mount(VoiceCommandCatalog, {
        props: {
          commands,
          marks: new Map(),
          stage,
          unavailableReason: () => undefined,
        },
        global: { plugins: [i18n] },
      })
      const handled = wrapper.vm.handleKeyDown(
        new KeyboardEvent('keydown', { code: 'KeyW', key: 'w' })
      )
      expect(handled).toBe(true)
      expect(wrapper.emitted('pick')?.[0]?.[0]).toEqual(commands[1])
      wrapper.unmount()
    }
  })

  it('does not pick an unavailable command', () => {
    const wrapper = mount(VoiceCommandCatalog, {
      props: {
        commands,
        marks: new Map(),
        stage: 'review',
        unavailableReason: (cmd) =>
          cmd.id === 'cmd-1' ? 'commands.typeMissing' : undefined,
      },
      global: { plugins: [i18n] },
    })
    const handled = wrapper.vm.handleKeyDown(
      new KeyboardEvent('keydown', { code: 'KeyQ', key: 'q' })
    )
    expect(handled).toBe(false)
    expect(wrapper.emitted('pick')).toBeUndefined()
    wrapper.unmount()
  })
})
