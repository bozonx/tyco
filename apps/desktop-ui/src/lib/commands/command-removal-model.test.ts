import { describe, expect, it } from 'vitest'

import { type ActionPageConfig } from '@tyco/shared'

import { createCommand } from './command-config'
import {
  createCommandRemovalModel,
  removeCommandFromAiCommands,
  removeCommandFromCustomActionSlots,
} from './command-removal-model'

describe('command removal model', () => {
  function fixture() {
    const command = {
      ...createCommand('webhook', 'test'),
      operationConfig: {
        url: 'https://example.com',
        headers: { authorization: 'Bearer {{var:TOKEN}}' },
      },
    }
    let commands = [command]
    let pages: ActionPageConfig[] = [
      {
        inputMode: 'selection',
        slots: { q: { type: 'command', commandId: command.id } },
      },
    ]
    const model = createCommandRemovalModel({
      getCommands: () => commands,
      getActionPages: () => pages,
      updateCommands: (value) => {
        commands = value as typeof commands
      },
      updateActionPages: (value) => {
        pages = value
      },
    })
    return {
      command,
      model,
      getCommands: () => commands,
      getPages: () => pages,
      setPages: (value: ActionPageConfig[]) => {
        pages = value
      },
    }
  }

  it('removes the command and references in action pages', () => {
    const f = fixture()
    f.model.removeCommand(f.command)
    expect(f.getCommands()).toEqual([])
    expect(f.getPages()[0]?.slots).toEqual({})
  })

  it('leaves the custom hotkeys of the command without action', () => {
    const f = fixture()
    expect(
      removeCommandFromCustomActionSlots(
        [
          {
            action: { type: 'command', commandId: f.command.id },
            takesSelection: true,
          },
          {
            action: { type: 'command', commandId: 'other' },
            takesSelection: false,
          },
          { action: null, takesSelection: false },
        ],
        f.command.id
      )
    ).toEqual([
      { action: null, takesSelection: true },
      {
        action: { type: 'command', commandId: 'other' },
        takesSelection: false,
      },
      { action: null, takesSelection: false },
    ])
  })

  it('takes the command away from the AI commands allowed to run it', () => {
    const ai = {
      ...createCommand('core.aiTask', 'ai'),
      operationConfig: {
        prompt: 'p',
        tools: [
          { sourceKind: 'commands', sourceId: 'commands', toolName: 'gone' },
          { sourceKind: 'commands', sourceId: 'commands', toolName: 'kept' },
          { sourceKind: 'core', sourceId: 'web' },
        ],
      },
    }
    const script = createCommand('script', 'gone')
    const [nextAi, nextScript] = removeCommandFromAiCommands(
      [ai, script],
      'gone'
    )
    expect(nextAi.operationConfig.tools).toEqual([
      { sourceKind: 'commands', sourceId: 'commands', toolName: 'kept' },
      { sourceKind: 'core', sourceId: 'web' },
    ])
    expect(nextScript).toBe(script)
  })
})
