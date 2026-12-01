import { ref } from 'vue'

export type ChatSidebarSection = 'chats' | 'projects' | 'memory'

export function createChatLayoutModel() {
  const isSidebarOpen = ref(true)
  const sidebarSection = ref<ChatSidebarSection>('chats')

  function openSidebar() {
    isSidebarOpen.value = true
  }

  function closeSidebar() {
    isSidebarOpen.value = false
  }

  return { isSidebarOpen, sidebarSection, openSidebar, closeSidebar }
}
