import { shallowMount } from '@vue/test-utils'
import { DEFAULT_USER_CONFIG } from '@tyco/shared'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import { useDialogStatusStore } from '../../stores/dialog-status'
import { HOVER_CARD_OPEN_DELAY_MS } from '../../composables/use-hover-card'
import NavPanel from './NavPanel.vue'

const mocks = vi.hoisted(() => ({
  currentRoute: {
    value: { path: '/chat', query: {} as Record<string, string> },
  },
  appNavigation: {
    isCurrent: vi.fn((path: string) => path === '/chat'),
    currentProfileId: vi.fn<() => string | null>(() => null),
    goToChat: vi.fn(),
    goToProfileChat: vi.fn(),
    goToConfig: vi.fn(),
    goToProfileMemory: vi.fn(),
    goToHistory: vi.fn(),
  },
  editorNavigation: { toEditor: vi.fn() },
  chatStore: { openLastOrNewChat: vi.fn() },
  profileChatStore: { openLastOrNewChat: vi.fn() },
  useProfileChatStore: vi.fn(),
  navPanelStore: {
    navPanelState: { onEscape: null, escapeButtonLabelKey: '' },
  },
  menuModalsStore: { closeAll: vi.fn() },
  aiProfilesStore: {
    profiles: [] as { id: string; name: string; memoryMode?: 'auto' }[],
    // the tabs in their own order; the store orders them
    get profileTabs() {
      return this.profiles
    },
    projects: [],
    workspaces: [{ workspaceId: 'work', name: 'Work' }],
    isLoaded: true,
    loadAll: vi.fn(),
    moveProfileTab: vi.fn(async () => true),
  },
}))

vi.mock('vue-router', () => ({ useRoute: () => mocks.currentRoute.value }))

vi.mock('../../composables/use-editor-navigation', () => ({
  useEditorNavigation: () => mocks.editorNavigation,
}))

vi.mock('../../composables/use-i18n', async () => {
  const { ref } = await import('vue')
  const locale = ref('en-US')
  return { useI18n: () => ({ t: (key: string) => key, locale }) }
})

vi.mock('../../navigation', () => ({ appNavigation: mocks.appNavigation }))

vi.mock('../../stores/chat', () => ({
  useChatStore: () => mocks.chatStore,
  useProfileChatStore: (id: string) => {
    mocks.useProfileChatStore(id)
    return mocks.profileChatStore
  },
}))

vi.mock('../../stores/nav-panel', () => ({
  useNavPanelStore: () => mocks.navPanelStore,
}))

vi.mock('../../stores/menu-modals', () => ({
  useMenuModalsStore: () => mocks.menuModalsStore,
}))

vi.mock('../../stores/ai-profiles', () => ({
  useAiProfilesStore: () => mocks.aiProfilesStore,
}))

describe('NavPanel.vue', () => {
  let desktop: TestDesktop

  afterEach(() => desktop.dispose())

  beforeEach(async () => {
    vi.clearAllMocks()
    desktop = await loadFakeDesktop()
    desktop.setUserConfig({
      isInDevelopment: true,
      dialog: { ...DEFAULT_USER_CONFIG.dialog, isEnabled: true },
    })
    mocks.currentRoute.value = { path: '/chat', query: {} }
    mocks.aiProfilesStore.profiles = []
    mocks.appNavigation.isCurrent.mockImplementation(
      (path: string) => path === '/chat'
    )
  })

  it('hides profile tabs outside development mode', () => {
    desktop.setUserConfig({ isInDevelopment: false })
    mocks.aiProfilesStore.profiles = [{ id: 'writer', name: 'Writer' }]
    const wrapper = shallowMount(NavPanel)
    expect(wrapper.find('.profile-tab').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('nav.aiChat')
    expect(wrapper.find('[label="nav.history"]').exists()).toBe(true)
  })

  it('renders editor and ask AI tabs', () => {
    const wrapper = shallowMount(NavPanel)
    expect(wrapper.text()).toContain('nav.editor')
    expect(wrapper.text()).toContain('nav.aiChat')
  })

  it('hides the dialog tab while the dialog mode is off', async () => {
    desktop.setUserConfig({
      dialog: { ...DEFAULT_USER_CONFIG.dialog, isEnabled: false },
    })
    await nextTick()
    const wrapper = shallowMount(NavPanel)
    expect(wrapper.text()).not.toContain('nav.dialog')

    desktop.setUserConfig({
      dialog: { ...DEFAULT_USER_CONFIG.dialog, isEnabled: true },
    })
    await nextTick()
    expect(wrapper.text()).toContain('nav.dialog')
  })

  it('marks the dialog tab while a dialog runs', async () => {
    desktop.setUserConfig({
      dialog: { ...DEFAULT_USER_CONFIG.dialog, isEnabled: true },
    })
    await nextTick()
    const wrapper = shallowMount(NavPanel)
    expect(wrapper.find('.dialog-recording').exists()).toBe(false)

    useDialogStatusStore().isActive = true
    await nextTick()
    expect(wrapper.find('.dialog-recording').exists()).toBe(true)
  })

  it('renders divider and profile tabs when profiles are provided', async () => {
    mocks.aiProfilesStore.profiles = [
      { id: 'writer', name: 'Writer' },
      { id: 'coder', name: 'Coder' },
    ]
    const wrapper = shallowMount(NavPanel)

    expect(wrapper.find('.topbar-divider').exists()).toBe(true)
    const tabs = wrapper.findAll('.profile-tab')
    expect(tabs.length).toBe(2)
    expect(tabs[0].text()).toContain('Writer')
    expect(tabs[1].text()).toContain('Coder')
  })

  it('marks base chat as active when no profile query is present', () => {
    mocks.appNavigation.currentProfileId.mockReturnValue(null)
    mocks.aiProfilesStore.profiles = [{ id: 'writer', name: 'Writer' }]
    const wrapper = shallowMount(NavPanel)

    const buttons = wrapper.findAll('.topbar-tab')
    // Editor, Dialog, Ask AI, then Writer
    expect(buttons[2].classes()).toContain('is-active')
    expect(buttons[3].classes()).not.toContain('is-active')
  })

  it('marks profile tab as active when query profile matches', () => {
    mocks.appNavigation.currentProfileId.mockReturnValue('writer')
    mocks.aiProfilesStore.profiles = [{ id: 'writer', name: 'Writer' }]
    const wrapper = shallowMount(NavPanel)

    const buttons = wrapper.findAll('.topbar-tab')
    expect(buttons[2].classes()).not.toContain('is-active')
    expect(buttons[3].classes()).toContain('is-active')
  })

  it('navigates to profile chat when profile tab is clicked', async () => {
    mocks.aiProfilesStore.profiles = [{ id: 'writer', name: 'Writer' }]
    const wrapper = shallowMount(NavPanel)

    const profileTab = wrapper.find('.profile-tab')
    await profileTab.trigger('click')

    expect(mocks.menuModalsStore.closeAll).toHaveBeenCalled()
    expect(mocks.useProfileChatStore).toHaveBeenCalledWith('writer')
    expect(mocks.profileChatStore.openLastOrNewChat).toHaveBeenCalled()
    expect(mocks.chatStore.openLastOrNewChat).not.toHaveBeenCalled()
  })

  it('opens the "Ask AI" chat from a profile chat', async () => {
    mocks.appNavigation.currentProfileId.mockReturnValue('writer')
    mocks.aiProfilesStore.profiles = [{ id: 'writer', name: 'Writer' }]
    const wrapper = shallowMount(NavPanel)

    await wrapper.findAll('.topbar-tab')[2].trigger('click')

    expect(mocks.chatStore.openLastOrNewChat).toHaveBeenCalled()
    expect(mocks.profileChatStore.openLastOrNewChat).not.toHaveBeenCalled()
  })

  it('handles wheel scroll horizontally on profiles container', async () => {
    mocks.aiProfilesStore.profiles = [{ id: 'writer', name: 'Writer' }]
    const wrapper = shallowMount(NavPanel)

    const container = wrapper.find('.profile-tabs')
    const element = container.element as HTMLElement
    element.scrollLeft = 0

    await container.trigger('wheel', { deltaY: 50, deltaX: 0 })
    expect(element.scrollLeft).toBe(50)
  })

  it('names the attached workspace of a profile on its tab', () => {
    mocks.aiProfilesStore.profiles = [
      { id: 'writer', name: 'Writer' },
      { id: 'work:coder', name: 'Coder' },
    ]
    const wrapper = shallowMount(NavPanel)

    const tabs = wrapper.findAll('.profile-tab')
    expect(tabs[0].find('.workspace-badge').exists()).toBe(false)
    expect(tabs[1].find('.workspace-badge').text()).toBe('Work')
  })

  it.each([
    ['.profile-tab', 'nav.openProfileSettings', 'ai-profile:writer'],
    ['.topbar-tab', 'nav.openEditorSettings', 'editor'],
  ])(
    'opens the settings of a tab from its menu',
    async (selector, label, settingsTab) => {
      mocks.aiProfilesStore.profiles = [{ id: 'writer', name: 'Writer' }]
      const wrapper = shallowMount(NavPanel)

      await wrapper.find(selector).trigger('contextmenu')
      const menu = wrapper.findComponent({ name: 'TabContextMenu' })
      expect(menu.props('items')[0].label).toBe(label)
      menu.vm.$emit('select', 'settings')

      expect(mocks.appNavigation.goToConfig).toHaveBeenCalledWith(settingsTab)
    }
  )

  it('opens the memory of a profile from the menu of its tab', async () => {
    mocks.aiProfilesStore.profiles = [{ id: 'writer', name: 'Writer' }]
    const wrapper = shallowMount(NavPanel)

    await wrapper.find('.profile-tab').trigger('contextmenu')
    const menu = wrapper.findComponent({ name: 'TabContextMenu' })
    expect(menu.props('items').map((item: { id: string }) => item.id)).toEqual([
      'settings',
      'memory',
    ])
    menu.vm.$emit('select', 'memory')
    expect(mocks.appNavigation.goToProfileMemory).toHaveBeenCalledWith(
      'writer',
      undefined
    )
  })

  it('has no memory in the menu of another tab', async () => {
    const wrapper = shallowMount(NavPanel)
    await wrapper.find('.topbar-tab').trigger('contextmenu')
    const menu = wrapper.findComponent({ name: 'TabContextMenu' })
    expect(menu.props('items')).toHaveLength(1)
  })

  describe('the card of a profile tab', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    async function hover(wrapper: ReturnType<typeof shallowMount>) {
      const tab = wrapper.find('.profile-tab')
      tab.element.dispatchEvent(
        new PointerEvent('pointerenter', { pointerType: 'mouse' })
      )
      await vi.advanceTimersByTimeAsync(HOVER_CARD_OPEN_DELAY_MS)
      return wrapper.findComponent({ name: 'ProfileTabCard' })
    }

    it('shows after the pointer rests on the tab and opens the memory', async () => {
      mocks.aiProfilesStore.profiles = [{ id: 'writer', name: 'Writer' }]
      const wrapper = shallowMount(NavPanel)

      const card = await hover(wrapper)
      expect(card.exists()).toBe(true)
      expect(card.props('profile')).toEqual({ id: 'writer', name: 'Writer' })

      card.vm.$emit('openMemory', 'core.md')
      await nextTick()
      expect(mocks.appNavigation.goToProfileMemory).toHaveBeenCalledWith(
        'writer',
        'core.md'
      )
      expect(wrapper.findComponent({ name: 'ProfileTabCard' }).exists()).toBe(
        false
      )
    })

    it('closes when the tab is pressed', async () => {
      mocks.aiProfilesStore.profiles = [{ id: 'writer', name: 'Writer' }]
      const wrapper = shallowMount(NavPanel)
      expect((await hover(wrapper)).exists()).toBe(true)

      await wrapper.find('.profile-tab').trigger('pointerdown')
      expect(wrapper.findComponent({ name: 'ProfileTabCard' }).exists()).toBe(
        false
      )
    })

    it('stays closed for a touch', async () => {
      mocks.aiProfilesStore.profiles = [{ id: 'writer', name: 'Writer' }]
      const wrapper = shallowMount(NavPanel)
      wrapper
        .find('.profile-tab')
        .element.dispatchEvent(
          new PointerEvent('pointerenter', { pointerType: 'touch' })
        )
      await vi.advanceTimersByTimeAsync(HOVER_CARD_OPEN_DELAY_MS)
      expect(wrapper.findComponent({ name: 'ProfileTabCard' }).exists()).toBe(
        false
      )
    })
  })
})
