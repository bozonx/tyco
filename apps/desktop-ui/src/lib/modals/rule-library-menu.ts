import type { CoreOperationId, UserConfig } from '@tyco/shared'

import type {
  SlotLibrary,
  SlotLibraryItem,
} from '../shortcut-slots/slot-library'
import type { PendingModalParams } from './menu-modal-params'

type Library = SlotLibrary<SlotLibraryItem>

/** What sets a rule library menu apart: the styles or the transformations */
export interface RuleLibraryMenuKind {
  titleKey: string
  operationId: CoreOperationId
  minTextLength: number
  pending: Omit<PendingModalParams, 'onCancel'>
  settingsTab: 'styling' | 'transformations'
  emptyKey: string
  emptyHintKey: string
  getLibrary: (config: UserConfig | undefined) => Library | undefined
  /** Forgets the rule the step was opened to run, so it runs once */
  clearStartupItem: (stepId: number) => void
}
