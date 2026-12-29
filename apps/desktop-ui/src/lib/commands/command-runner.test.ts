import { describe, expect, it, vi } from 'vitest'

import type {
  CommandConfig,
  CommandOutputAction,
  ScriptExecutionResult,
} from '@tyco/shared'

import type { ScriptAndWebhookOperationDependencies } from '../operations/script-and-webhook-operations'
import {
  testCopyOperation,
  testInsertOperation,
  testOperations,
} from '../operations/testing'
import {
  TEXT_INPUT_SCHEMA,
  type OperationDefinition,
} from '../operations/operation-types'
import { createCommand } from './command-config'
import type { InvocationRunnerDependencies } from '../invocation/invocation-runner'
import type { InvocationOptions } from '../invocation/invocation-types'
import { createCommandRunner, createCommandTransformer } from './command-runner'

const script = (
  operationConfig: Record<string, unknown> = {},
  extra: Partial<CommandConfig> = {}
): CommandConfig => ({
  ...createCommand('script', 's-1'),
  name: 'Echo',
  operationConfig: { command: 'echo {{TEXT}}', ...operationConfig },
  ...extra,
})

const webhook = (
  operationConfig: Record<string, unknown> = {},
  extra: Partial<CommandConfig> = {}
): CommandConfig => ({
  ...createCommand('webhook', 'wh-1'),
  name: 'My Webhook',
  operationConfig: {
    url: 'https://api.example.com/endpoint?q={{TEXT}}',
    ...operationConfig,
  },
  ...extra,
})

const result = (
  extra: Partial<ScriptExecutionResult> = {}
): ScriptExecutionResult => ({
  success: true,
  exitCode: 0,
  stdout: '',
  stderr: '',
  detached: false,
  ...extra,
})

function setup(
  extra: Partial<InvocationRunnerDependencies> &
    ScriptAndWebhookOperationDependencies & {
      /** What `core.copy` does: the clipboard sink runs it */
      copyText?: (text: string) => Promise<void>
      /** What `core.insert` does: the paste sink runs it */
      insertText?: (text: string) => Promise<void>
      transformTextWithLlm?: (
        prompt: string,
        text: string,
        options?: { signal?: AbortSignal }
      ) => Promise<string>
    } = {},
  tools: readonly OperationDefinition[] = []
) {
  const {
    executeScriptAction,
    cancelScriptAction,
    executeWebhook,
    newRunId,
    copyText = async () => {},
    insertText = async () => {},
    transformTextWithLlm,
    ...rest
  } = extra
  const deps = {
    operations: testOperations(
      { executeScriptAction, cancelScriptAction, executeWebhook, newRunId },
      [...tools, testCopyOperation(copyText), testInsertOperation(insertText)]
    ),
    showToast: vi.fn(),
    showError: vi.fn(),
    showText: vi.fn(),
    showResultMenu: vi.fn(),
    hideWindow: vi.fn(),
    ...(transformTextWithLlm ? { transformTextWithLlm } : {}),
    ...rest,
  }
  const runner = createCommandRunner(deps)
  return {
    deps,
    runner: {
      ...runner,
      run: (
        command: CommandConfig,
        text: string,
        options: InvocationOptions = {}
      ) => runner.run(command, text, { source: 'launcher', ...options }),
    },
  }
}

describe('script commands', () => {
  it('warns when the command is empty', async () => {
    const executeScriptAction = vi.fn()
    const { deps, runner } = setup({ executeScriptAction })
    await runner.run(script({ command: '  ' }), 'x')
    expect(deps.showToast).toHaveBeenCalledWith(
      'toast.scriptEmptyCommand',
      'warn'
    )
    expect(executeScriptAction).not.toHaveBeenCalled()
  })

  it('runs the command and closes the window', async () => {
    const executeScriptAction = vi.fn().mockResolvedValue(result())
    const { deps, runner } = setup({ executeScriptAction })
    const outcome = await runner.run(
      script({}, { isOutputLogged: true }),
      'input'
    )

    expect(outcome).toEqual({ success: true, result: undefined })

    expect(executeScriptAction).toHaveBeenCalledWith({
      commandId: 's-1',
      text: 'input',
      captureOutput: false,
      logOutput: true,
      runId: expect.any(String),
      expectedConfig: {
        command: 'echo {{TEXT}}',
        workingDirectory: '',
        isDetached: false,
      },
    })
    expect(deps.showToast).toHaveBeenCalledWith(
      'toast.scriptSuccess',
      'success'
    )
    expect(deps.hideWindow).toHaveBeenCalled()
  })

  it('gives no text to a command that takes none', async () => {
    const executeScriptAction = vi.fn().mockResolvedValue(result())
    const { runner } = setup({ executeScriptAction })
    await runner.run(script({ command: 'backup.sh' }), 'ignored')
    expect(executeScriptAction.mock.calls[0][0].text).toBe('')
  })

  it('reports a detached command as started and hands no output on', async () => {
    const executeScriptAction = vi
      .fn()
      .mockResolvedValue(result({ success: true, detached: true }))
    const { deps, runner } = setup({ executeScriptAction })
    const outcome = await runner.run(
      script({ isDetached: true }, { outputAction: 'showMenu' }),
      'input'
    )
    expect(outcome).toEqual({ success: true })
    expect(deps.showToast).toHaveBeenCalledWith(
      'toast.scriptStarted',
      'success'
    )
    expect(deps.showResultMenu).not.toHaveBeenCalled()
    expect(deps.hideWindow).toHaveBeenCalled()
  })

  it('shows why the command failed and keeps the window', async () => {
    const executeScriptAction = vi
      .fn()
      .mockResolvedValue(result({ success: false, stderr: 'bad thing' }))
    const { deps, runner } = setup({ executeScriptAction })
    const outcome = await runner.run(script(), 'input')
    expect(outcome).toEqual({ success: false, message: 'bad thing' })
    expect(deps.showError).toHaveBeenCalledWith(
      'toast.scriptFailed',
      'bad thing'
    )
    expect(deps.hideWindow).not.toHaveBeenCalled()
  })

  it('shows an error the backend returned', async () => {
    const executeScriptAction = vi
      .fn()
      .mockRejectedValue(new Error('Working directory `x` does not exist'))
    const { deps, runner } = setup({ executeScriptAction })
    await runner.run(script(), 'input')
    expect(deps.showError).toHaveBeenCalledWith(
      'toast.scriptFailed',
      'Working directory `x` does not exist'
    )
  })

  it('opens the action menu on the output', async () => {
    const executeScriptAction = vi
      .fn()
      .mockResolvedValue(result({ stdout: 'UPPER\n' }))
    const { deps, runner } = setup({ executeScriptAction })
    await runner.run(script({}, { outputAction: 'showMenu' }), 'upper')
    expect(executeScriptAction.mock.calls[0][0].captureOutput).toBe(true)
    expect(deps.showResultMenu).toHaveBeenCalledWith('UPPER', 'upper')
    expect(deps.hideWindow).not.toHaveBeenCalled()
  })

  it('warns when there is no output to show', async () => {
    const executeScriptAction = vi
      .fn()
      .mockResolvedValue(result({ stdout: '\n' }))
    const { deps, runner } = setup({ executeScriptAction })
    const outcome = await runner.run(
      script({}, { outputAction: 'showMenu' }),
      'x'
    )
    expect(outcome.success).toBe(false)
    expect(deps.showResultMenu).not.toHaveBeenCalled()
    expect(deps.showToast).toHaveBeenCalledWith(
      'toast.actionEmptyOutput',
      'warn'
    )
  })
})

describe('webhook commands', () => {
  it('warns when the url is empty', async () => {
    const { deps, runner } = setup()
    await runner.run(webhook({ url: '' }), 'x')
    expect(deps.showToast).toHaveBeenCalledWith('toast.webhookEmptyUrl', 'warn')
  })

  it('calls the webhook under the id of the command', async () => {
    const executeWebhook = vi.fn().mockResolvedValue('')
    const { deps, runner } = setup({ executeWebhook })
    await runner.run(webhook({ method: 'GET' }, { isOutputLogged: true }), 'x')
    expect(executeWebhook).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'wh-1',
        name: 'My Webhook',
        url: 'https://api.example.com/endpoint?q={{TEXT}}',
        method: 'GET',
        isOutputLogged: true,
      }),
      'x',
      expect.any(AbortSignal),
      // no selection: `{{SELECTION}}` is empty
      null
    )
    expect(deps.showToast).toHaveBeenCalledWith(
      'toast.webhookSuccess',
      'success'
    )
    expect(deps.hideWindow).toHaveBeenCalled()
  })

  it('sends no text for a webhook that takes none', async () => {
    const executeWebhook = vi.fn().mockResolvedValue('')
    const { runner } = setup({ executeWebhook })
    await runner.run(
      webhook({ url: 'https://api.example.com/endpoint' }),
      'ignored'
    )
    expect(executeWebhook.mock.calls[0][1]).toBeNull()
  })

  it('opens the action menu on the answer', async () => {
    const executeWebhook = vi.fn().mockResolvedValue('{"text":"done"}')
    const { deps, runner } = setup({ executeWebhook })
    await runner.run(webhook({}, { outputAction: 'showMenu' }), 'x')
    expect(deps.showResultMenu).toHaveBeenCalledWith('done', 'x')
  })

  it('shows why the request failed', async () => {
    const executeWebhook = vi.fn().mockRejectedValue(new Error('HTTP 404'))
    const { deps, runner } = setup({ executeWebhook })
    const outcome = await runner.run(webhook(), 'x')
    expect(outcome).toEqual({ success: false, message: 'HTTP 404' })
    expect(deps.showError).toHaveBeenCalledWith(
      'toast.webhookFailed',
      'HTTP 404'
    )
    expect(deps.hideWindow).not.toHaveBeenCalled()
  })
})

describe('commands that cannot run', () => {
  it('does not run a disabled command', async () => {
    const executeScriptAction = vi.fn()
    const { deps, runner } = setup({ executeScriptAction })
    const outcome = await runner.run(script({}, { isEnabled: false }), 'x')
    expect(outcome.success).toBe(false)
    expect(executeScriptAction).not.toHaveBeenCalled()
    expect(deps.showToast).toHaveBeenCalledWith('toast.commandDisabled', 'warn')
  })

  it('reports a tool this build does not know', async () => {
    const { deps, runner } = setup()
    await runner.run(
      script({}, { operationId: 'notes.write', name: 'Note' }),
      'x'
    )
    expect(deps.showError).toHaveBeenCalledWith(
      'toast.commandUnavailable',
      'Note'
    )
  })
})

describe('cancellation', () => {
  it('kills the script of a cancelled run and reports nothing', async () => {
    let fail: (error: Error) => void = () => {}
    const executeScriptAction = vi.fn(
      () =>
        new Promise<ScriptExecutionResult>((_, reject) => {
          fail = reject
        })
    )
    const cancelScriptAction = vi.fn(async () => {
      fail(new Error('Cancelled'))
      return true
    })
    const { deps, runner } = setup({
      executeScriptAction,
      cancelScriptAction,
      newRunId: () => 'run-1',
    })
    const controller = new AbortController()
    const running = runner.run(script(), 'x', { signal: controller.signal })
    await Promise.resolve()
    controller.abort()

    expect(await running).toEqual({
      success: false,
      cancelled: true,
      message: 'Cancelled',
    })
    expect(executeScriptAction).toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'run-1' })
    )
    expect(cancelScriptAction).toHaveBeenCalledWith('run-1')
    expect(deps.showError).not.toHaveBeenCalled()
    expect(deps.showToast).not.toHaveBeenCalled()
  })

  it('aborts the request of a cancelled webhook', async () => {
    const executeWebhook = vi.fn(
      (_target: unknown, _text: unknown, signal?: AbortSignal) =>
        new Promise<string>((_, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
    )
    const { deps, runner } = setup({ executeWebhook })
    const controller = new AbortController()
    const running = runner.run(webhook(), 'x', { signal: controller.signal })
    controller.abort()

    expect(await running).toMatchObject({ success: false, cancelled: true })
    expect(deps.showError).not.toHaveBeenCalled()
  })

  it('does not start a run cancelled already', async () => {
    const executeScriptAction = vi.fn()
    const { runner } = setup({ executeScriptAction })
    const controller = new AbortController()
    controller.abort()
    const outcome = await runner.run(script(), 'x', {
      signal: controller.signal,
    })
    expect(outcome.cancelled).toBe(true)
    expect(executeScriptAction).not.toHaveBeenCalled()
  })
})

describe('plugin tools', () => {
  const noteTool = (
    extra: Partial<OperationDefinition> = {}
  ): OperationDefinition => ({
    id: 'Notes.write',
    description: 'Writes a note',
    inputSchema: TEXT_INPUT_SCHEMA,
    run: vi.fn(async () => ({ ok: true, messageKey: 'toast.noteSaved' })),
    ...extra,
  })
  const note = (extra: Partial<CommandConfig> = {}): CommandConfig => ({
    ...createCommand('script', 'n-1'),
    name: 'Note',
    operationId: 'Notes.write',
    operationConfig: { dir: '~/work' },
    ...extra,
  })

  it('calls the tool with the text, the settings and the source', async () => {
    const tool = noteTool()
    const { deps, runner } = setup({}, [tool])
    const outcome = await runner.run(note(), 'buy milk', { source: 'launcher' })
    expect(outcome).toEqual({ success: true, result: undefined })
    expect(tool.run).toHaveBeenCalledWith({
      input: { text: 'buy milk' },
      config: { dir: '~/work' },
      source: 'launcher',
      signal: expect.any(AbortSignal),
      command: { id: 'n-1', name: 'Note', isOutputLogged: false },
      isOutputRequested: false,
    })
    expect(deps.showToast).toHaveBeenCalledWith('toast.noteSaved', 'success')
    expect(deps.hideWindow).toHaveBeenCalled()
  })

  it('keeps the window when the tool asks for it', async () => {
    const tool = noteTool({ run: async () => ({ ok: true, keepWindow: true }) })
    const { deps, runner } = setup({}, [tool])
    await runner.run(note(), 'x')
    expect(deps.hideWindow).not.toHaveBeenCalled()
    expect(deps.showToast).not.toHaveBeenCalled()
  })

  it('shows a plain message of the tool as it is', async () => {
    const tool = noteTool({
      run: async () => ({ ok: false, message: 'Folder is read-only' }),
    })
    const { deps, runner } = setup({}, [tool])
    const outcome = await runner.run(note(), 'x')
    expect(outcome).toEqual({ success: false, message: 'Folder is read-only' })
    expect(deps.showText).toHaveBeenCalledWith('Folder is read-only', 'error')
  })

  it('parses the text before the run and stops on a parse error', async () => {
    const run = vi.fn(async () => ({ ok: true }))
    const tool = noteTool({
      inputSchema: {
        type: 'object',
        properties: { at: { type: 'string' } },
        required: ['at'],
      },
      parseText: async (text) =>
        text === 'later'
          ? { ok: false, messageKey: 'toast.noTime' }
          : { ok: true, input: { at: text } },
      run,
    })
    const { deps, runner } = setup({}, [tool])
    await runner.run(note(), '15:40')
    expect(run.mock.calls[0]).toEqual([
      expect.objectContaining({ input: { at: '15:40' } }),
    ])

    const outcome = await runner.run(note(), 'later')
    expect(outcome.success).toBe(false)
    expect(run).toHaveBeenCalledTimes(1)
    expect(deps.showError).toHaveBeenCalledWith('toast.noTime', undefined)
  })

  it('does not run a command of an unavailable tool', async () => {
    const tool = noteTool({ getUnavailableReasonKey: () => 'commands.noLlm' })
    const { deps, runner } = setup({}, [tool])
    const outcome = await runner.run(note(), 'x')
    expect(outcome).toEqual({ success: false, message: 'commands.noLlm' })
    expect(tool.run).not.toHaveBeenCalled()
    expect(deps.showError).toHaveBeenCalledWith(
      'toast.commandUnavailable',
      'Note'
    )
  })

  it('reports a tool that throws', async () => {
    const tool = noteTool({
      run: async () => {
        throw new Error('boom')
      },
    })
    const { deps, runner } = setup({}, [tool])
    const outcome = await runner.run(note(), 'x')
    expect(outcome).toEqual({ success: false, message: 'boom' })
    expect(deps.showError).toHaveBeenCalledWith('toast.commandFailed', 'boom')
  })
})

describe('the output of a command', () => {
  const echo = (output: string): OperationDefinition => ({
    id: 'Test.echo',
    description: 'Echo',
    inputSchema: TEXT_INPUT_SCHEMA,
    run: vi.fn(async () => ({ ok: true, content: output })),
  })
  const command = (afterRun: CommandOutputAction): CommandConfig => ({
    ...createCommand('Test.echo', 'e-1'),
    name: 'Echo',
    outputAction: afterRun,
  })

  it.each(['none', 'copyToClipboard', 'insertIntoWindow'] as const)(
    'shows toolbar results in the menu regardless of command setting %s',
    async (setting) => {
      const tool = echo('result')
      const copyText = vi.fn(async () => {})
      const { deps, runner } = setup({ copyText }, [tool])
      expect(
        await runner.run(command(setting), 'source', { source: 'toolbar' })
      ).toEqual({ success: true, result: undefined })
      expect(deps.showResultMenu).toHaveBeenCalledWith('result', 'source')
      expect(copyText).not.toHaveBeenCalled()
      expect(deps.hideWindow).not.toHaveBeenCalled()
      expect(tool.run).toHaveBeenCalledWith(
        expect.objectContaining({ isOutputRequested: true })
      )
    }
  )

  it('follows the output action when run from the action menu', async () => {
    const tool = echo('result')
    const copyText = vi.fn(async () => {})
    const { deps, runner } = setup({ copyText }, [tool])
    expect(
      await runner.run(command('copyToClipboard'), 'source', { source: 'menu' })
    ).toEqual({ success: true, result: undefined })
    expect(deps.showResultMenu).not.toHaveBeenCalled()
    expect(copyText).toHaveBeenCalledWith('result')
    expect(deps.hideWindow).toHaveBeenCalled()
  })

  it.each(['none', 'copyToClipboard', 'showMenu', 'insertIntoWindow'] as const)(
    'returns external output without UI or clipboard actions for %s',
    async (setting) => {
      const tool = echo('result\n')
      const copyText = vi.fn(async () => {})
      const { deps, runner } = setup({ copyText }, [tool])
      expect(
        await runner.run(command(setting), 'source', { source: 'external' })
      ).toEqual({ success: true, output: 'result\n' })
      expect(tool.run).toHaveBeenCalledWith(
        expect.objectContaining({ isOutputRequested: true })
      )
      expect(deps.showResultMenu).not.toHaveBeenCalled()
      expect(deps.hideWindow).not.toHaveBeenCalled()
      expect(copyText).not.toHaveBeenCalled()
      expect(deps.showToast).not.toHaveBeenCalled()
    }
  )

  it('pastes the output into the window without a selection too', async () => {
    const insertText = vi.fn(async () => {})
    const { deps, runner } = setup({ insertText }, [echo('result\n')])
    expect(await runner.run(command('insertIntoWindow'), 'typed')).toEqual({
      success: true,
    })
    expect(insertText).toHaveBeenCalledWith('result')
    expect(deps.showResultMenu).not.toHaveBeenCalled()
  })

  it('warns when there is no output to paste', async () => {
    const insertText = vi.fn(async () => {})
    const { deps, runner } = setup({ insertText }, [echo(' ')])
    const outcome = await runner.run(command('insertIntoWindow'), 'x')
    expect(outcome.success).toBe(false)
    expect(insertText).not.toHaveBeenCalled()
    expect(deps.showToast).toHaveBeenCalledWith(
      'toast.actionEmptyOutput',
      'warn'
    )
  })

  it('leaves a failed paste to the insertion, which reports it', async () => {
    const insertText = vi.fn(async () => {
      throw new Error('no target')
    })
    const { deps, runner } = setup({ insertText }, [echo('result')])
    expect(await runner.run(command('insertIntoWindow'), 'x')).toEqual({
      success: false,
      message: 'no target',
    })
    expect(deps.showError).not.toHaveBeenCalled()
  })

  it('captures output for explicit selection transformations even if quick commands ignore it', async () => {
    const tool = echo('result')
    const { runner } = setup({}, [tool])
    expect(
      await runner.transform(command('none'), 'source', { source: 'selection' })
    ).toEqual({ ok: true, content: 'result' })
    expect(tool.run).toHaveBeenCalledWith(
      expect.objectContaining({ isOutputRequested: true })
    )
  })

  it('copies the output and closes the window', async () => {
    const copyText = vi.fn(async () => {})
    const { deps, runner } = setup({ copyText }, [echo('result\n')])
    expect(await runner.run(command('copyToClipboard'), 'x')).toEqual({
      success: true,
      result: undefined,
    })
    expect(copyText).toHaveBeenCalledWith('result')
    expect(deps.showToast).toHaveBeenCalledWith('common.copied', 'success')
    expect(deps.hideWindow).toHaveBeenCalled()
  })

  it('warns when there is no output to copy', async () => {
    const copyText = vi.fn(async () => {})
    const { deps, runner } = setup({ copyText }, [echo(' ')])
    const outcome = await runner.run(command('copyToClipboard'), 'x')
    expect(outcome.success).toBe(false)
    expect(copyText).not.toHaveBeenCalled()
    expect(deps.showToast).toHaveBeenCalledWith(
      'toast.actionEmptyOutput',
      'warn'
    )
  })

  it('reports a tool without output instead of an empty copy', async () => {
    const copyText = vi.fn(async () => {})
    const tool: OperationDefinition = {
      ...echo('unused'),
      run: vi.fn(async () => ({ ok: true, messageKey: 'toast.saved' })),
    }
    const { deps, runner } = setup({ copyText }, [tool])
    expect(await runner.run(command('copyToClipboard'), 'x')).toEqual({
      success: true,
    })
    expect(copyText).not.toHaveBeenCalled()
    expect(deps.showToast).toHaveBeenCalledWith('toast.saved', 'success')
    expect(deps.showToast).not.toHaveBeenCalledWith(
      'toast.actionEmptyOutput',
      'warn'
    )
    expect(deps.hideWindow).toHaveBeenCalled()
  })

  it('returns the output for a selection run and reports nothing', async () => {
    const { deps, runner } = setup({}, [echo('Hello')])
    expect(
      await runner.transform(command('insertIntoWindow'), 'hola', {
        source: 'selection',
      })
    ).toEqual({ ok: true, content: 'Hello' })
    expect(
      await runner.transform(
        { ...command('insertIntoWindow'), isEnabled: false },
        'hola'
      )
    ).toMatchObject({ ok: false, messageKey: 'toast.commandDisabled' })
    expect(deps.showToast).not.toHaveBeenCalled()
    expect(deps.showResultMenu).not.toHaveBeenCalled()
    expect(deps.hideWindow).not.toHaveBeenCalled()
  })
})

describe('external returned output', () => {
  it('waits for script output even when quick commands ignore output', async () => {
    const executeScriptAction = vi.fn(async () => result({ stdout: 'raw\n\n' }))
    const { deps, runner } = setup({ executeScriptAction })
    const outcome = await runner.run(script({ command: 'echo test' }), '', {
      source: 'external',
      output: 'return',
    })
    expect(executeScriptAction).toHaveBeenCalledWith(
      expect.objectContaining({ captureOutput: true })
    )
    expect(outcome).toEqual({ success: true, output: 'raw\n\n' })
    expect(deps.hideWindow).not.toHaveBeenCalled()
  })
  it('validates explicit JSON and bypasses text parsing', async () => {
    const run = vi.fn(async () => ({ ok: true, content: 'done' }))
    const parseText = vi.fn(async () => ({
      ok: true as const,
      input: { count: 1 },
    }))
    const { runner } = setup({}, [
      {
        id: 'structured',
        description: 'Structured test',
        inputSchema: {
          type: 'object',
          properties: { count: { type: 'integer' } },
          required: ['count'],
        },
        parseText,
        run,
      },
    ])
    const config = script({}, { operationId: 'structured' })
    expect(
      (
        await runner.run(config, '', {
          input: { count: 'invalid' },
          output: 'return',
        })
      ).success
    ).toBe(false)
    expect(run).not.toHaveBeenCalled()
    expect(
      await runner.run(config, '', { input: { count: 2 }, output: 'return' })
    ).toEqual({ success: true, output: 'done' })
    expect(parseText).not.toHaveBeenCalled()
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ input: { count: 2 } })
    )
  })
})

it('opens a result menu for a voice translation without inserting or copying the output', async () => {
  const insertText = vi.fn(async () => {})
  const copyText = vi.fn(async () => {})
  const { runner, deps } = setup({ insertText, copyText }, [
    {
      id: 'core.translate',
      labelKey: 'operations.translate',
      description: 'Translates input text',
      inputSchema: TEXT_INPUT_SCHEMA,
      defaultOutputAction: 'insertIntoWindow',
      voiceOutputAction: 'showMenu',
      run: async () => ({ ok: true, content: 'Hello, how are you?' }),
    },
  ])
  const command = createCommand(
    'core.translate',
    'translation',
    deps.operations.get('core.translate')
  )
  command.operationConfig = { language: 'en-US' }
  const outcome = await runner.run(command, 'Original text', {
    source: 'voice',
  })
  expect(outcome.success).toBe(true)
  expect(deps.showResultMenu).toHaveBeenCalledExactlyOnceWith(
    'Hello, how are you?',
    'Original text'
  )
  expect(insertText).not.toHaveBeenCalled()
  expect(copyText).not.toHaveBeenCalled()
  expect(deps.hideWindow).not.toHaveBeenCalled()
})

describe('LLM pre-transformation', () => {
  it('transforms input text with LLM prompt before running the command', async () => {
    const executeScriptAction = vi
      .fn()
      .mockResolvedValue(result({ stdout: 'ok' }))
    const transformTextWithLlm = vi
      .fn()
      .mockResolvedValue('pre-transformed text')
    const { runner } = setup({ executeScriptAction, transformTextWithLlm })

    const cmd = script(
      { command: 'echo {{TEXT}}' },
      {
        isLlmPreTransformEnabled: true,
        llmPreTransformPrompt: 'Fix errors',
        outputAction: 'none',
      }
    )

    const outcome = await runner.run(cmd, 'raw text')
    expect(outcome.success).toBe(true)
    expect(transformTextWithLlm).toHaveBeenCalledWith(
      'Fix errors',
      'raw text',
      expect.anything()
    )
    expect(executeScriptAction).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'pre-transformed text' })
    )
  })

  it('runs core.transformation tool when transformTextWithLlm is not provided', async () => {
    const executeScriptAction = vi
      .fn()
      .mockResolvedValue(result({ stdout: 'ok' }))
    const runTransformation = vi
      .fn()
      .mockResolvedValue({ ok: true, content: 'transformed via tool' })
    const { runner } = setup({ executeScriptAction }, [
      {
        id: 'core.transformation',
        labelKey: 'operations.transformation',
        description: 'Transform',
        inputSchema: TEXT_INPUT_SCHEMA,
        run: runTransformation,
      },
    ])

    const cmd = script(
      { command: 'echo {{TEXT}}' },
      {
        isLlmPreTransformEnabled: true,
        llmPreTransformPrompt: 'Summarize',
        outputAction: 'none',
      }
    )

    const outcome = await runner.run(cmd, 'original text')
    expect(outcome.success).toBe(true)
    expect(runTransformation).toHaveBeenCalledWith(
      expect.objectContaining({
        input: { text: 'original text' },
        config: { prompt: 'Summarize' },
      })
    )
    expect(executeScriptAction).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'transformed via tool' })
    )
  })

  it('reports a transformation tool that threw instead of failing the run', async () => {
    const executeScriptAction = vi.fn()
    const { runner } = setup({ executeScriptAction }, [
      {
        id: 'core.transformation',
        labelKey: 'operations.transformation',
        description: 'Transform',
        inputSchema: TEXT_INPUT_SCHEMA,
        run: vi.fn().mockRejectedValue(new Error('model offline')),
      },
    ])
    const cmd = script(
      { command: 'echo {{TEXT}}' },
      {
        isLlmPreTransformEnabled: true,
        llmPreTransformPrompt: 'Summarize',
        outputAction: 'none',
      }
    )
    const outcome = await runner.run(cmd, 'original text')
    expect(outcome).toEqual({ success: false, message: 'model offline' })
    expect(executeScriptAction).not.toHaveBeenCalled()
  })

  it('does not transform text when isLlmPreTransformEnabled is false', async () => {
    const executeScriptAction = vi
      .fn()
      .mockResolvedValue(result({ stdout: 'ok' }))
    const transformTextWithLlm = vi.fn()
    const { runner } = setup({ executeScriptAction, transformTextWithLlm })

    const cmd = script(
      { command: 'echo {{TEXT}}' },
      {
        isLlmPreTransformEnabled: false,
        llmPreTransformPrompt: 'Fix errors',
        outputAction: 'none',
      }
    )

    await runner.run(cmd, 'raw text')
    expect(transformTextWithLlm).not.toHaveBeenCalled()
    expect(executeScriptAction).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'raw text' })
    )
  })

  it('reports a failed pre-transformation of a run once, and leaves it to the caller of a transform', async () => {
    const executeScriptAction = vi.fn()
    const transformTextWithLlm = vi
      .fn()
      .mockRejectedValue(new Error('LLM down'))
    const { runner, deps } = setup({
      executeScriptAction,
      transformTextWithLlm,
    })
    const cmd = script(
      { command: 'echo {{TEXT}}' },
      { isLlmPreTransformEnabled: true, llmPreTransformPrompt: 'Fix errors' }
    )

    const result = await runner.transform(cmd, 'raw text')
    expect(result).toMatchObject({ ok: false, message: 'LLM down' })
    expect(deps.showError).not.toHaveBeenCalled()
    expect(deps.showToast).not.toHaveBeenCalled()

    await runner.run(cmd, 'raw text')
    expect(deps.showError).toHaveBeenCalledTimes(1)
    expect(deps.showError).toHaveBeenCalledWith(
      'commands.preTransformFailed',
      'LLM down'
    )
    expect(executeScriptAction).not.toHaveBeenCalled()
  })

  it('skips transformation when input text is empty', async () => {
    const executeScriptAction = vi
      .fn()
      .mockResolvedValue(result({ stdout: 'ok' }))
    const transformTextWithLlm = vi.fn()
    const { runner } = setup({ executeScriptAction, transformTextWithLlm })

    const cmd = script(
      { command: 'echo {{TEXT}}' },
      {
        isLlmPreTransformEnabled: true,
        llmPreTransformPrompt: 'Fix errors',
        outputAction: 'none',
      }
    )

    await runner.run(cmd, '   ')
    expect(transformTextWithLlm).not.toHaveBeenCalled()
  })

  it('fails when isLlmPreTransformEnabled is true but prompt is empty', async () => {
    const executeScriptAction = vi.fn()
    const { runner, deps } = setup({ executeScriptAction })

    const cmd = script(
      { command: 'echo {{TEXT}}' },
      {
        isLlmPreTransformEnabled: true,
        llmPreTransformPrompt: '   ',
        outputAction: 'none',
      }
    )

    const outcome = await runner.run(cmd, 'raw text')
    expect(outcome.success).toBe(false)
    expect(executeScriptAction).not.toHaveBeenCalled()
    expect(deps.showError).toHaveBeenCalledWith(
      'commands.errorNoPrompt',
      undefined
    )
  })

  it('stops and reports error when LLM transformation fails', async () => {
    const executeScriptAction = vi.fn()
    const transformTextWithLlm = vi
      .fn()
      .mockRejectedValue(new Error('LLM model failed'))
    const { runner, deps } = setup({
      executeScriptAction,
      transformTextWithLlm,
    })

    const cmd = script(
      { command: 'echo {{TEXT}}' },
      {
        isLlmPreTransformEnabled: true,
        llmPreTransformPrompt: 'Fix errors',
        outputAction: 'none',
      }
    )

    const outcome = await runner.run(cmd, 'raw text')
    expect(outcome.success).toBe(false)
    expect(executeScriptAction).not.toHaveBeenCalled()
    // the LLM error comes with what failed
    expect(deps.showError).toHaveBeenCalledWith(
      'commands.preTransformFailed',
      'LLM model failed'
    )
  })

  it('does not send the text to the LLM for a command that does not take it', async () => {
    const executeScriptAction = vi.fn(async () => ({
      success: true,
      exitCode: 0,
      stdout: 'done',
      stderr: '',
      detached: false,
    }))
    const transformTextWithLlm = vi.fn(async () => 'prepared')
    const { runner } = setup({ executeScriptAction, transformTextWithLlm })
    const cmd = script(
      { command: 'make backup' },
      {
        isLlmPreTransformEnabled: true,
        llmPreTransformPrompt: 'Fix errors',
        outputAction: 'none',
      }
    )

    const outcome = await runner.run(cmd, 'selected private text')
    expect(outcome.success).toBe(true)
    expect(transformTextWithLlm).not.toHaveBeenCalled()
    expect(executeScriptAction).toHaveBeenCalledOnce()
  })

  it('fails instead of running the command on an empty LLM result', async () => {
    const executeScriptAction = vi.fn()
    const transformTextWithLlm = vi.fn(async () => '  \n')
    const { runner, deps } = setup({
      executeScriptAction,
      transformTextWithLlm,
    })
    const cmd = script(
      { command: 'echo {{TEXT}}' },
      {
        isLlmPreTransformEnabled: true,
        llmPreTransformPrompt: 'Fix errors',
        outputAction: 'none',
      }
    )

    const outcome = await runner.run(cmd, 'raw text')
    expect(outcome.success).toBe(false)
    expect(executeScriptAction).not.toHaveBeenCalled()
    expect(deps.showError).toHaveBeenCalledWith(
      'commands.preTransformEmpty',
      undefined
    )
  })

  it('pre-transforms text before transform() replaces selection', async () => {
    const executeScriptAction = vi
      .fn()
      .mockResolvedValue(result({ stdout: 'final-result' }))
    const transformTextWithLlm = vi.fn().mockResolvedValue('pre-transformed')
    const { runner } = setup({ executeScriptAction, transformTextWithLlm })

    const cmd = script(
      { command: 'echo {{TEXT}}' },
      { isLlmPreTransformEnabled: true, llmPreTransformPrompt: 'Translate' }
    )

    const res = await runner.transform(cmd, 'selection-text')
    expect(res.ok).toBe(true)
    expect(res.content).toBe('final-result')
    expect(transformTextWithLlm).toHaveBeenCalledWith(
      'Translate',
      'selection-text',
      expect.anything()
    )
    expect(executeScriptAction).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'pre-transformed' })
    )
  })
})

describe('commands invoked by an agent', () => {
  it('prepares explicit text input without applying the output action or showing UI', async () => {
    const run = vi.fn(async () => ({ ok: true, content: 'result' }))
    const prepare = vi.fn(async () => ({ ok: true, content: 'prepared' }))
    const { deps } = setup({}, [
      {
        id: 'agent-target',
        description: 'Target',
        inputSchema: TEXT_INPUT_SCHEMA,
        run,
      },
      {
        id: 'core.transformation',
        description: 'Prepare',
        inputSchema: TEXT_INPUT_SCHEMA,
        run: prepare,
      },
    ])
    const transform = createCommandTransformer(deps)
    const command = {
      ...createCommand('agent-target', 'target'),
      isLlmPreTransformEnabled: true,
      llmPreTransformPrompt: 'Prepare the text',
      outputAction: 'copyToClipboard' as const,
    }
    const signal = new AbortController().signal
    expect(
      await transform(command, 'raw', {
        input: { text: 'raw' },
        signal,
        source: 'launcher',
      })
    ).toMatchObject({ ok: true, content: 'result' })
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        input: { text: 'raw' },
        config: { prompt: 'Prepare the text' },
        signal,
      })
    )
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        input: { text: 'prepared' },
        signal,
        isOutputRequested: true,
      })
    )
    expect(deps.showToast).not.toHaveBeenCalled()
    expect(deps.showResultMenu).not.toHaveBeenCalled()
    expect(deps.hideWindow).not.toHaveBeenCalled()
  })

  it('does not execute a command when its preparation fails or is cancelled', async () => {
    const run = vi.fn(async () => ({ ok: true }))
    const prepare = vi.fn(async () => ({
      ok: false,
      message: 'Preparation failed',
    }))
    const { deps } = setup({}, [
      {
        id: 'agent-target',
        description: 'Target',
        inputSchema: TEXT_INPUT_SCHEMA,
        run,
      },
      {
        id: 'core.transformation',
        description: 'Prepare',
        inputSchema: TEXT_INPUT_SCHEMA,
        run: prepare,
      },
    ])
    const transform = createCommandTransformer(deps)
    const command = {
      ...createCommand('agent-target', 'target'),
      isLlmPreTransformEnabled: true,
      llmPreTransformPrompt: 'Prepare',
    }
    expect(
      await transform(command, 'raw', { input: { text: 'raw' } })
    ).toMatchObject({ ok: false, message: 'Preparation failed' })
    const controller = new AbortController()
    controller.abort()
    expect(
      await transform(command, 'raw', {
        signal: controller.signal,
        input: { text: 'raw' },
      })
    ).toMatchObject({ cancelled: true })
    expect(prepare).toHaveBeenCalledOnce()
    expect(run).not.toHaveBeenCalled()
    expect(deps.showToast).not.toHaveBeenCalled()
  })
})
