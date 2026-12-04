import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defineComponent } from 'vue'

import { loadFakeDesktop, type TestDesktop } from '../test/install-fake-desktop'
import { useSaveFavorite } from './use-save-favorite'

let desktop: TestDesktop

beforeEach(async () => {
  desktop = await loadFakeDesktop()
})
afterEach(() => desktop.dispose())

const mountSaver = () => {
  let saver: ReturnType<typeof useSaveFavorite> | undefined
  const wrapper = mount(
    defineComponent({
      setup() {
        saver = useSaveFavorite()
        return () => null
      },
    }),
    { global: { plugins: [desktop.pinia] } }
  )
  return { wrapper, saver: saver! }
}

describe('useSaveFavorite', () => {
  it('saves a text once when pressed again before the save ends', async () => {
    const { wrapper, saver } = mountSaver()
    void saver.saveFavorite('Kind regards')
    void saver.saveFavorite('Kind regards')
    await flushPromises()

    expect(desktop.backend.callsOf('save_user_config')).toHaveLength(1)
    expect(
      desktop.backend.userConfig.favorites.items.map((item) => item.text)
    ).toEqual(['Kind regards'])
    expect(saver.isSavedAsFavorite.value).toBe(true)
    wrapper.unmount()
  })

  it('saves nothing for an empty text or a duplicate', async () => {
    const { wrapper, saver } = mountSaver()
    await saver.saveFavorite('  ')
    await saver.saveFavorite('Hello')
    await saver.saveFavorite(' Hello ')

    expect(desktop.backend.callsOf('save_user_config')).toHaveLength(1)
    wrapper.unmount()
  })
})
