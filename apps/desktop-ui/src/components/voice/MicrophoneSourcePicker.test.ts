import { flushPromises, mount } from '@vue/test-utils'
import type { AudioInputDevice } from '@tyco/shared'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { i18n } from '../../lib/i18n'
import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import DropdownMenu from '../common/DropdownMenu.vue'
import MicrophoneSourcePicker from './MicrophoneSourcePicker.vue'

describe('MicrophoneSourcePicker', () => {
  let desktop: TestDesktop
  let wrapper: ReturnType<typeof mountPicker>

  function mountPicker(microphoneId?: string) {
    return mount(MicrophoneSourcePicker, {
      props: { microphoneId },
      global: { plugins: [i18n, desktop.pinia], stubs: { DropdownMenu: true } },
    })
  }

  beforeEach(async () => {
    desktop = await loadFakeDesktop({}, 'quick')
  })

  afterEach(() => {
    wrapper?.unmount()
    desktop.dispose()
  })

  it('keeps the saved label while loading and emits only the chosen device id', async () => {
    desktop.setUserConfig({
      stt: {
        ...desktop.backend.userConfig.stt,
        microphoneId: 'usb',
        microphoneLabel: 'Saved USB microphone',
      },
    })
    desktop.backend.handle('list_input_devices', () => [
      { id: 'usb', label: 'USB microphone', isDefault: false },
    ])
    wrapper = mountPicker('usb')
    const menu = wrapper.getComponent(DropdownMenu)
    expect(menu.props('label')).toBe('Saved USB microphone')

    menu.vm.$emit('open-change', true)
    await flushPromises()

    expect(menu.props('label')).toBe('USB microphone')
    const [systemDefault, microphone] = menu.props('items')
    expect(systemDefault.selected).toBe(false)
    expect(microphone.selected).toBe(true)
    await microphone.action?.()
    await systemDefault.action?.()
    expect(wrapper.emitted('select')).toEqual([['usb'], ['']])
  })

  it('ignores an earlier listing that resolves after the menu reopens', async () => {
    const pending: Array<(devices: AudioInputDevice[]) => void> = []
    desktop.backend.handle(
      'list_input_devices',
      () =>
        new Promise<AudioInputDevice[]>((resolve) => {
          pending.push(resolve)
        })
    )
    wrapper = mountPicker('usb')
    const menu = wrapper.getComponent(DropdownMenu)
    menu.vm.$emit('open-change', true)
    await flushPromises()
    menu.vm.$emit('open-change', false)
    menu.vm.$emit('open-change', true)
    await flushPromises()
    expect(pending).toHaveLength(2)

    pending[1]([
      { id: 'usb', label: 'Current USB microphone', isDefault: false },
    ])
    await flushPromises()
    pending[0]([{ id: 'usb', label: 'Stale USB microphone', isDefault: false }])
    await flushPromises()

    expect(menu.props('label')).toBe('Current USB microphone')
  })

  it('only handles Alt+L when listening is available and the picker is enabled', async () => {
    const pressSwitch = () =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          altKey: true,
          cancelable: true,
          code: 'KeyL',
        })
      )
    desktop.setState({ canListen: false })
    wrapper = mountPicker()
    expect(pressSwitch()).toBe(true)
    expect(wrapper.emitted('switch')).toBeUndefined()

    desktop.setState({ canListen: true })
    await wrapper.setProps({ disabled: true })
    expect(pressSwitch()).toBe(true)
    expect(wrapper.emitted('switch')).toBeUndefined()

    await wrapper.setProps({ disabled: false })
    expect(pressSwitch()).toBe(false)
    expect(wrapper.emitted('switch')).toHaveLength(1)
  })
})
