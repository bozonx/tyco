import { SUPPORTED_PLUGIN_LOCALES } from '@tyco/plugin-sdk'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useRoute } from 'vue-router'
import {
  CONFIG_VERSION,
  DEFAULT_USER_CONFIG,
  type UserConfig,
} from '@tyco/shared'
import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import { appNavigation } from '../../navigation'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import { useSettingsSessionStore } from '../../stores/settings-session'
import SettingsMainActionsTab from './SettingsMainActionsTab.vue'
import Settings from './Settings.vue'

const settingsMocks = vi.hoisted(() => ({
  query: {} as Record<string, string>,
}))

vi.mock(import('vue-router'), async (importOriginal) => {
  const { reactive } = await import('vue')
  const route = reactive({
    query: settingsMocks.query,
    params: {},
    path: '/',
    fullPath: '/',
    name: undefined,
    hash: '',
    matched: [],
    meta: {},
    redirectedFrom: undefined,
  })
  return { ...(await importOriginal()), useRoute: () => route }
})

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: { name?: string }) =>
      params?.name ? `${key}: ${params.name}` : key,
  }),
}))

vi.mock('../../composables/use-toast', () => ({
  default: () => ({ toastText: vi.fn() }),
}))

vi.mock('../../stores/action-menu', () => ({
  useActionMenuStore: () => ({
    resolveMainActions: (actions: any) => actions ?? [],
    getRegisteredActions: () => [],
  }),
}))

vi.mock('../../stores/secrets', () => ({
  useSecretsStore: () => ({ refreshSecrets: vi.fn(), secrets: {} }),
}))

vi.mock('../../stores/history', () => ({
  useHistoryStore: () => ({ clearChats: vi.fn() }),
}))

vi.mock('../../stores/theme', () => ({ useThemeStore: () => ({}) }))

vi.mock('../../stores/plugin-runtime', () => ({
  usePluginRuntimeStore: () => ({
    pluginRuntimeStates: {},
    pluginFactories: [
      () => ({
        id: 'PluginA',
        name: 'PluginA',
        version: '1.0.0',
        apiVersion: 2,
        capabilities: [],
        defaultLocale: 'en-US',
        locales: Object.fromEntries(
          SUPPORTED_PLUGIN_LOCALES.map((locale) => [locale, {}])
        ),
        labelKey: 'plugin.a.label',
        defaultConfig: { fields: [] },
        init: vi.fn(),
      }),
      () => ({
        id: 'PluginB',
        name: 'PluginB',
        version: '1.0.0',
        apiVersion: 2,
        capabilities: [],
        defaultLocale: 'en-US',
        locales: Object.fromEntries(
          SUPPORTED_PLUGIN_LOCALES.map((locale) => [locale, {}])
        ),
        label: 'Plugin B',
        defaultConfig: { fields: [] },
        init: vi.fn(),
      }),
    ],
    reloadPlugins: vi.fn(),
    refreshInstalledPlugins: vi.fn(async () => {}),
  }),
}))

async function selectTab(wrapper: VueWrapper, label: string) {
  await wrapper.get(`.navigation-item[aria-label="${label}"]`).trigger('click')
}

const testConfig = (patch: Partial<UserConfig> = {}): UserConfig => ({
  ...structuredClone(DEFAULT_USER_CONFIG),
  isInDevelopment: true,
  plugins: {
    PluginA: { isEnabled: true, settings: {} },
    PluginB: { isEnabled: false, settings: {} },
  },
  ...patch,
})

describe('Settings.vue', () => {
  let desktop: TestDesktop

  // the settings draft is taken from the config the window has loaded
  const loadConfig = async (patch: Partial<UserConfig> = {}) => {
    desktop?.dispose()
    desktop = await loadFakeDesktop({ userConfig: testConfig(patch) })
    desktop.backend.handle('get_storage_info', () => ({
      locations: [
        { kinds: ['device'], path: '/test/device' },
        { kinds: ['state', 'cache', 'logs'], path: '/test/local' },
      ],
      userData: {
        path: '/test/data',
        defaultPath: '/test/data',
        isDefault: true,
        status: 'connected',
        isWritableByOthers: false,
        deviceId: 'test-device',
        platform: 'linux',
      },
    }))
  }

  beforeEach(async () => {
    await loadConfig()
    localStorage.clear()
    delete useRoute().query.tab
    delete useRoute().query.section
    delete useRoute().query.file
  })

  afterEach(() => desktop.dispose())
  it('falls back from unknown routes and reacts to query changes', async () => {
    useRoute().query.tab = 'unknown'
    const wrapper = mount(Settings, {
      global: { stubs: { NavigationList: false, SettingsChatTab: true } },
    })
    expect(wrapper.get('.navigation-item.is-active').text()).toBe(
      'settings.actionWindowNavTab'
    )
    useRoute().query.tab = 'chat'
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.navigation-item.is-active').text()).toBe(
      'settings.chat'
    )
    useRoute().query.tab = 'plugin:missing'
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.navigation-item.is-active').text()).toBe(
      'settings.actionWindowNavTab'
    )
    wrapper.unmount()
  })

  it('remembers the tab within the settings session', async () => {
    localStorage.setItem('tyco:settings-tab', 'chat')
    localStorage.setItem('tyco:settings-workspace', 'old-workspace')
    const first = mount(Settings, {
      global: { stubs: { NavigationList: false, SettingsChatTab: true } },
    })
    expect(first.get('.navigation-item.is-active').text()).toBe(
      'settings.actionWindowNavTab'
    )
    useRoute().query.tab = 'chat'
    await first.vm.$nextTick()
    first.unmount()
    delete useRoute().query.tab

    const second = mount(Settings, {
      global: { stubs: { NavigationList: false, SettingsChatTab: true } },
    })
    expect(second.get('.navigation-item.is-active').text()).toBe(
      'settings.chat'
    )
    expect(localStorage.getItem('tyco:settings-tab')).toBeNull()
    expect(localStorage.getItem('tyco:settings-workspace')).toBeNull()
    second.unmount()
  })

  it('disables settings written by a newer version', async () => {
    await loadConfig({ configVersion: CONFIG_VERSION + 1 })
    const wrapper = mount(Settings, {
      global: { stubs: { NavigationList: false, Button: true } },
    })
    expect(wrapper.get('fieldset').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[role="alert"]').text()).toContain(
      'settings.configNewerWarning'
    )
    wrapper.unmount()
  })

  it('shows persistent save status and recovery actions', async () => {
    const wrapper = mount(Settings, {
      global: {
        stubs: {
          NavigationList: false,
          Button: { template: '<button><slot /></button>' },
        },
      },
    })
    // the live region is always there, and says nothing while saves succeed
    expect(wrapper.get('[role="status"]').text()).toBe('')
    const session = useSettingsSessionStore()
    session.isSaving = true
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[role="status"]').text()).toBe('')
    session.isSaving = false
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[role="status"]').text()).toBe('')
    session.saveError = 'Unavailable'
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[role="status"]').text()).toContain('Unavailable')
    expect(wrapper.get('[role="status"]').text()).toContain(
      'settings.saveRetry'
    )
    session.conflicts = ['llm.models[a].name', 'llm.tasks', 'unknownSection']
    await wrapper.vm.$nextTick()
    const status = wrapper.get('[role="status"]').text()
    expect(status).toContain('settings.saveKeepLocal')
    expect(status).toContain('settings.saveUseTheirs')
    // a conflict names the tab of the setting, once, not its config path
    expect(status).not.toContain('llm.models')
    wrapper.unmount()
  })

  it('discards tab-local drafts when reloading settings', async () => {
    const wrapper = mount(Settings, {
      global: {
        stubs: {
          NavigationList: false,
          SettingsLlmTab: {
            data: () => ({ keyDraft: '' }),
            template: '<input class="key-draft" v-model="keyDraft" />',
          },
        },
      },
    })
    await selectTab(wrapper, 'settings.llmTab')
    await wrapper.get('.key-draft').setValue('unfinished key')
    await useSettingsSessionStore().reload()
    await wrapper.vm.$nextTick()
    expect((wrapper.get('.key-draft').element as HTMLInputElement).value).toBe(
      ''
    )
    wrapper.unmount()
  })

  it('renders a navigation list per group under its heading', () => {
    const wrapper = mount(Settings, {
      global: {
        stubs: {
          NavigationList: {
            props: ['items'],
            template: `
              <div class="tabs-stub">
                <button v-for="tab in items" :key="tab.id" :data-key="tab.id">
                  {{ tab.name }}
                </button>
              </div>
            `,
          },
        },
      },
    })

    expect(
      wrapper.findAll('.settings-nav-title').map((node) => node.text())
    ).toEqual(['settings.actionsCategory', 'nav.settings'])
    expect(
      wrapper.findAll('.settings-nav-category').map((node) => node.text())
    ).toEqual([
      'settings.aiCategory',
      'settings.automationCategory',
      'settings.pluginsTab',
    ])
    expect(
      wrapper
        .findAll('.tabs-stub')
        .map((list) =>
          list.findAll('button').map((btn) => btn.attributes('data-key'))
        )
    ).toEqual([
      [
        'main-actions',
        'transformations',
        'styling',
        'chat-prompts',
        'languages',
        'favorites',
      ],
      [
        'ai-profiles',
        'llm',
        'stt',
        'chat',
        'translations',
        'dialog',
        'correction',
      ],
      ['commands', 'variables', 'tools'],
      ['general', 'global-actions', 'editor', 'history', 'accessibility'],
      ['plugins', 'plugin:PluginA', 'plugin:PluginB'],
    ])
  })

  it('places hotkeys tab in primary tabs right after general tab', () => {
    const wrapper = mount(Settings, {
      global: {
        stubs: {
          NavigationList: {
            props: ['items'],
            template: `
              <div class="tabs-stub">
                <button v-for="tab in items" :key="tab.id" :data-key="tab.id">
                  {{ tab.name }}
                </button>
              </div>
            `,
          },
        },
      },
    })

    const tabKeys = wrapper
      .findAll('.tabs-stub button')
      .map((btn) => btn.attributes('data-key'))

    const generalIdx = tabKeys.indexOf('general')
    const hotkeysIdx = tabKeys.indexOf('global-actions')

    expect(generalIdx).toBeGreaterThan(-1)
    expect(hotkeysIdx).toBeGreaterThan(-1)
    expect(hotkeysIdx).toBe(generalIdx + 1)
  })

  it('hides editor tab and rejects editor route outside development mode', async () => {
    await loadConfig({ isInDevelopment: false })
    useRoute().query.tab = 'editor'
    const wrapper = mount(Settings, {
      global: {
        stubs: {
          NavigationList: {
            props: ['items'],
            template: `
              <div class="tabs-stub">
                <button v-for="tab in items" :key="tab.id" :data-key="tab.id">
                  {{ tab.name }}
                </button>
              </div>
            `,
          },
        },
      },
    })

    const tabKeys = wrapper
      .findAll('.tabs-stub button')
      .map((btn) => btn.attributes('data-key'))

    expect(tabKeys).not.toContain('editor')
    expect(wrapper.find('.settings-page-title').exists()).toBe(false)
    expect(wrapper.findComponent(SettingsMainActionsTab).exists()).toBe(true)
  })

  it('renders the chat and correction pages from their navigation items', async () => {
    const wrapper = mount(Settings, {
      global: {
        stubs: {
          NavigationList: false,
          SettingsChatTab: { template: '<div class="chat-tab-stub" />' },
          SettingsCorrectionTab: {
            template: '<div class="correction-tab-stub" />',
          },
        },
      },
    })

    await selectTab(wrapper, 'settings.chat')
    expect(wrapper.find('.chat-tab-stub').exists()).toBe(true)
    await selectTab(wrapper, 'settings.correctionTab')
    expect(wrapper.find('.correction-tab-stub').exists()).toBe(true)
  })

  it('includes hotkeys tab in primary tabs with settings.hotkeysTab text', () => {
    const wrapper = mount(Settings, {
      global: {
        stubs: {
          NavigationList: {
            props: ['items'],
            template: `
              <div class="tabs-stub">
                <button v-for="tab in items" :key="tab.id" :data-key="tab.id">
                  {{ tab.name }}
                </button>
              </div>
            `,
          },
        },
      },
    })

    const hotkeysTab = wrapper.find(
      '.tabs-stub button[data-key="global-actions"]'
    )
    expect(hotkeysTab.exists()).toBe(true)
    expect(hotkeysTab.text()).toBe('settings.hotkeysTab')
  })

  it('renders contrast and motion as FieldSelect controls in accessibility tab', async () => {
    const wrapper = mount(Settings, {
      global: {
        stubs: {
          NavigationList: false,
          SettingsSection: {
            props: ['title'],
            template:
              '<section class="settings-section-stub"><slot /></section>',
          },
          FieldRow: {
            props: ['label'],
            template:
              '<div class="field-row-stub" :data-label="label"><slot /></div>',
          },
          FieldSelect: {
            props: ['modelValue', 'options'],
            template:
              '<select class="field-select-stub" :data-val="modelValue" />',
          },
        },
      },
    })

    // Switch to accessibility tab
    await selectTab(wrapper, 'settings.sectionAccessibility')

    const contrastRow = wrapper.find('[data-label="settings.contrast"]')
    const motionRow = wrapper.find('[data-label="settings.motion"]')

    expect(contrastRow.find('.field-select-stub').exists()).toBe(true)
    expect(motionRow.find('.field-select-stub').exists()).toBe(true)
  })

  it('lists each plugin with a status only when it is disabled', () => {
    const wrapper = mount(Settings, {
      global: { stubs: { NavigationList: false } },
    })

    const pluginItems = wrapper
      .findAll('.navigation-item')
      .filter((item) => /plugin\.a\.label|Plugin B/.test(item.text()))
    expect(pluginItems).toHaveLength(2)
    expect(pluginItems[0].find('.navigation-status').exists()).toBe(false)
    expect(pluginItems[1].text()).toContain('settings.pluginStatusOff')
    expect(
      wrapper
        .findAll('.navigation-item')
        .some((item) => item.text() === 'settings.allPluginsTab')
    ).toBe(true)
  })

  it('opens a plugin from its navigation item and returns to all plugins', async () => {
    const wrapper = mount(Settings, {
      global: {
        stubs: {
          NavigationList: false,
          SettingsPluginDetailTab: {
            props: ['plugin'],
            template:
              '<div class="plugin-detail-stub">{{ plugin.pluginId }}</div>',
          },
        },
      },
    })
    const item = (text: string) =>
      wrapper.findAll('.navigation-item').find((node) => node.text() === text)!

    expect(wrapper.find('.settings-page-title').exists()).toBe(false)

    await item('plugin.a.label').trigger('click')
    expect(wrapper.get('.plugin-detail-stub').text()).toBe('PluginA')
    expect(wrapper.get('.settings-page-title').text()).toBe('plugin.a.label')
    expect(wrapper.get('.navigation-item.is-active').text()).toBe(
      'plugin.a.label'
    )

    await item('settings.allPluginsTab').trigger('click')
    expect(wrapper.get('.navigation-item.is-active').text()).toBe(
      'settings.allPluginsTab'
    )
    expect(wrapper.find('.plugin-detail-stub').exists()).toBe(false)
    expect(wrapper.find('.settings-page-title').exists()).toBe(false)
  })

  it('remounts SettingsPluginDetailTab with pluginId key when switching plugins', async () => {
    const wrapper = mount(Settings, {
      global: { stubs: { NavigationList: false } },
    })

    await selectTab(wrapper, 'plugin.a.label')

    const detailCardA = wrapper.find('[data-plugin="PluginA"]')
    expect(detailCardA.exists()).toBe(true)
    expect(detailCardA.classes()).not.toContain('is-disabled')

    await selectTab(wrapper, 'Plugin B')

    const detailCardB = wrapper.find('[data-plugin="PluginB"]')
    expect(detailCardB.exists()).toBe(true)
    expect(detailCardB.classes()).toContain('is-disabled')
  })

  it('renders a row per storage root when storage info is loaded', async () => {
    useRoute().query.tab = 'general'
    const wrapper = mount(Settings, {
      global: { stubs: { NavigationList: false } },
    })
    await wrapper.vm.$nextTick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()
    await wrapper.get('.storage-summary').trigger('click')

    const storageItems = wrapper.findAll('.storage-item')
    expect(storageItems).toHaveLength(2)

    const labels = storageItems.map((item) =>
      item.find('.storage-item-label').text()
    )
    expect(labels).toEqual([
      'settings.storageDevice',
      'settings.storageState · settings.storageCache · settings.storageLogs',
    ])
    expect(storageItems[1].find('.path-display-text').text()).toBe(
      '/test/local'
    )

    const copyBtn = storageItems[0].get(
      '.path-display-actions .path-display-copy-btn'
    )
    expect(copyBtn.attributes('aria-label')).toBe('settings.storageCopyPath')
    const openBtn = storageItems[0].get(
      '.path-display-actions .path-display-open-btn'
    )
    expect(openBtn.attributes('aria-label')).toBe('settings.storageOpenFolder')
    expect(openBtn.attributes('title')).toBe('settings.storageOpenFolder')
  })

  it('renders stt provider and llm formatting sections in stt tab', async () => {
    const wrapper = mount(Settings, {
      global: {
        stubs: {
          NavigationList: false,
          SettingsSection: {
            props: ['title'],
            template:
              '<section class="settings-section-stub" :data-title="title"><slot /></section>',
          },
          FieldRow: {
            props: ['label'],
            template:
              '<div class="field-row-stub" :data-label="label"><slot /></div>',
          },
          FieldSelect: true,
          FieldInput: true,
          FieldSwitch: true,
          FieldTextArea: true,
          Button: true,
        },
      },
    })

    await selectTab(wrapper, 'settings.sttNavTab')

    const sections = wrapper.findAll('.settings-section-stub')
    expect(sections).toHaveLength(2)
    expect(sections[0].attributes('data-title')).toBe('settings.sttTab')
    expect(sections[1].attributes('data-title')).toBe(
      'settings.sttDictationSection'
    )
    expect(
      sections[1].find('[data-label="settings.voiceTextCorrection"]').exists()
    ).toBe(true)
  })

  it('shows the external badge in the project page heading', async () => {
    desktop.backend.handle('list_ai_projects', () => [
      {
        id: 'external',
        name: 'External',
        isExternal: true,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'internal',
        name: 'Internal',
        isExternal: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    await useAiProfilesStore().loadAll()
    useRoute().query.tab = 'ai-project:external'
    const wrapper = mount(Settings, {
      global: { stubs: { SettingsProjectDetailTab: true } },
    })

    const heading = wrapper.get('h1')
    expect(heading.get('span').text()).toBe(
      'settings.projectPageTitle: External'
    )
    expect(heading.get('.ui-badge').text()).toBe(
      'settings.projectBadgeExternal'
    )

    useRoute().query.tab = 'ai-project:internal'
    await wrapper.vm.$nextTick()
    expect(heading.text()).toBe('settings.projectPageTitle: Internal')
    expect(heading.find('.ui-badge').exists()).toBe(false)
  })

  it('renders a heading for new profile and new project subpages', () => {
    useRoute().query.tab = 'ai-profile:new'
    const wrapper = mount(Settings, {
      global: {
        stubs: { NavigationList: false, SettingsProfileDetailTab: true },
      },
    })

    expect(wrapper.get('.settings-page-title').text()).toBe(
      'settings.newProfile'
    )
  })

  it('opens a profile on the place the address asks for, once', async () => {
    const clearFocus = vi
      .spyOn(appNavigation, 'clearConfigFocus')
      .mockResolvedValue()
    Object.assign(useRoute().query, {
      tab: 'ai-profile:new',
      section: 'memory',
      file: 'core.md',
    })
    const wrapper = mount(Settings, {
      global: { stubs: { SettingsProfileDetailTab: true } },
    })
    const detail = () =>
      wrapper.findComponent({ name: 'SettingsProfileDetailTab' })

    expect(detail().props('memoryFocus')).toEqual({
      section: 'memory',
      file: 'core.md',
    })
    expect(clearFocus).toHaveBeenCalledTimes(1)

    useRoute().query.tab = 'general'
    await flushPromises()
    useRoute().query.tab = 'ai-profile:new'
    delete useRoute().query.section
    delete useRoute().query.file
    await flushPromises()
    expect(detail().props('memoryFocus')).toBeUndefined()
    clearFocus.mockRestore()
  })
})
