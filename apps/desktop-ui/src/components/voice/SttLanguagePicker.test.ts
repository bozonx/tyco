import { DEFAULT_USER_CONFIG } from '@tyco/shared'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { i18n } from '../../lib/i18n'
import { useDesktopStore } from '../../stores/desktop'
import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import SttLanguagePicker from './SttLanguagePicker.vue'

const BILLING_MODELS = [
  { id: 'deepgram/nova-3', protocol: 'deepgram' as const, name: 'Nova 3' },
  {
    id: 'google/gemini-3.5-transcribe-live',
    protocol: 'google' as const,
    name: 'Gemini Live',
  },
]

describe('SttLanguagePicker', () => {
  let desktop: TestDesktop

  afterEach(() => desktop?.dispose())

  it('renders only when the active billing STT protocol is deepgram', async () => {
    desktop = await loadFakeDesktop({
      userConfig: {
        ...DEFAULT_USER_CONFIG,
        stt: {
          ...DEFAULT_USER_CONFIG.stt,
          provider: 'billing',
          providers: {
            ...DEFAULT_USER_CONFIG.stt.providers,
            billing: {
              modelId: 'google/gemini-3.5-transcribe-live',
              language: 'auto',
              models: BILLING_MODELS,
            },
          },
        },
      },
    })
    const wrapper = mount(SttLanguagePicker, {
      global: { plugins: [i18n, desktop.pinia] },
    })
    expect(wrapper.find('button').exists()).toBe(false)

    useDesktopStore().desktopState.userConfig.stt.provider = 'sherpaOnnx'
    await flushPromises()
    expect(wrapper.find('button').exists()).toBe(false)

    const stt = useDesktopStore().desktopState.userConfig.stt
    stt.provider = 'billing'
    stt.providers.billing.modelId = 'deepgram/nova-3'
    await flushPromises()
    expect(wrapper.find('button').exists()).toBe(true)
    wrapper.unmount()
  })

  it('persists selected language into userConfig.stt.providers.billing.language and emits change', async () => {
    desktop = await loadFakeDesktop({
      userConfig: {
        ...DEFAULT_USER_CONFIG,
        stt: {
          ...DEFAULT_USER_CONFIG.stt,
          provider: 'billing',
          providers: {
            ...DEFAULT_USER_CONFIG.stt.providers,
            billing: {
              modelId: 'deepgram/nova-3',
              language: 'auto',
              models: BILLING_MODELS,
            },
          },
        },
      },
    })
    const wrapper = mount(SttLanguagePicker, {
      global: { plugins: [i18n, desktop.pinia] },
      attachTo: document.body,
    })

    await wrapper.find('button.dropdown-trigger').trigger('click')
    await flushPromises()

    const ruLabel = i18n.global.t('language.ru-RU')
    const items = Array.from(
      document.body.querySelectorAll('[role="menuitem"]')
    )
    const ruButton = items.find((el) => el.textContent?.includes(ruLabel)) as
      HTMLButtonElement | undefined
    expect(ruButton).toBeDefined()
    ruButton!.click()
    await flushPromises()

    expect(desktop.backend.userConfig.stt.providers.billing.language).toBe(
      'ru-RU'
    )
    expect(wrapper.emitted('change')).toEqual([['ru-RU']])
    expect(wrapper.find('button.dropdown-trigger').text()).toContain('RU')
    wrapper.unmount()
  })

  it('opens Transcription settings tab from the menu footer item', async () => {
    desktop = await loadFakeDesktop({
      userConfig: {
        ...DEFAULT_USER_CONFIG,
        stt: {
          ...DEFAULT_USER_CONFIG.stt,
          provider: 'billing',
          providers: {
            ...DEFAULT_USER_CONFIG.stt.providers,
            billing: {
              modelId: 'deepgram/nova-3',
              language: 'auto',
              models: BILLING_MODELS,
            },
          },
        },
      },
    })
    const activateMode = vi.fn()
    desktop.backend.handle('activate_mode', activateMode)

    const wrapper = mount(SttLanguagePicker, {
      global: { plugins: [i18n, desktop.pinia] },
      attachTo: document.body,
    })

    await wrapper.find('button.dropdown-trigger').trigger('click')
    await flushPromises()

    const settingsLabel = i18n.global.t('stt.openSettings')
    const items = Array.from(
      document.body.querySelectorAll('[role="menuitem"]')
    )
    const settingsBtn = items.find((el) =>
      el.textContent?.includes(settingsLabel)
    ) as HTMLButtonElement | undefined
    expect(settingsBtn).toBeDefined()
    settingsBtn!.click()
    await flushPromises()

    expect(activateMode).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'config', settingsTab: 'stt' })
    )
    wrapper.unmount()
  })

  it('stays open while speaking and warns that a change starts over', async () => {
    desktop = await loadFakeDesktop({
      userConfig: {
        ...DEFAULT_USER_CONFIG,
        stt: {
          ...DEFAULT_USER_CONFIG.stt,
          provider: 'billing',
          providers: {
            ...DEFAULT_USER_CONFIG.stt.providers,
            billing: {
              modelId: 'deepgram/nova-3',
              language: 'auto',
              models: BILLING_MODELS,
            },
          },
        },
      },
    })
    const wrapper = mount(SttLanguagePicker, {
      props: { hasText: true },
      global: { plugins: [i18n, desktop.pinia] },
      attachTo: document.body,
    })

    const trigger = wrapper.get('button.dropdown-trigger')
    expect(trigger.attributes('disabled')).toBeUndefined()
    await trigger.trigger('click')
    await flushPromises()

    const items = Array.from(
      document.body.querySelectorAll('[role="menuitem"]')
    )
    expect(items[0]?.textContent).toContain(
      i18n.global.t('stt.languageRestartsRecording')
    )
    wrapper.unmount()
  })

  it('keeps the computer sound language apart from the own language', async () => {
    desktop = await loadFakeDesktop({
      userConfig: {
        ...DEFAULT_USER_CONFIG,
        stt: {
          ...DEFAULT_USER_CONFIG.stt,
          provider: 'billing',
          providers: {
            ...DEFAULT_USER_CONFIG.stt.providers,
            billing: {
              modelId: 'deepgram/nova-3',
              language: 'ru-RU',
              models: BILLING_MODELS,
            },
          },
        },
      },
    })
    const wrapper = mount(SttLanguagePicker, {
      props: { target: 'computer' },
      global: { plugins: [i18n, desktop.pinia] },
      attachTo: document.body,
    })

    await wrapper.find('button.dropdown-trigger').trigger('click')
    await flushPromises()
    const deLabel = i18n.global.t('language.de-DE')
    const deButton = Array.from(
      document.body.querySelectorAll('[role="menuitem"]')
    ).find((el) => el.textContent?.includes(deLabel)) as
      HTMLButtonElement | undefined
    deButton!.click()
    await flushPromises()

    expect(desktop.backend.userConfig.stt.listenLanguage).toBe('de-DE')
    expect(desktop.backend.userConfig.stt.providers.billing.language).toBe(
      'ru-RU'
    )
    wrapper.unmount()
  })
})
