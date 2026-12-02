import { browserStorage } from '../ui/browser-storage'
import {
  applyAppearanceToDocument,
  onSystemAppearanceChange,
  readStoredAppearance,
  readSystemAppearance,
  writeStoredAppearance,
} from './document-appearance'
import type { ThemeRuntime } from './theme-controller'

export const browserThemeRuntime: ThemeRuntime = {
  getStoredAppearance: () => readStoredAppearance(browserStorage()),
  setStoredAppearance: (settings) => {
    writeStoredAppearance(browserStorage(), settings)
  },
  getSystemAppearance: readSystemAppearance,
  onSystemAppearanceChange,
  applyAppearance: (appearance) => {
    applyAppearanceToDocument(document.documentElement, appearance)
  },
}
