import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'

import { useCloseWindowInterceptor } from './use-close-window-interceptor'
import { useCloseWindowStore } from '../stores/close-window'
import { loadFakeDesktop, type TestDesktop } from '../test/install-fake-desktop'

let desktop: TestDesktop | undefined
afterEach(() => desktop?.dispose())

it('releases the mounted surface’s close interceptor when it unmounts', async () => {
  desktop = await loadFakeDesktop()
  const close = vi.fn(() => true)
  const fallback = vi.fn(() => true)
  const store = useCloseWindowStore()
  const removeFallback = store.intercept(fallback)
  const wrapper = mount(
    defineComponent({
      setup() {
        useCloseWindowInterceptor(close)
        return () => null
      },
    }),
    { global: { plugins: [desktop.pinia] } }
  )
  try {
    store.closeAll()
    expect(close).toHaveBeenCalledOnce()
    expect(fallback).not.toHaveBeenCalled()
    wrapper.unmount()
    store.closeAll()
    expect(fallback).toHaveBeenCalledOnce()
  } finally {
    removeFallback()
  }
})
