import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import { ActivationMode } from '@tyco/shared'

import { loadFakeDesktop, type TestDesktop } from '../test/install-fake-desktop'
import { i18n } from '../lib/i18n'
import CommandRunView from './CommandRunView.vue'

let desktop: TestDesktop | undefined
afterEach(() => desktop?.dispose())

it('asks before sharing selected text and sends the explicit deny decision', async () => {
  desktop = await loadFakeDesktop({ mode: ActivationMode.COMMAND_RUN }, 'quick')
  desktop.backend.handle('answer_external_access', () => undefined)
  desktop.backend.handle('hide_window', () => undefined)
  desktop.setState({
    isWindowShown: true,
    commandRun: {
      jobId: 'job-1',
      commandId: 'review',
      commandName: 'Review selection',
      needsAccess: true,
      replace: false,
      isExternal: true,
    },
  })
  const wrapper = mount(CommandRunView, {
    global: { plugins: [desktop.pinia, i18n] },
  })
  expect(wrapper.get('.command-run-message').text()).toContain(
    'Review selection'
  )
  expect(desktop.backend.callsOf('claim_external_job')).toHaveLength(0)
  await wrapper.get('.access-deny').trigger('click')
  await flushPromises()
  expect(desktop.backend.callsOf('answer_external_access')).toEqual([
    { jobId: 'job-1', decision: 'deny' },
  ])
  expect(desktop.backend.callsOf('claim_external_job')).toHaveLength(0)
  wrapper.unmount()
})
