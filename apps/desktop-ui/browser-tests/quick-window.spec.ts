import { ActivationMode, DESKTOP_EVENTS, variableSecretId } from '@tyco/shared'

import { createCommand } from '../src/lib/commands/command-config'
import { expect, test } from './support/fixtures'
import { FakeDesktop } from './support/fake-desktop'
import { installCommandRun } from './support/command-run'
import { installLlm } from './support/llm'
import { installQuickWindow } from './support/quick-window'
import { installVoice } from './support/voice'

test.use({ windowLabel: 'quick' })

test.describe('quick AI request outside development mode', () => {
  test.use({ startMode: ActivationMode.QUICK_AI_REQUEST })

  test('offers the base request and a transition to Ask AI', async ({
    page,
    desktop,
  }) => {
    desktop.userConfig.isInDevelopment = false
    installQuickWindow(desktop)
    installLlm(desktop)
    desktop.handle('list_recent_quick_request_prompts', () => [])
    await page.goto('/')

    await expect(page.getByRole('button', { name: 'Go to chat' })).toBeVisible()
    await expect(
      page
        .locator('.quick-ai-model-field')
        .filter({ has: page.locator('.quick-ai-select') })
    ).toHaveCount(0)
  })
})

test.describe('quick input', () => {
  test.use({ startMode: ActivationMode.QUICK_INPUT })

  test('corrects submitted text, saves it and inserts it into the target', async ({
    page,
    desktop,
  }) => {
    const quick = installQuickWindow(desktop)
    const llm = installLlm(desktop)
    desktop.handle('paste_into_target_and_hide', () => undefined)
    await page.goto('/')
    const input = page.getByRole('textbox', { name: 'Enter text...' })
    await input.fill('A sentense to insert.')
    await page.getByRole('button', { name: /Correct and insert/ }).click()
    await llm.answer('A sentence to insert.')
    await expect
      .poll(() => desktop.callsOf('paste_into_target_and_hide'))
      .toEqual([
        {
          activationId: desktop.snapshot().activation.activationId,
          text: 'A sentence to insert.',
        },
      ])
    await expect
      .poll(() =>
        desktop.history.some(
          (item) =>
            item.kind === 'output' && item.text === 'A sentence to insert.'
        )
      )
      .toBe(true)
    await quick.reopen()
    await expect(input).toHaveValue('')
  })

  test('protects live input during composition and applies only the current preview by keyboard', async ({
    page,
    desktop,
  }) => {
    installQuickWindow(desktop)
    desktop.userConfig.quickWindow.correctionMode = 'live'
    const llm = installLlm(desktop)
    await page.goto('/')
    const input = page.getByRole('textbox', { name: 'Enter text...' })
    const apply = page.getByRole('button', { name: 'Click to apply' })
    await page.clock.install()
    await input.evaluate((node) => {
      const field = node as HTMLTextAreaElement
      field.dispatchEvent(
        new CompositionEvent('compositionstart', { bubbles: true })
      )
      field.value = 'A partial composition.'
      field.dispatchEvent(
        new InputEvent('input', { bubbles: true, isComposing: true })
      )
    })
    await page.clock.runFor(1_000)
    await expect(apply).toHaveCount(0)
    expect(llm.requests).toHaveLength(0)
    await input.evaluate((node) => {
      const field = node as HTMLTextAreaElement
      field.value = 'A sentense.'
      field.dispatchEvent(
        new CompositionEvent('compositionend', { bubbles: true })
      )
    })
    await llm.answer('A sentence.')
    expect(llm.requests[0]?.body).toContain('A sentense.')
    await expect(apply).toBeVisible()
    await input.fill('A sentense. Extra words.')
    await expect(apply).toHaveCount(0)
    await llm.answer('A sentence. Extra words.', 1)
    await apply.focus()
    await page.keyboard.press('Enter')
    await expect(input).toHaveValue('A sentence. Extra words.')
    expect(desktop.callsOf('paste_into_target_and_hide')).toEqual([])
  })

  test('inserts the original after a live correction timeout without retrying the model', async ({
    page,
    desktop,
  }) => {
    installQuickWindow(desktop)
    desktop.userConfig.quickWindow.correctionMode = 'live'
    const llm = installLlm(desktop)
    desktop.handle('paste_into_target_and_hide', () => undefined)
    await page.goto('/')
    await page.clock.install()
    const input = page.getByRole('textbox', { name: 'Enter text...' })
    await input.fill('A sentense to keep.')
    await page.clock.runFor(1_000)
    await expect.poll(() => llm.requests.length).toBe(1)
    await page.clock.runFor(15_000)
    const insertOriginal = page.getByRole('button', {
      name: 'Insert original text',
    })
    await insertOriginal.focus()
    await page.keyboard.press('Enter')
    await expect
      .poll(() => desktop.callsOf('paste_into_target_and_hide'))
      .toEqual([
        {
          activationId: desktop.snapshot().activation.activationId,
          text: 'A sentense to keep.',
        },
      ])
    expect(llm.requests).toHaveLength(1)
  })

  test('opens a diff instead of inserting a correction that removes a negation', async ({
    page,
    desktop,
  }) => {
    installQuickWindow(desktop)
    const llm = installLlm(desktop)
    desktop.handle('paste_into_target_and_hide', () => undefined)
    await page.goto('/')
    await page
      .getByRole('textbox', { name: 'Enter text...' })
      .fill('Do not delete the backup.')
    await page.getByRole('button', { name: /Correct and insert/ }).click()
    await llm.answer('Delete the backup.')
    await expect(
      page.getByText('Review the correction before inserting it')
    ).toBeVisible()
    await expect(
      page.getByRole('textbox', { name: 'Enter text...' })
    ).toBeHidden()
    expect(desktop.callsOf('paste_into_target_and_hide')).toEqual([])
  })

  test('keeps a discarded draft only in the history', async ({
    page,
    desktop,
  }) => {
    const quick = installQuickWindow(desktop)
    await page.goto('/')
    const input = page.getByRole('textbox', { name: 'Enter text...' })
    await input.fill('A discarded draft')
    await page.keyboard.press('Escape')
    await expect
      .poll(() => desktop.callsOf('hide_window').length)
      .toBeGreaterThan(0)
    await expect
      .poll(() =>
        desktop.history.some(
          (item) => item.kind === 'draft' && item.text === 'A discarded draft'
        )
      )
      .toBe(true)
    await quick.reopen()
    await expect(input).toHaveValue('')
    await input.focus()
    // no recall of earlier input: the history is its only store
    await page.keyboard.press('ArrowUp')
    await expect(input).toHaveValue('')
  })

  test('keeps quick input open after focus loss and a new activation', async ({
    page,
    desktop,
  }) => {
    const quick = installQuickWindow(desktop)
    await page.goto('/')
    const input = page.getByRole('textbox', { name: 'Enter text...' })
    await input.fill('Keep the dismissed draft')
    await desktop.setWindowFocus(false)
    await expect
      .poll(() => desktop.callsOf('hide_quick_window_on_blur'))
      .toEqual([])
    await quick.reopen()
    await expect(input).toHaveValue('Keep the dismissed draft')
  })
})

test.describe('action menu', () => {
  test.use({ startMode: ActivationMode.SELECTION_ACTIONS })

  for (const isLateCapture of [false, true]) {
    test(`shows selected context in voice commands (${isLateCapture ? 'late' : 'ready'} capture)`, async ({
      page,
      desktop,
    }) => {
      installQuickWindow(desktop)
      const voice = installVoice(desktop)
      const selectedText = 'Selected context for voice commands'
      desktop.activation.selectedText = isLateCapture ? null : selectedText
      await page.goto('/')
      await page.getByRole('button', { name: /Voice commands/ }).click()
      await voice.partial('Ask in chat explain this')
      if (isLateCapture) {
        const state = desktop.snapshot()
        await desktop.emit(DESKTOP_EVENTS.STATE_CHANGED, {
          ...state,
          revision: state.revision + 1,
          activation: { ...state.activation, selectedText },
        })
      }
      const preview = page.getByRole('textbox', { name: 'Edit text' })
      await expect(preview).toHaveValue(selectedText)
      await expect(preview).toBeVisible()
      const box = await preview.boundingBox()
      expect(box!.height).toBeGreaterThan(40)
      await page.keyboard.press('Escape')
    })
  }

  for (const review of [false, true]) {
    test(`runs recognized speech ${review ? 'after review' : 'after final recognition'}`, async ({
      page,
      desktop,
    }) => {
      installQuickWindow(desktop)
      const voice = installVoice(desktop)
      desktop.userConfig.commands = [
        {
          id: 'voice-note',
          name: 'Voice note',
          description: '',
          operationId: 'script',
          operationConfig: { command: 'printf %s {{TEXT}}' },
          phrases: ['take a note'],
          isEnabled: true,
          isVoiceEnabled: true,
          isLlmArgumentParsingEnabled: false,
          outputAction: 'showMenu',
          isOutputLogged: false,
          isAvailableExternally: false,
        },
      ]
      desktop.handle('log_command_run', () => undefined)
      desktop.handle('execute_script_action', () => ({
        success: true,
        detached: false,
        exitCode: 0,
        stdout: 'Saved the voice note',
        stderr: '',
      }))
      await page.goto('/')
      await page.getByRole('button', { name: /Voice commands/ }).click()
      await voice.partial('take a note draft')
      const run = page.getByRole('button', { name: /^Run\b/ })
      await expect(run).toBeEnabled()
      await desktop.emit(
        DESKTOP_EVENTS.VOICE_FINISH,
        desktop.snapshot().activation.activationId + 1
      )
      expect(desktop.callsOf('stop_voice_capture')).toHaveLength(0)
      expect(desktop.callsOf('execute_script_action')).toHaveLength(0)
      await (
        review ? page.getByRole('button', { name: /Edit text/ }) : run
      ).click()
      expect(desktop.callsOf('execute_script_action')).toHaveLength(0)
      await voice.finish('take a note final words')
      if (review) {
        await expect(
          page.getByRole('textbox', { name: 'your text' })
        ).toHaveValue('final words')
        expect(desktop.callsOf('execute_script_action')).toHaveLength(0)
        await page.getByRole('textbox', { name: 'your text' }).press('Enter')
      }
      await expect(
        page.getByRole('textbox', { name: 'Modified', exact: true })
      ).toHaveValue('Saved the voice note')
      expect(desktop.callsOf('execute_script_action')).toEqual([
        {
          request: expect.objectContaining({
            commandId: 'voice-note',
            text: 'final words',
          }),
        },
      ])
    })
  }

  test('translates the selected text into the spoken language', async ({
    page,
    desktop,
  }) => {
    installQuickWindow(desktop)
    const voice = installVoice(desktop)
    const llm = installLlm(desktop)
    desktop.userConfig.translation = {
      ...desktop.userConfig.translation,
      provider: 'llm',
      qualityGate: 'off',
      isVoiceCommandEnabled: true,
    }
    desktop.activation.selectedText = 'The window is open.'
    desktop.handle('log_command_run', () => undefined)
    await page.goto('/')
    await page.getByRole('button', { name: /Voice commands/ }).click()
    await voice.partial('translate to German')
    const run = page.getByRole('button', { name: /^Run\b/ })
    await expect(run).toBeEnabled()
    expect(llm.requests).toHaveLength(0)
    await run.click()
    await voice.finish('translate to German')
    await llm.answer('Das Fenster ist offen.')
    const messages = JSON.stringify(JSON.parse(llm.requests[0]!.body).messages)
    expect(messages).toContain('German')
    expect(messages).toContain('The window is open.')
    expect(llm.requests).toHaveLength(1)
    await expect(
      page.getByRole('textbox', { name: 'Modified', exact: true })
    ).toHaveValue('Das Fenster ist offen.')
  })

  test('passes only secret references and markers across webhook IPC', async ({
    page,
    desktop,
  }) => {
    installQuickWindow(desktop)
    installCommandRun(desktop)
    const secretId = variableSecretId('token')
    desktop.userConfig.variables = [
      { id: 'token', name: 'TOKEN', isSecret: true },
    ]
    desktop.handle('get_secret_statuses', () => ({
      [secretId]: { available: true, origins: [] },
    }))
    desktop.userConfig.commands = [
      {
        ...createCommand('webhook', 'secret-webhook'),
        name: 'Secret webhook',
        operationConfig: {
          method: 'POST',
          url: 'https://hooks.invalid/{{var:TOKEN}}',
          headers: { Authorization: 'Bearer {{var:TOKEN}}' },
          payloadTemplate: '{"token":"{{var:TOKEN}}"}',
        },
        outputAction: 'showMenu',
      },
    ]
    desktop.userConfig.actionPages[0]!.slots.q = {
      type: 'command',
      commandId: 'secret-webhook',
    }
    desktop.handle('log_command_run', () => undefined)
    desktop.handle('acknowledge_fetch_chunk', () => undefined)
    desktop.handle('start_fetch', async ({ request, onEvent }) => {
      const urlMarker = request.urlSecrets?.[0]?.marker
      const bodyMarker = request.bodySecrets?.[0]?.marker
      expect(urlMarker).toMatch(/^tyco-secret-marker-/)
      expect(bodyMarker).toMatch(/^tyco-secret-marker-/)
      expect(request.urlSecrets).toEqual([
        { marker: urlMarker, secretId, isJson: false },
      ])
      expect(request.bodySecrets).toEqual([
        { marker: bodyMarker, secretId, isJson: true },
      ])
      expect(request.url).toBe(`https://hooks.invalid/${urlMarker}`)
      expect(request.headers).toContainEqual([
        'authorization',
        `Bearer tyco-secret:${secretId}`,
      ])
      expect(Buffer.from(request.body ?? '', 'base64').toString()).toBe(
        JSON.stringify({ token: bodyMarker })
      )
      await desktop.sendChannel(onEvent, {
        type: 'head',
        status: 200,
        statusText: 'OK',
        headers: [],
      })
      await desktop.sendChannel(
        onEvent,
        new TextEncoder().encode('Webhook accepted')
      )
      await desktop.sendChannel(onEvent, { type: 'end' })
      return 1
    })
    await page.goto('/')
    await page.getByRole('button', { name: /Secret webhook/ }).click()
    await expect.poll(() => desktop.callsOf('start_fetch')).toHaveLength(1)
    await expect
      .poll(() => desktop.callsOf('finish_external_job'))
      .toContainEqual(
        expect.objectContaining({
          completion: expect.objectContaining({ success: true }),
        })
      )
  })

  test('runs a command from the action menu and shows its result', async ({
    page,
    desktop,
  }) => {
    installQuickWindow(desktop)
    installCommandRun(desktop)
    desktop.userConfig.commands = [
      {
        id: 'browser-command',
        name: 'Browser command',
        description: '',
        operationId: 'script',
        operationConfig: { command: 'printf browser', workingDirectory: '' },
        phrases: [],
        isEnabled: true,
        isVoiceEnabled: false,
        isLlmArgumentParsingEnabled: false,
        outputAction: 'showMenu',
        isOutputLogged: false,
        isAvailableExternally: false,
      },
    ]
    desktop.userConfig.actionPages[0]!.slots.q = {
      type: 'command',
      commandId: 'browser-command',
    }
    desktop.handle('log_command_run', () => undefined)
    desktop.handle('execute_script_action', () => ({
      success: true,
      detached: false,
      exitCode: 0,
      stdout: 'Browser command result',
      stderr: '',
    }))
    await page.goto('/')
    await page.getByRole('button', { name: /Browser command/ }).click()
    await expect(
      page.getByText('Browser command result', { exact: true })
    ).toBeVisible()
    await expect
      .poll(() => desktop.callsOf('execute_script_action').length)
      .toBe(1)
  })
})

test.describe('command configuration', () => {
  test.use({ windowLabel: 'main', startMode: ActivationMode.EDITOR })

  test('runs an AI command with one allowed tool step and returns its answer', async ({
    page,
    desktop,
  }) => {
    const script = {
      ...createCommand('script', 'allowed-script'),
      name: 'Allowed script',
      description: 'Prints the selected text',
      operationConfig: { command: 'printf %s {{TEXT}}' },
    }
    const prompt = 'Run the allowed script once and summarize the result.'
    desktop.userConfig.commands = [
      {
        ...createCommand('core.aiTask', 'browser-ai'),
        name: 'Browser AI command',
        operationConfig: { prompt: 'Initial instructions' },
        outputAction: 'showMenu',
      },
      script,
      { ...script, id: 'blocked-script', name: 'Blocked script' },
    ]
    desktop.userConfig.actionPages[0]!.slots.q = {
      type: 'command',
      commandId: 'browser-ai',
    }
    await page.goto('/')
    await page
      .getByRole('banner')
      .getByRole('button', { name: 'Settings' })
      .click()
    await page.getByRole('button', { name: 'Commands', exact: true }).click()
    await page.getByText('Browser AI command', { exact: true }).click()
    await page
      .getByPlaceholder(
        'E.g. Find the date and time in the text and add the event to my calendar'
      )
      .fill(prompt)
    await page.getByRole('button', { name: 'Add tool', exact: true }).click()
    await page
      .getByRole('dialog', { name: 'Add tool' })
      .getByText('Allowed script', { exact: true })
      .click()
    await expect
      .poll(() => desktop.userConfig.commands[0]?.operationConfig)
      .toMatchObject({ prompt, tools: [{ toolName: script.id }] })

    const launcherDesktop = new FakeDesktop({
      mode: ActivationMode.SELECTION_ACTIONS,
      userConfig: desktop.userConfig,
    })
    launcherDesktop.activation.selectedText = 'Selected text for AI'
    installQuickWindow(launcherDesktop)
    installCommandRun(launcherDesktop)
    const llm = installLlm(launcherDesktop)
    launcherDesktop.userConfig.llm.models[0]!.canUseTools = true
    launcherDesktop.userConfig.llm.maxToolSteps = 1
    const launcher = await page.context().newPage()
    await launcherDesktop.attach(launcher, 'quick')
    launcherDesktop.handle('log_command_run', () => undefined)
    launcherDesktop.handle('execute_script_action', () => ({
      success: true,
      detached: false,
      exitCode: 0,
      stdout: 'Tool output',
      stderr: '',
    }))
    await launcher.goto('/')
    await launcher.getByRole('button', { name: /Browser AI command/ }).click()
    await llm.start()

    const first = JSON.parse(llm.requests[0]!.body)
    expect(JSON.stringify(first.messages)).toContain(prompt)
    expect(first.tools).toHaveLength(1)
    await llm.toolCall(first.tools[0].function.name, { text: 'tool input' })
    await llm.start(1)

    const final = JSON.parse(llm.requests[1]!.body)
    expect(final.tools ?? []).toEqual([])
    expect(final.messages).toContainEqual(
      expect.objectContaining({ role: 'tool', tool_call_id: 'browser-call' })
    )
    expect(launcherDesktop.callsOf('execute_script_action')).toEqual([
      {
        request: expect.objectContaining({
          commandId: script.id,
          text: 'tool input',
        }),
      },
    ])
    await llm.chunk('The AI command is done.', 1)
    await llm.finish(1)
    await expect(
      launcher.getByText('The AI command is done.', { exact: true })
    ).toBeVisible()
  })

  test('creates a command, assigns an action slot and executes it', async ({
    page,
    desktop,
  }) => {
    installQuickWindow(desktop)
    delete desktop.userConfig.actionPages[0]?.slots.q
    desktop.handle('log_command_run', () => undefined)
    desktop.handle('execute_script_action', () => ({
      success: true,
      detached: false,
      exitCode: 0,
      stdout: 'Configured command result',
      stderr: '',
    }))
    await page.goto('/')
    await page
      .getByRole('banner')
      .getByRole('button', { name: 'Settings' })
      .click()
    await page.getByRole('button', { name: 'Commands', exact: true }).click()
    await page
      .getByRole('button', { name: 'Create a command', exact: true })
      .click()
    const createModal = page.locator('.create-command-modal')
    await createModal.getByRole('button', { name: /Script \/ Command/ }).click()
    const command = page.locator('.command-card').last()
    await command
      .getByRole('textbox', { name: 'Name', exact: true })
      .fill('Configured command')
    await command
      .getByRole('textbox', { name: 'Command', exact: true })
      .fill('printf configured')
    await command.getByRole('button', { name: /^Advanced/ }).click()
    await command.getByRole('combobox', { name: 'Action', exact: true }).click()
    await page.getByRole('option', { name: 'Show result', exact: true }).click()
    await page
      .getByRole('button', { name: 'Actions window', exact: true })
      .click()
    const slot = page.locator('.shortcut-slot').first()
    await slot.getByRole('button', { name: 'Add', exact: true }).click()
    await expect
      .poll(() =>
        desktop.userConfig.commands.some(
          (item) => item.name === 'Configured command'
        )
      )
      .toBe(true)
    const commandId = desktop.userConfig.commands.find(
      (item) => item.name === 'Configured command'
    )!.id
    await slot.getByRole('combobox').click()
    await page
      .getByRole('option', { name: 'Configured command', exact: true })
      .click()
    await expect
      .poll(() => desktop.userConfig.actionPages[0]?.slots.q)
      .toEqual({ type: 'command', commandId })
    const launcherDesktop = new FakeDesktop({
      mode: ActivationMode.SELECTION_ACTIONS,
      userConfig: desktop.userConfig,
    })
    installQuickWindow(launcherDesktop)
    installCommandRun(launcherDesktop)
    launcherDesktop.handle('log_command_run', () => undefined)
    launcherDesktop.handle('execute_script_action', () => ({
      success: true,
      detached: false,
      exitCode: 0,
      stdout: 'Configured command result',
      stderr: '',
    }))
    const launcher = await page.context().newPage()
    await launcherDesktop.attach(launcher, 'quick')
    await launcher.goto('/')
    await launcher.getByRole('button', { name: /Configured command/ }).click()
    await expect(
      launcher.getByText('Configured command result', { exact: true })
    ).toBeVisible()
    expect(launcherDesktop.callsOf('execute_script_action')).toEqual([
      { request: expect.objectContaining({ commandId, captureOutput: true }) },
    ])
    expect([...launcherDesktop.unhandledCommands]).toEqual([])
    expect(
      launcherDesktop
        .callsOf('log_client_message')
        .filter(({ level }) => level === 'error')
    ).toEqual([])
  })
})

for (const mode of [ActivationMode.VOICE, ActivationMode.LISTEN]) {
  test.describe(`collapsed ${mode} recording`, () => {
    test.use({ startMode: mode, viewport: { width: 520, height: 260 } })

    test('keeps the latest words visible on a single line', async ({
      page,
      desktop,
    }) => {
      installQuickWindow(desktop)
      const voice = installVoice(desktop)
      await page.goto('/')
      await voice.partial('One two three four five')
      await page.getByRole('button', { name: 'Collapse recording bar' }).click()

      const preview = page.locator('.compact-transcript')
      await expect(preview).toBeVisible()
      await expect(preview).toHaveText('three four five')
      await voice.partial('One two three four five six')
      await expect(preview).toHaveText('four five six')
      await expect(preview).toHaveCSS('white-space', 'nowrap')
      const close = page.locator('.voice-bar-close, .listen-bar-close')
      await expect(close).toBeInViewport()
      await page.getByRole('button', { name: 'Expand recording bar' }).click()
      await expect(preview).toHaveCount(0)
    })
  })
}
