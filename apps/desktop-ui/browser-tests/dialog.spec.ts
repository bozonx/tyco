import { expect, test } from './support/fixtures'
import { installLlm } from './support/llm'
import { installVoice } from './support/voice'

test('keeps the two sides of a dialog and restores the transcript from history', async ({
  page,
  desktop,
}) => {
  desktop.userConfig.isInDevelopment = true
  desktop.userConfig.dialog.isEnabled = true
  desktop.userConfig.dialog.source = 'microphoneAndSystem'
  desktop.userConfig.dialog.isHeadphonesNoticeAcknowledged = true
  desktop.userConfig.dialog.translationTargetLanguage = 'es'
  desktop.userConfig.dialog.remoteLanguage = 'en-US'
  const llm = installLlm(desktop)
  const voice = installVoice(desktop, 2)
  await page.goto('/')
  const openDialog = () =>
    page
      .getByRole('banner')
      .getByRole('button', { name: 'Dialog', exact: true })
      .click()
  await openDialog()
  await page.getByRole('button', { name: 'Listen', exact: true }).click()
  const transcript = page.getByRole('log', { name: 'Dialog transcript' })
  await voice.final('Question from the microphone', 0)
  await voice.final('Answer from the player', 1)
  await expect(
    transcript.getByText('Question from the microphone')
  ).toBeVisible()
  await expect(transcript.getByText('Answer from the player')).toBeVisible()
  await llm.answer('Respuesta del reproductor')
  await expect(transcript.getByText('Respuesta del reproductor')).toBeVisible()
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await voice.confirmStop()
  await expect
    .poll(() =>
      desktop.dialogs[0]?.segments.map(({ side, text }) => ({ side, text }))
    )
    .toEqual(
      expect.arrayContaining([
        { side: 'me', text: 'Question from the microphone' },
        { side: 'remote', text: 'Answer from the player' },
      ])
    )
  const saved = desktop.dialogs[0]!
  desktop.userConfig.dialog.isHistoryOpen = true
  await page.reload()
  await openDialog()
  await page.locator('.dialog-history-drawer .dialog-item-title').click()
  await expect
    .poll(() => desktop.callsOf('get_dialog'))
    .toContainEqual({ id: saved.id })
  await expect(transcript.getByText('Respuesta del reproductor')).toBeVisible()
})
