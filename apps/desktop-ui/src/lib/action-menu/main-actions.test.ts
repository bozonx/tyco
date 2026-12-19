import {
  DEFAULT_MAIN_ACTIONS,
  DEFAULT_USER_CONFIG,
  type MainActionConfig,
} from '@tyco/shared'
import { describe, expect, it } from 'vitest'

import { slotList } from '../shortcut-slots/shortcut-slots'
import { isMainActionVisible, normalizeMainActions } from './main-actions'

describe('normalizeMainActions', () => {
  it('creates the standard actions for a missing config', () => {
    expect(normalizeMainActions(undefined)).toEqual(
      slotList(DEFAULT_MAIN_ACTIONS)
    )
  })

  it('keeps valid slots and removes unsupported actions', () => {
    expect(
      normalizeMainActions({
        w: { type: 'standard', actionId: 'translationMenu' },
        e: { type: 'custom', command: 'echo nope' },
        r: { type: 'standard', actionId: 'unknown' },
        y: { type: 'standard', actionId: 'askInCurrentChat' },
      }).slice(0, 4)
    ).toEqual([
      null,
      { type: 'standard', actionId: 'translationMenu' },
      null,
      null,
    ])
  })

  it('normalizes legacy askInChat action to askInCurrentChat', () => {
    expect(
      normalizeMainActions({
        q: { type: 'standard', actionId: 'askInChat' },
      })[0]
    ).toEqual({ type: 'standard', actionId: 'askInCurrentChat' })
  })

  it('keeps references to commands, transformations and translation languages', () => {
    const raw = {
      q: { type: 'command', commandId: 'sc1' },
      w: { type: 'command', commandId: ' ' },
      e: { type: 'transformation', transformationId: 'shorten' },
      r: { type: 'transformation', transformationId: '' },
      t: { type: 'translation', language: 'en-US' },
      a: { type: 'translation' },
      s: { type: 'actionPage', pageIndex: 2 },
      d: { type: 'actionPage', pageIndex: -1 },
    }
    expect(normalizeMainActions(raw).slice(0, 8)).toEqual([
      { type: 'command', commandId: 'sc1' },
      null,
      { type: 'transformation', transformationId: 'shorten' },
      null,
      { type: 'translation', language: 'en-US' },
      null,
      { type: 'actionPage', pageIndex: 2 },
      null,
    ])
  })
})

describe('isMainActionVisible', () => {
  it.each<MainActionConfig>([
    { type: 'standard', actionId: 'askInCurrentChat' },
    { type: 'standard', actionId: 'askInNewChat' },
    { type: 'standard', actionId: 'quickAiRequest' },
    { type: 'standard', actionId: 'voiceQuickAiRequest' },
    { type: 'standard', actionId: 'screenshotQuickAiRequest' },
    { type: 'standard', actionId: 'screenshotToCurrentChat' },
    { type: 'standard', actionId: 'correction' },
    { type: 'standard', actionId: 'copyToClipboard' },
    { type: 'plugin', actionId: 'TextCase:case-upper' },
  ])('keeps action %j visible', (action) => {
    expect(isMainActionVisible(action, DEFAULT_USER_CONFIG)).toBe(true)
  })

  it.each<MainActionConfig>([
    { type: 'command', commandId: 'script' },
    { type: 'standard', actionId: 'voiceCommands' },
    { type: 'profileChat', profileId: 'assistant' },
    { type: 'plugin', actionId: 'FastNote:fastNote' },
    { type: 'plugin', actionId: 'SearchInInternet:searchInInternet' },
  ])('requires development mode for %j', (action) => {
    expect(isMainActionVisible(action, DEFAULT_USER_CONFIG)).toBe(false)
    expect(
      isMainActionVisible(action, {
        ...DEFAULT_USER_CONFIG,
        isInDevelopment: true,
      })
    ).toBe(true)
  })
})
