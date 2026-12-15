import { ActivationMode } from '@tyco/shared'

import { expect, test } from './support/fixtures'
import { installQuickWindow } from './support/quick-window'
import { installVoice } from './support/voice'

test.use({ windowLabel: 'quick', startMode: ActivationMode.LISTEN })

test('shows a live system audio transcript and releases the capture on close', async ({
  page,
  desktop,
}) => {
  installQuickWindow(desktop)
  const voice = installVoice(desktop)
  await page.goto('/')
  await voice.partial('Speech from the player')
  await expect(
    page.getByText('Speech from the player', { exact: true })
  ).toBeVisible()
  await page.locator('.listen-bar-close').click()
  await expect
    .poll(() => desktop.callsOf('stop_voice_capture'))
    .toContainEqual({ sessionId: 7 })
})
