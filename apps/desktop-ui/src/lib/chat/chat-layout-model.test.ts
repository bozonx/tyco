import { describe, expect, it } from 'vitest'

import { createChatLayoutModel } from './chat-layout-model'

describe('createChatLayoutModel', () => {
  it('starts with the sidebar open and toggles open/closed state', () => {
    const model = createChatLayoutModel()
    expect(model.isSidebarOpen.value).toBe(true)

    model.closeSidebar()
    expect(model.isSidebarOpen.value).toBe(false)

    model.openSidebar()
    expect(model.isSidebarOpen.value).toBe(true)
  })

  it('starts on the chats sidebar section and preserves updates', () => {
    const model = createChatLayoutModel()
    expect(model.sidebarSection.value).toBe('chats')

    model.sidebarSection.value = 'projects'
    expect(model.sidebarSection.value).toBe('projects')

    model.sidebarSection.value = 'memory'
    expect(model.sidebarSection.value).toBe('memory')
  })
})
