import type { EditorHistoryOperation } from '@tyco/shared'

/**
 * The editor history operation a text is kept under before the operation
 * `operationId` rewrites it; none for an operation that does not rewrite it.
 */
export function historyOperationOf(
  operationId: string
): EditorHistoryOperation | undefined {
  switch (operationId) {
    case 'core.translate':
      return 'translation'
    case 'core.correct':
      return 'correction'
    case 'core.styling':
      return 'styling'
    case 'core.transformation':
      return 'transformation'
    case 'core.aiTask':
    case 'core.profileTask':
      return 'aiTask'
    default:
      return undefined
  }
}
