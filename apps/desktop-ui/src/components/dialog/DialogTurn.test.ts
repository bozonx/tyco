import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { i18n } from '../../lib/i18n'
import type { DialogTurn as DialogTurnModel } from '../../lib/dialog/dialog-transcript'
import DialogTurn from './DialogTurn.vue'

function makeTurn(overrides: Partial<DialogTurnModel> = {}): DialogTurnModel {
  return {
    id: 'seg-1',
    side: 'remote',
    startMs: 1000,
    endMs: 2000,
    segments: [
      {
        id: 'seg-1',
        side: 'remote',
        startMs: 1000,
        endMs: 2000,
        text: 'Hello',
        translation: 'Привет',
        isFinal: true,
        translationState: 'complete',
      },
    ],
    ...overrides,
  }
}

describe('DialogTurn.vue', () => {
  it('renders translation and original without trailing spaces', () => {
    const turn = makeTurn({
      segments: [
        {
          id: 's1',
          side: 'remote',
          startMs: 1000,
          endMs: 1500,
          text: 'Hello',
          translation: 'Привет',
          isFinal: true,
          translationState: 'complete',
        },
        {
          id: 's2',
          side: 'remote',
          startMs: 1600,
          endMs: 2000,
          text: 'world',
          translation: 'мир',
          isFinal: true,
          translationState: 'complete',
        },
      ],
    })
    const wrapper = mount(DialogTurn, {
      props: {
        turn,
        isBubble: true,
        isTranslationOnly: false,
        translationLang: 'ru',
      },
      global: { plugins: [i18n] },
    })

    expect(wrapper.find('.dialog-turn-main').text()).toBe('Привет мир')
    expect(wrapper.find('.dialog-turn-text').text()).toBe('Hello world')
  })

  it('does not render an empty main translation paragraph when translation is not complete', () => {
    const turn = makeTurn({
      segments: [
        {
          id: 's1',
          side: 'remote',
          startMs: 1000,
          endMs: 2000,
          text: 'Hello',
          translation: 'Stale',
          isFinal: true,
          translationState: 'pending',
        },
      ],
    })
    const wrapper = mount(DialogTurn, {
      props: {
        turn,
        isBubble: true,
        isTranslationOnly: false,
        translationLang: 'ru',
      },
      global: { plugins: [i18n] },
    })

    expect(wrapper.find('.dialog-turn-main').exists()).toBe(false)
    expect(wrapper.find('.dialog-turn-text').text()).toBe('Hello')
  })

  it('emits retry for failed translation when retry is allowed', async () => {
    const turn = makeTurn({
      segments: [
        {
          id: 's1',
          side: 'remote',
          startMs: 1000,
          endMs: 2000,
          text: 'Hello',
          isFinal: true,
          translationState: 'failed',
        },
      ],
    })
    const wrapper = mount(DialogTurn, {
      props: {
        turn,
        isBubble: true,
        isTranslationOnly: false,
        translationLang: 'ru',
        canRetryTranslation: true,
      },
      global: { plugins: [i18n] },
    })

    const retryButton = wrapper.find('.dialog-turn-status.is-error button')
    expect(retryButton.exists()).toBe(true)
    await retryButton.trigger('click')
    expect(wrapper.emitted('retry')).toEqual([[['s1']]])
  })

  it('emits select with shift/toggle modifiers on click', async () => {
    const wrapper = mount(DialogTurn, {
      props: { turn: makeTurn(), isBubble: true, isTranslationOnly: false },
      global: { plugins: [i18n] },
    })

    await wrapper.find('.dialog-turn').trigger('click', { ctrlKey: true })
    expect(wrapper.emitted('toggle-single')).toHaveLength(1)
  })
})
