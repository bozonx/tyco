import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, expect, it, vi } from 'vitest'

import { i18n } from '../lib/i18n'
import { loadFakeDesktop, type TestDesktop } from '../test/install-fake-desktop'
import { useAppRuntime } from './use-app-runtime'
import { useCloseWindowStore } from '../stores/close-window'

let desktop: TestDesktop | undefined

afterEach(() => {
  desktop?.dispose()
  delete document.documentElement.dataset.window
})

it('handles the global window-close shortcut only while the app root is mounted', async () => {
  desktop = await loadFakeDesktop()
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }],
  })
  await router.push('/')
  const close = vi.fn(() => true)
  const stopIntercepting = useCloseWindowStore().intercept(close)
  const wrapper = mount(
    defineComponent({
      setup() {
        useAppRuntime()
        return () => null
      },
    }),
    { global: { plugins: [desktop.pinia, router, i18n] } }
  )
  try {
    await flushPromises()
    expect(document.documentElement.dataset.window).toBe('main')
    const pressClose = () =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'w',
          ctrlKey: true,
          metaKey: true,
          cancelable: true,
        })
      )
    pressClose()
    expect(close).toHaveBeenCalledOnce()
    wrapper.unmount()
    pressClose()
    expect(close).toHaveBeenCalledOnce()
  } finally {
    stopIntercepting()
  }
})
