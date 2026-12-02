import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import ChatToolApproval from './ChatToolApproval.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}))

describe('ChatToolApproval', () => {
  it('falls back to parsed HTTP call origin and secret variable names when preview is absent', () => {
    const wrapper = mount(ChatToolApproval, {
      props: {
        toolLabel: 'HTTP request',
        request: {
          approvalId: 'a1',
          toolCallId: 'c1',
          toolName: 'http_request',
          approvalKey: 'http_request:http://localhost:8080',
          input: {
            method: 'POST',
            url: 'http://localhost:8080/api/items',
            headers: { Authorization: 'Bearer {{var:API_TOKEN}}' },
          },
          noticeKey: 'chatTools.http.noticePlainHttpSecret',
        },
      },
    })

    expect(wrapper.text()).toContain('chat.toolSecretDestination')
    expect(wrapper.text()).toContain('API_TOKEN')
    expect(wrapper.text()).toContain('http://localhost:8080')
    expect(wrapper.text()).toContain('chat.toolAllowSessionHttpWrite')
    expect(wrapper.find('[role="alert"]').text()).toContain(
      'chatTools.http.noticePlainHttpSecret'
    )
  })
})
