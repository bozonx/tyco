/**
 * The subtitles window of the dialog. It renders what the main window publishes
 * and nothing else, so it loads neither the stores nor the router.
 */
import { DEFAULT_APPEARANCE, resolveAppearance } from '@tyco/shared/appearance'
import { createApp } from 'vue'

import './assets/main.css'
import SubtitlesOverlay from './components/dialog/SubtitlesOverlay.vue'
import { registerOfflineIcons } from './lib/icons'
import { clientLogger } from './lib/logger'
import {
  applyAppearanceToDocument,
  readStoredAppearance,
  readSystemAppearance,
} from './lib/theme/document-appearance'
import { installButtonMouseFocusPolicy } from './lib/ui/focus'
import { browserStorage } from './lib/ui/browser-storage'

registerOfflineIcons()

const syncAppearance = () => {
  const settings = readStoredAppearance(browserStorage()) ?? DEFAULT_APPEARANCE
  applyAppearanceToDocument(
    document.documentElement,
    resolveAppearance(settings, readSystemAppearance())
  )
}

window.addEventListener('storage', syncAppearance)
window
  .matchMedia?.('(prefers-color-scheme: dark)')
  .addEventListener?.('change', syncAppearance)

const app = createApp(SubtitlesOverlay)
clientLogger.setupGlobalHandlers(app)
installButtonMouseFocusPolicy()
app.mount('#app')
