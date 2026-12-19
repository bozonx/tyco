import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { DEFAULT_USER_CONFIG, type UserConfig } from '@tyco/shared'
import { AUTO_LANGUAGE_VALUE } from '../../lib/locale/language'

import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import { createTestSettingsContext } from '../../test/settings-context'
import SettingsGeneralTab from './SettingsGeneralTab.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

describe('SettingsGeneralTab.vue', () => {
  let desktop: TestDesktop
  beforeEach(async () => {
    desktop = await loadFakeDesktop()
  })
  afterEach(() => desktop.dispose())

  function createConfig(overrides: Partial<UserConfig> = {}): UserConfig {
    return reactive({
      ...structuredClone(DEFAULT_USER_CONFIG),
      appearance: {
        theme: 'auto',
        contrast: 'normal',
        motion: 'auto',
        uiScalePercent: 100,
      },
      language: { ui: AUTO_LANGUAGE_VALUE },
      windowInsertion: { linux: { pasteShortcut: 'auto' } },
      ...overrides,
    }) as UserConfig
  }

  const mountTab = (userConfig: UserConfig) => {
    return mount(SettingsGeneralTab, {
      global: {
        provide: createTestSettingsContext(userConfig).provide,
        stubs: {
          TextInsertionStatus: true,
          SettingsSection: {
            props: ['title'],
            template:
              '<section class="section-stub" :data-title="title"><slot /></section>',
          },
          FieldRow: {
            props: ['label', 'info', 'hint'],
            template:
              '<div class="field-row-stub" :data-label="label" :data-hint="hint"><slot /></div>',
          },
          SegmentedControl: {
            props: ['modelValue', 'options'],
            template:
              '<div class="segmented-control-stub" :data-value="modelValue"><button v-for="opt in options" :key="opt.id" :class="\'seg-\' + opt.id" @click="$emit(\'update:modelValue\', opt.id)">{{ opt.name }}</button></div>',
          },
          Teleport: true,
          FieldInput: {
            props: ['modelValue'],
            template:
              '<input class="field-input-stub" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
          },
          StorageLocations: {
            template: '<div class="storage-locations-stub" />',
          },
          UserDataFolder: { template: '<div class="user-data-folder-stub" />' },
        },
      },
    })
  }

  it('renders interface language, appearance, window insertion, external control, and storage locations', () => {
    const config = createConfig({ isInDevelopment: true })
    const wrapper = mountTab(config)

    const sections = wrapper.findAll('.section-stub')
    expect(sections.map((section) => section.attributes('data-title'))).toEqual(
      [
        undefined,
        'settings.sectionAppearance',
        'settings.sectionMainWindow',
        'settings.sectionWindowInsertion',
        'settings.sectionExternalControl',
      ]
    )
    expect(
      sections[0]!
        .findAll('.field-row-stub')
        .map((row) => row.attributes('data-label'))
    ).toEqual(['settings.appLanguage'])
    expect(wrapper.find('.storage-locations-stub').exists()).toBe(true)
  })

  it('grants and revokes external selection access without touching commands', async () => {
    const config = createConfig({
      isInDevelopment: true,
      externalAccess: undefined,
    })
    const commands = config.commands
    const wrapper = mountTab(config)
    const selectionSwitch = wrapper.get<HTMLInputElement>(
      '[data-title="settings.sectionExternalControl"] [data-label="settings.externalSelection"] input[type="checkbox"]'
    )

    expect(selectionSwitch.element.checked).toBe(false)
    await selectionSwitch.setValue(true)
    expect(config.externalAccess).toEqual({ canAccessSelection: true })
    await selectionSwitch.setValue(false)
    expect(config.externalAccess).toEqual({ canAccessSelection: false })
    expect(config.commands).toBe(commands)
  })

  it('reveals development features and deletes the flag when unchecked', async () => {
    const config = createConfig()
    const wrapper = mountTab(config)
    expect(Object.hasOwn(config, 'isInDevelopment')).toBe(false)
    await wrapper.get('.development-features-trigger').trigger('click')
    expect(config.isInDevelopment).toBe(true)
    expect(wrapper.text()).toContain('settings.developmentFeatures')
    await wrapper
      .get('.development-features-row input[type="checkbox"]')
      .setValue(false)
    expect(Object.hasOwn(config, 'isInDevelopment')).toBe(false)
    expect(wrapper.find('.development-features-trigger').exists()).toBe(true)
  })

  it('updates theme when segmented control option is clicked', async () => {
    const config = createConfig()
    const wrapper = mountTab(config)

    const darkBtn = wrapper.find('.seg-dark')
    await darkBtn.trigger('click')

    expect(config.appearance.theme).toBe('dark')
  })

  it('updates contrast, motion, and UI scale in the appearance section', async () => {
    const config = createConfig({
      appearance: {
        theme: 'light',
        contrast: 'normal',
        motion: 'auto',
        uiScalePercent: 100,
      },
    })
    const wrapper = mountTab(config)

    const contrastRow = wrapper.get('[data-label="settings.contrast"]')
    expect(contrastRow.attributes('data-hint')).toBeUndefined()
    await contrastRow.get('[role="combobox"]').trigger('click')
    await contrastRow.findAll('[role="option"]').at(-1)!.trigger('click')
    expect(config.appearance.contrast).toBe('more')

    const motionRow = wrapper.get('[data-label="settings.motion"]')
    expect(motionRow.attributes('data-hint')).toBeUndefined()
    await motionRow.get('[role="combobox"]').trigger('click')
    await motionRow.findAll('[role="option"]').at(-1)!.trigger('click')
    expect(config.appearance.motion).toBe('reduce')

    const uiScaleRow = wrapper.get('[data-label="settings.uiScale"]')
    await uiScaleRow.get('[role="combobox"]').trigger('click')
    const scale115 = uiScaleRow
      .findAll('[role="option"]')
      .find((option) => option.text() === '115%')
    expect(scale115).toBeDefined()
    await scale115!.trigger('click')
    expect(config.appearance.uiScalePercent).toBe(115)
  })

  it('disables contrast and motion with a hint when e-ink theme is selected', () => {
    const config = createConfig({
      appearance: {
        theme: 'eInk',
        contrast: 'more',
        motion: 'reduce',
        uiScalePercent: 130,
      },
    })
    const wrapper = mountTab(config)

    const contrastRow = wrapper.get('[data-label="settings.contrast"]')
    const motionRow = wrapper.get('[data-label="settings.motion"]')
    const uiScaleRow = wrapper.get('[data-label="settings.uiScale"]')

    expect(contrastRow.attributes('data-hint')).toBe('settings.forcedByEInk')
    expect(motionRow.attributes('data-hint')).toBe('settings.forcedByEInk')
    expect(
      contrastRow.get('[role="combobox"]').attributes('disabled')
    ).toBeDefined()
    expect(
      motionRow.get('[role="combobox"]').attributes('disabled')
    ).toBeDefined()
    expect(
      uiScaleRow.get('[role="combobox"]').attributes('disabled')
    ).toBeUndefined()
  })

  it('keeps the interface language select visible for automatic and explicit choices', async () => {
    const config = createConfig({ language: { ui: AUTO_LANGUAGE_VALUE } })
    const wrapper = mountTab(config)
    const row = wrapper.get('[data-label="settings.appLanguage"]')
    const trigger = row.get('[role="combobox"]')
    expect(trigger.text()).toBe('settings.appLanguageSystem')

    await trigger.trigger('keydown', { key: 'Enter' })
    await trigger.trigger('keydown', { key: 'End' })
    await trigger.trigger('keydown', { key: 'Enter' })
    expect(config.language.ui).not.toBe(AUTO_LANGUAGE_VALUE)
    expect(trigger.attributes('aria-expanded')).toBe('false')

    await trigger.trigger('keydown', { key: 'Enter' })
    await trigger.trigger('keydown', { key: 'Home' })
    await trigger.trigger('keydown', { key: 'Enter' })
    expect(config.language.ui).toBe(AUTO_LANGUAGE_VALUE)
    expect(trigger.text()).toBe('settings.appLanguageSystem')
  })

  it('pastes automatically by default and takes a fixed combination', async () => {
    const config = createConfig()
    const wrapper = mountTab(config)
    const row = wrapper.get('[data-label="settings.pasteShortcut"]')
    const field = row.get('[role="combobox"]')
    expect(field.text()).toBe('settings.pasteShortcutAuto')

    await field.trigger('click')
    await row.findAll('[role="option"]').at(-1)!.trigger('click')
    expect(config.windowInsertion.linux.pasteShortcut).toBe('Shift+Insert')
    expect(
      wrapper.find('[data-label="settings.terminalPasteShortcut"]').exists()
    ).toBe(false)
  })

  it('opens where it was left by default and takes another start page', async () => {
    const config = createConfig({ isInDevelopment: true })
    const wrapper = mountTab(config)
    const row = wrapper.get('[data-label="settings.startPage"]')
    const field = row.get('[role="combobox"]')
    expect(field.text()).toBe('settings.startPageLast')

    await field.trigger('click')
    const options = row.findAll('[role="option"]')
    expect(options.map((option) => option.text())).toEqual([
      'settings.startPageLast',
      'nav.editor',
      'nav.aiChat',
    ])
    await options.at(-1)!.trigger('click')
    expect(config.mainWindow).toEqual({ startPage: 'chat', startProfileId: '' })
  })
})
