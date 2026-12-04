<template>
  <MenuModals />
  <p
    v-if="settingsShutdown.isClosing.value"
    role="status"
    class="shutdown-status"
  >
    {{ t('settings.shutdownSaving') }}
  </p>
  <template v-if="isQuickWindow">
    <QuickOverlay />
  </template>
  <UserDataMissingScreen v-else-if="isUserDataMissing" />
  <template v-else>
    <div class="layout" :inert="settingsShutdown.isClosing.value">
      <NavPanel v-if="navPanelStore.navPanelState.panelVisible" />
      <div class="main">
        <RouterView />
      </div>
    </div>
  </template>
  <ToastContainer />
  <ImageViewerDialog
    :open="imageViewer.isOpen"
    :src="imageViewer.src"
    :alt="imageViewer.alt"
    :light-surface="imageViewer.lightSurface"
    @close="imageViewer.close()"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'

import NavPanel from './components/app/NavPanel.vue'
import UserDataMissingScreen from './components/app/UserDataMissingScreen.vue'
import ImageViewerDialog from './components/common/ImageViewerDialog.vue'
import ToastContainer from './components/common/ToastContainer.vue'
import MenuModals from './components/menu/MenuModals.vue'
import QuickOverlay from './components/quick/QuickOverlay.vue'
import { useAppRuntime } from './composables/use-app-runtime'
import { useDesktopStore } from './stores/desktop'
import { useImageViewerStore } from './stores/image-viewer'
import { useVoiceSignalsStore } from './stores/voice-signals'

const { settingsShutdown, t, isQuickWindow, navPanelStore } = useAppRuntime()
const desktop = useDesktopStore()
const imageViewer = useImageViewerStore()
// a Push-to-Talk release can come before the voice input that it ends mounts
if (isQuickWindow) useVoiceSignalsStore()
/** The data folder is not there or not set up yet: nothing else can work */
const isUserDataMissing = computed(
  () =>
    desktop.userData.status === 'notConnected' ||
    desktop.userData.status === 'notInitialized'
)
</script>

<style scoped>
.shutdown-status {
  position: fixed;
  inset: 0 0 auto;
  z-index: var(--z-overlay);
  padding: var(--space-md);
  background: var(--app-surface-raised);
  text-align: center;
}
.layout {
  height: 100dvh;
  width: 100dvw;
  display: flex;
  flex-direction: column;
  background-color: var(--color-base-100);
}
.main {
  flex: 1 1 0%;
  min-height: 0; /* Allow flex descendants to shrink. */
  min-width: 0;
  display: flex;
  flex-direction: column;
  position: relative;
}
</style>
