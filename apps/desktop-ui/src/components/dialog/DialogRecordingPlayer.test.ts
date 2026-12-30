import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { i18n } from '../../lib/i18n'
import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import { useDialogStore } from '../../stores/dialog'
import DialogRecordingPlayer from './DialogRecordingPlayer.vue'

describe('DialogRecordingPlayer.vue', () => {
  let desktop: TestDesktop

  beforeEach(async () => {
    desktop = await loadFakeDesktop()
  })

  afterEach(() => {
    desktop.dispose()
  })

  it('renders recording file name and play button', () => {
    const wrapper = mount(DialogRecordingPlayer, {
      props: {
        dialogId: '2026-11-23_12-00-00_a1b2c3',
        file: '2026-11-23 12-00-00 a1b2c3.opus',
      },
      global: { plugins: [i18n, desktop.pinia] },
    })

    expect(wrapper.text()).toContain('2026-11-23 12-00-00 a1b2c3.opus')
    expect(wrapper.find('.history-file-name').attributes('title')).toBe(
      '2026-11-23 12-00-00 a1b2c3.opus'
    )
    const appIcon = wrapper.findComponent({ name: 'AppIcon' })
    expect(appIcon.exists()).toBe(true)
    expect(appIcon.props('icon')).toBe('mdi:waveform')

    const playBtn = wrapper.find('button')
    expect(playBtn.attributes('aria-label')).toBe(
      i18n.global.t('history.playRecording')
    )
  })

  it('disables play button when dialog is active', async () => {
    const dialog = useDialogStore()
    dialog.status = 'running'

    const wrapper = mount(DialogRecordingPlayer, {
      props: { dialogId: '2026-11-23_12-00-00_a1b2c3', file: 'test.opus' },
      global: { plugins: [i18n, desktop.pinia] },
    })

    const playBtn = wrapper.find('button')
    expect(playBtn.attributes('disabled')).toBeDefined()
    expect(playBtn.attributes('aria-label')).toBe(
      i18n.global.t('history.playRecordingWhileCapturing')
    )
  })

  it('applies native duration, seek and speed controls to the audio element', async () => {
    desktop.backend.handle(
      'dialog_recording_stream_url',
      () =>
        'http://127.0.0.1:12345/tyco-call-recording/token/recording/id/call.opus'
    )

    const wrapper = mount(DialogRecordingPlayer, {
      props: { dialogId: '2026-11-23_12-00-00_a1b2c3', file: 'call.opus' },
      global: { plugins: [i18n, desktop.pinia] },
    })

    const playBtn = wrapper.find('button')
    await playBtn.trigger('click')
    await flushPromises()

    await vi.waitFor(() => {
      expect(wrapper.find('audio').exists()).toBe(true)
    })
    const audio = wrapper.get<HTMLAudioElement>('audio')
    const seek = wrapper.get<HTMLInputElement>('.history-player-seek')
    expect(seek.element.disabled).toBe(true)
    Object.defineProperty(audio.element, 'duration', { value: 120 })
    await audio.trigger('loadedmetadata')
    expect(seek.element.max).toBe('120')
    expect(seek.element.disabled).toBe(false)
    await seek.setValue('75')
    expect(audio.element.currentTime).toBe(75)
    expect(wrapper.get('.history-player-time').text()).toContain('1:15 / 2:00')
    const options = wrapper
      .findAll('.history-player-speed .option-label')
      .map((option) => option.text())
    expect(options).toEqual(['1×', '1.5×', '2×'])
    await wrapper
      .findAll<HTMLInputElement>('.history-player-speed input[type=radio]')
      .at(-1)!
      .setValue(true)
    expect(audio.element.playbackRate).toBe(2)
    await audio.trigger('error')
    expect(wrapper.text()).toContain(
      i18n.global.t('history.recordingUnplayable')
    )
    vi.spyOn(audio.element, 'pause').mockImplementation(() => undefined)
    vi.spyOn(audio.element, 'load').mockImplementation(() => undefined)
    wrapper.unmount()
  })
})
