import { DEFAULT_USER_CONFIG } from '@tyco/shared'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { useDialogStore } from '../../stores/dialog'
import { i18n } from '../../lib/i18n'
import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import DialogLanguageRoute from './DialogLanguageRoute.vue'

const BILLING_MODELS = [
  { id: 'deepgram/nova-3', protocol: 'deepgram' as const, name: 'Nova 3' },
  {
    id: 'google/gemini-3.5-transcribe-live',
    protocol: 'google' as const,
    name: 'Gemini Live',
  },
]

describe('DialogLanguageRoute.vue', () => {
  let desktop: TestDesktop
  let container: HTMLDivElement

  beforeEach(async () => {
    container = document.createElement('div')
    document.body.appendChild(container)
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
              language: 'ru',
              models: BILLING_MODELS,
            },
          },
        },
        dialog: {
          ...DEFAULT_USER_CONFIG.dialog,
          isEnabled: true,
          ownLanguage: '',
        },
      },
    })
  })

  afterEach(() => {
    desktop.dispose()
    document.body.innerHTML = ''
  })

  it('renders trigger button and opens language panel without model indication', async () => {
    const wrapper = mount(DialogLanguageRoute, {
      global: { plugins: [i18n] },
      attachTo: container,
    })

    const button = wrapper.find('button.dialog-route-trigger')
    expect(button.exists()).toBe(true)

    await button.trigger('click')

    const panel = document.body.querySelector('.dialog-route-panel')
    expect(panel).not.toBeNull()

    // Model indication must not be present
    expect(document.body.querySelector('.dialog-route-model')).toBeNull()

    const ownLanguageSelect =
      panel!.querySelectorAll<HTMLButtonElement>('[role="combobox"]')
    expect([...ownLanguageSelect].at(-1)?.textContent).toContain('Russian')

    wrapper.unmount()
  })

  it('locks every language picker and ignores language writes during capture', async () => {
    const wrapper = mount(DialogLanguageRoute, {
      global: { plugins: [i18n, desktop.pinia] },
      attachTo: container,
    })
    const dialog = useDialogStore()
    await wrapper.find('button.dialog-route-trigger').trigger('click')
    const pickers = () => [
      ...document.body.querySelectorAll<HTMLButtonElement>(
        '.dialog-route-panel [role="combobox"]'
      ),
    ]
    expect(pickers()).toHaveLength(3)
    expect(pickers().every((picker) => !picker.disabled)).toBe(true)
    for (const status of ['starting', 'running', 'stopping'] as const) {
      dialog.status = status
      await wrapper.vm.$nextTick()
      expect(pickers().every((picker) => picker.disabled)).toBe(true)
      await dialog.updateConfig({
        translationTargetLanguage: 'fr',
        remoteLanguage: 'fr',
        ownLanguage: 'fr',
      })
      expect(desktop.backend.callsOf('save_user_config')).toHaveLength(0)
    }
    dialog.status = 'idle'
    await wrapper.vm.$nextTick()
    expect(pickers().every((picker) => !picker.disabled)).toBe(true)
    await dialog.updateConfig({ translationTargetLanguage: 'fr' })
    expect(desktop.backend.userConfig.dialog.translationTargetLanguage).toBe(
      'fr'
    )
    wrapper.unmount()
  })

  it('displays Auto when STT language is not set or multi', async () => {
    desktop.setUserConfig({
      stt: {
        ...desktop.backend.userConfig.stt,
        providers: {
          ...desktop.backend.userConfig.stt.providers,
          billing: {
            ...desktop.backend.userConfig.stt.providers.billing,
            language: 'multi',
          },
        },
      },
    })

    const wrapper = mount(DialogLanguageRoute, {
      global: { plugins: [i18n] },
      attachTo: container,
    })

    await wrapper.find('button.dialog-route-trigger').trigger('click')

    const panel = document.body.querySelector('.dialog-route-panel')
    const ownLanguageSelect =
      panel!.querySelectorAll<HTMLButtonElement>('[role="combobox"]')
    expect([...ownLanguageSelect].at(-1)?.textContent).toContain('Auto')

    wrapper.unmount()
  })

  it('renders show translation only checkbox and toggles it', async () => {
    desktop.setUserConfig({
      dialog: {
        ...desktop.backend.userConfig.dialog,
        translationTargetLanguage: 'ru-RU',
        isTranslationOnly: false,
      },
    })

    const wrapper = mount(DialogLanguageRoute, {
      global: { plugins: [i18n] },
      attachTo: container,
    })

    expect(wrapper.find('button.dialog-route-trigger').text()).toContain(
      'AUTO → RU / RU'
    )

    await wrapper.find('button.dialog-route-trigger').trigger('click')

    const checkbox = document.body.querySelector(
      '.dialog-route-panel input[type="checkbox"]'
    ) as HTMLInputElement | null
    expect(checkbox).not.toBeNull()
    expect(checkbox?.checked).toBe(false)
    expect(checkbox?.disabled).toBe(false)

    checkbox?.click()

    expect(desktop.backend.userConfig.dialog.isTranslationOnly).toBe(true)

    wrapper.unmount()
  })

  it('hides own language and formats trigger without own language when Gemini Live is used', async () => {
    desktop.setUserConfig({
      stt: {
        ...desktop.backend.userConfig.stt,
        provider: 'billing',
        providers: {
          ...desktop.backend.userConfig.stt.providers,
          billing: {
            ...desktop.backend.userConfig.stt.providers.billing,
            modelId: 'google/gemini-3.5-transcribe-live',
          },
        },
      },
      dialog: {
        ...desktop.backend.userConfig.dialog,
        translationTargetLanguage: 'ru-RU',
      },
    })

    const wrapper = mount(DialogLanguageRoute, {
      global: { plugins: [i18n] },
      attachTo: container,
    })

    expect(wrapper.find('button.dialog-route-trigger').text()).toContain(
      'AUTO → RU'
    )

    await wrapper.find('button.dialog-route-trigger').trigger('click')

    const panel = document.body.querySelector('.dialog-route-panel')
    expect(panel?.textContent).not.toContain(
      i18n.global.t('dialog.ownLanguage')
    )

    wrapper.unmount()
  })
})
