import type { UserConfig } from '@tyco/shared'

export function isDialogAvailable(
  config: Pick<UserConfig, 'isInDevelopment' | 'dialog'>
): boolean {
  return Boolean(config.isInDevelopment && config.dialog.isEnabled)
}
