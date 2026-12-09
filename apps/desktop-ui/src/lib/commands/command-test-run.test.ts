import { describe, expect, it, vi } from 'vitest'

import type { CommandConfig, ScriptExecutionResult } from '@tyco/shared'

import type { OperationDefinition } from '../operations/operation-types'
import { testOperations } from '../operations/testing'
import { createCommand } from './command-config'
import { canTestCommand, runCommandTest } from './command-test-run'

const script = (
  operationConfig: Record<string, unknown>,
  extra: Partial<CommandConfig> = {}
): CommandConfig => ({
  ...createCommand('script', 'sc1'),
  name: 'Echo',
  ...extra,
  operationConfig: { command: 'echo {{TEXT}}', ...operationConfig },
})

const finished: ScriptExecutionResult = {
  success: false,
  exitCode: 2,
  stdout: 'out',
  stderr: 'oops',
  detached: false,
}

const deps = (
  executeScriptAction = vi.fn().mockResolvedValue(finished),
  cancelScriptAction = vi.fn().mockResolvedValue(true),
  saveCommand = vi.fn(async (): Promise<CommandConfig | undefined> => saved)
) => ({
  executeScriptAction,
  cancelScriptAction,
  newRunId: () => 'run-1',
  saveCommand,
})

/** What the editor saves before a test run: the command it shows */
let saved: CommandConfig | undefined

const testScript = async (command: CommandConfig, d = deps(), text = 'hi') => {
  saved = command
  return runCommandTest(
    command,
    text,
    testOperations(),
    d,
    new AbortController().signal
  )
}

describe('runCommandTest', () => {
  it('refuses a disabled command before running anything', async () => {
    const d = deps()
    const result = await testScript(script({}, { isEnabled: false }), d)
    expect(result).toEqual({
      kind: 'error',
      messageKey: 'toast.commandDisabled',
    })
    expect(d.saveCommand).not.toHaveBeenCalled()
    expect(d.executeScriptAction).not.toHaveBeenCalled()
  })

  it('waits for a script and keeps its exit code and stderr', async () => {
    const d = deps()
    const command = script({ timeoutSec: 5 }, { isOutputLogged: true })
    const result = await testScript(command, d)
    expect(result).toEqual({ kind: 'script', result: finished })
    expect(d.saveCommand).toHaveBeenCalledWith('sc1')
    expect(d.executeScriptAction).toHaveBeenCalledWith(
      expect.objectContaining({
        commandId: 'sc1',
        text: 'hi',
        captureOutput: true,
        // a test run stays out of the log
        logOutput: false,
        runId: 'run-1',
      })
    )
  })

  it('gives no text to a script that takes none', async () => {
    const d = deps()
    await testScript(script({ command: 'backup.sh' }), d)
    expect(d.executeScriptAction.mock.calls[0][0].text).toBe('')
  })

  it('passes the test text as the selection to a script of `{{SELECTION}}`', async () => {
    const d = deps()
    await testScript(script({ command: 'echo {{SELECTION}}' }), d, 'picked')
    expect(d.executeScriptAction).toHaveBeenCalledWith(
      expect.objectContaining({ text: '', selectionText: 'picked' })
    )
  })

  it('runs only the script as it is saved', async () => {
    for (const savedCommand of [
      undefined,
      script({ command: 'echo other' }),
      script({ workingDirectory: '/tmp' }),
    ]) {
      const d = deps(
        undefined,
        undefined,
        vi.fn().mockResolvedValue(savedCommand)
      )
      const result = await runCommandTest(
        script({}),
        'hi',
        testOperations(),
        d,
        new AbortController().signal
      )
      expect(result).toEqual({
        kind: 'error',
        messageKey: 'commands.testNeedsSave',
      })
      expect(d.executeScriptAction).not.toHaveBeenCalled()
    }
  })

  it('tells why a script could not be saved instead of failing silently', async () => {
    const d = deps(
      undefined,
      undefined,
      vi.fn().mockRejectedValue(new Error('disk full'))
    )
    const result = await runCommandTest(
      script({}),
      'hi',
      testOperations(),
      d,
      new AbortController().signal
    )
    expect(result).toEqual({
      kind: 'error',
      messageKey: 'commands.testNeedsSave',
      message: 'disk full',
    })
    expect(d.executeScriptAction).not.toHaveBeenCalled()
  })

  it('does not ask the LLM for a script it cannot save', async () => {
    const transformTextWithLlm = vi.fn().mockResolvedValue('HI')
    const command = script(
      {},
      { isLlmPreTransformEnabled: true, llmPreTransformPrompt: 'upper' }
    )
    const result = await runCommandTest(
      command,
      'hi',
      testOperations(),
      {
        ...deps(undefined, undefined, vi.fn().mockResolvedValue(undefined)),
        transformTextWithLlm,
      },
      new AbortController().signal
    )
    expect(result).toMatchObject({ messageKey: 'commands.testNeedsSave' })
    expect(transformTextWithLlm).not.toHaveBeenCalled()
  })

  it('does not run a script without a command', async () => {
    const d = deps()
    const result = await runCommandTest(
      script({ command: ' ' }),
      '',
      testOperations(),
      d,
      new AbortController().signal
    )
    expect(result).toEqual({
      kind: 'error',
      messageKey: 'commands.errorNoCommand',
    })
    expect(d.executeScriptAction).not.toHaveBeenCalled()
  })

  it('stops the script when the run is cancelled', async () => {
    const controller = new AbortController()
    const d = deps(
      vi.fn(async () => {
        controller.abort()
        throw new Error('Cancelled')
      })
    )
    saved = script({})
    const result = await runCommandTest(
      script({}),
      '',
      testOperations(),
      d,
      controller.signal
    )
    expect(result).toEqual({ kind: 'cancelled' })
    expect(d.cancelScriptAction).toHaveBeenCalledWith('run-1')
  })

  it('reports a script that could not run', async () => {
    const d = deps(vi.fn().mockRejectedValue(new Error('No such dir')))
    expect(await testScript(script({}), d, '')).toEqual({
      kind: 'error',
      message: 'No such dir',
    })
  })

  it('returns the response of a webhook', async () => {
    const executeWebhook = vi.fn().mockResolvedValue('{"text":"done"}')
    const webhook: CommandConfig = {
      ...createCommand('webhook', 'wh1'),
      name: 'Hook',
      operationConfig: { url: 'https://x.test/?q={{TEXT}}' },
    }
    const result = await runCommandTest(
      webhook,
      'hi',
      testOperations({ executeWebhook }),
      deps(),
      new AbortController().signal
    )
    expect(result).toEqual({ kind: 'output', output: 'done' })
    expect(executeWebhook).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Hook', isOutputLogged: false }),
      'hi',
      expect.anything(),
      null
    )
  })

  it('pre-transforms text before testing a webhook', async () => {
    const executeWebhook = vi.fn().mockResolvedValue('done')
    const webhook: CommandConfig = {
      ...createCommand('webhook', 'wh1'),
      name: 'Hook',
      operationConfig: { url: 'https://x.test/?q={{TEXT}}' },
      isLlmPreTransformEnabled: true,
      llmPreTransformPrompt: 'Uppercase',
    }
    const transformTextWithLlm = vi.fn().mockResolvedValue('HI')
    const result = await runCommandTest(
      webhook,
      'hi',
      testOperations({ executeWebhook }),
      { ...deps(), transformTextWithLlm },
      new AbortController().signal
    )
    expect(result).toEqual({ kind: 'output', output: 'done' })
    expect(transformTextWithLlm).toHaveBeenCalledWith(
      'Uppercase',
      'hi',
      expect.anything()
    )
    expect(executeWebhook).toHaveBeenCalledWith(
      expect.anything(),
      'HI',
      expect.anything(),
      null
    )
  })

  it('fails test run when pre-transformation prompt is missing', async () => {
    const webhook: CommandConfig = {
      ...createCommand('webhook', 'wh1'),
      name: 'Hook',
      operationConfig: { url: 'https://x.test/?q={{TEXT}}' },
      isLlmPreTransformEnabled: true,
      llmPreTransformPrompt: '   ',
    }
    const result = await runCommandTest(
      webhook,
      'hi',
      testOperations(),
      deps(),
      new AbortController().signal
    )
    expect(result).toEqual({
      kind: 'error',
      messageKey: 'commands.errorNoPrompt',
    })
  })

  it('reports a failed webhook', async () => {
    const executeWebhook = vi.fn().mockRejectedValue(new Error('HTTP 500'))
    const webhook: CommandConfig = {
      ...createCommand('webhook', 'wh1'),
      operationConfig: { url: 'https://x.test' },
    }
    expect(
      await runCommandTest(
        webhook,
        '',
        testOperations({ executeWebhook }),
        deps(),
        new AbortController().signal
      )
    ).toEqual({
      kind: 'error',
      messageKey: 'toast.webhookFailed',
      message: 'HTTP 500',
    })
  })

  it('runs an AI command and returns its output', async () => {
    const aiTaskTool: OperationDefinition = {
      id: 'core.aiTask',
      labelKey: 'operations.aiTask',
      description: 'AI Task',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      run: vi.fn().mockResolvedValue({ ok: true, content: 'AI summary' }),
    }
    const aiCommand: CommandConfig = {
      ...createCommand('core.aiTask', 'ai1'),
      name: 'Summarize',
      operationConfig: { prompt: 'Summarize this' },
    }
    const result = await runCommandTest(
      aiCommand,
      'Input text',
      testOperations({}, [aiTaskTool]),
      deps(),
      new AbortController().signal
    )
    expect(result).toEqual({ kind: 'output', output: 'AI summary' })
    expect(aiTaskTool.run).toHaveBeenCalledWith(
      expect.objectContaining({
        input: { text: 'Input text' },
        config: { prompt: 'Summarize this' },
      })
    )
  })
})

describe('canTestCommand', () => {
  it('tests scripts, webhooks and AI/profile commands', () => {
    expect(canTestCommand(createCommand('script', 's'))).toBe(true)
    expect(canTestCommand(createCommand('webhook', 'w'))).toBe(true)
    expect(canTestCommand(createCommand('core.aiTask', 'ai'))).toBe(true)
    expect(canTestCommand(createCommand('core.profileTask', 'p'))).toBe(true)
    expect(canTestCommand(createCommand('core.translate', 't'))).toBe(false)
  })
})
