import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { ref } from 'vue'

import ChatBillingReceipt from './ChatBillingReceipt.vue'

const { fetchBillingReceipt } = vi.hoisted(() => ({
  fetchBillingReceipt: vi.fn(),
}))
vi.mock('../../stores/llm', () => ({
  useLlmStore: () => ({ fetchBillingReceipt }),
}))
vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({
    locale: ref('en-US'),
    t: (key: string, args?: { amount: string }) => args?.amount ?? key,
  }),
}))

it('waits for all model calls and adds their confirmed charges once', async () => {
  vi.useFakeTimers()
  fetchBillingReceipt
    .mockResolvedValueOnce({ state: 'charged', chargedMilli: '125' })
    .mockResolvedValueOnce({ state: 'pending' })
    .mockResolvedValueOnce({ state: 'charged', chargedMilli: '125' })
    .mockResolvedValueOnce({ state: 'charged', chargedMilli: '300' })
  const wrapper = mount(ChatBillingReceipt, {
    props: { ids: ['first', 'second', 'first'] },
  })
  try {
    await flushPromises()
    expect(wrapper.text()).toBe('chat.billingPending')
    await vi.advanceTimersByTimeAsync(3000)
    expect(wrapper.text()).toBe('0.425')
    expect(fetchBillingReceipt).toHaveBeenCalledTimes(4)
  } finally {
    wrapper.unmount()
    vi.useRealTimers()
  }
})
