import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { ActivationMode } from '@tyco/shared'

import { useQuickWindowSession } from './use-quick-window-session'
import { loadFakeDesktop, type TestDesktop } from '../test/install-fake-desktop'

let desktop: TestDesktop | undefined
afterEach(() => desktop?.dispose())

it('tracks activation changes and sends the blur-specific dismissal command', async () => {
  desktop = await loadFakeDesktop({ mode: ActivationMode.QUICK_INPUT }, 'quick')
  desktop.backend.handle('hide_quick_window_on_blur', () => undefined)
  const onActivation = vi.fn()
  let session!: ReturnType<typeof useQuickWindowSession>
  const wrapper = mount(
    defineComponent({
      setup() {
        session = useQuickWindowSession({ onActivation })
        return () => null
      },
    }),
    { global: { plugins: [desktop.pinia] } }
  )
  await desktop.setState({ activationId: 42 })
  expect(onActivation).toHaveBeenCalledOnce()
  session.dismissOnBlur()
  await flushPromises()
  expect(desktop.backend.callsOf('hide_quick_window_on_blur')).toHaveLength(1)
  wrapper.unmount()
  await desktop.setState({ activationId: 43 })
  expect(onActivation).toHaveBeenCalledOnce()
})
