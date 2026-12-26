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

  it('shows scoped "Always allow" for HTTP with preview, leakTarget host, and profile files, but hides HTTP always-allow without preview', () => {
    const withoutPreview = mount(ChatToolApproval, {
      props: {
        toolLabel: 'HTTP request',
        request: {
          approvalId: 'a1',
          toolCallId: 'c1',
          toolName: 'http_request',
          approvalKey: 'http_request:https://api.example.com',
          input: { method: 'GET', url: 'https://api.example.com/v1' },
          alwaysAllow: [
            {
              kind: 'httpOrigin',
              approval: {
                origin: 'https://api.example.com',
                addressClass: 'public',
                access: 'read',
              },
            },
          ],
        },
      },
    })
    expect(withoutPreview.text()).not.toContain('chat.toolAllowAlwaysOrigin')

    const withPreview = mount(ChatToolApproval, {
      props: {
        toolLabel: 'HTTP request',
        request: {
          approvalId: 'a2',
          toolCallId: 'c2',
          toolName: 'http_request',
          approvalKey: 'http_request:https://api.example.com',
          input: { method: 'GET', url: 'https://api.example.com/v1' },
          preview: {
            kind: 'http-request',
            request: {
              handle: 'h1',
              method: 'GET',
              url: 'https://api.example.com/v1',
              origin: 'https://api.example.com',
              addressClass: 'public',
              isEncrypted: true,
              headers: [],
              bodyBytes: 0,
              secretVariables: [],
            },
          },
          alwaysAllow: [
            {
              kind: 'httpOrigin',
              approval: {
                origin: 'https://api.example.com',
                addressClass: 'public',
                access: 'read',
              },
            },
          ],
        },
      },
    })
    expect(withPreview.text()).toContain('chat.toolAllowAlwaysOriginRead')
    expect(withPreview.text()).toContain('https://api.example.com')

    const withWritePreview = mount(ChatToolApproval, {
      props: {
        toolLabel: 'HTTP request',
        request: {
          approvalId: 'a2w',
          toolCallId: 'c2w',
          toolName: 'http_request',
          approvalKey: 'http_request:https://api.example.com',
          input: { method: 'POST', url: 'https://api.example.com/v1' },
          preview: {
            kind: 'http-request',
            request: {
              handle: 'h2',
              method: 'POST',
              url: 'https://api.example.com/v1',
              origin: 'https://api.example.com',
              addressClass: 'public',
              isEncrypted: true,
              headers: [],
              bodyBytes: 0,
              secretVariables: [],
            },
          },
          alwaysAllow: [
            {
              kind: 'httpOrigin',
              approval: {
                origin: 'https://api.example.com',
                addressClass: 'public',
                access: 'write',
              },
            },
          ],
        },
      },
    })
    expect(withWritePreview.text()).toContain('chat.toolAllowAlwaysOriginWrite')

    const withSecretOnlyPreview = mount(ChatToolApproval, {
      props: {
        toolLabel: 'HTTP request',
        request: {
          approvalId: 'a2s',
          toolCallId: 'c2s',
          toolName: 'http_request',
          approvalKey: 'http_request:https://api.example.com',
          input: { method: 'GET', url: 'https://api.example.com/v1' },
          preview: {
            kind: 'http-request',
            request: {
              handle: 'h3',
              method: 'GET',
              url: 'https://api.example.com/v1',
              origin: 'https://api.example.com',
              addressClass: 'public',
              isEncrypted: true,
              headers: [],
              bodyBytes: 0,
              secretVariables: ['API_TOKEN'],
            },
          },
          alwaysAllow: [
            {
              kind: 'httpOrigin',
              approval: {
                origin: 'https://api.example.com',
                addressClass: 'public',
                secretVariableIds: ['tok'],
              },
            },
          ],
        },
      },
    })
    expect(withSecretOnlyPreview.text()).toContain('chat.toolAllowAlwaysOrigin')
    expect(withSecretOnlyPreview.text()).not.toContain(
      'chat.toolAllowAlwaysOriginRead'
    )

    const leakHost = mount(ChatToolApproval, {
      props: {
        toolLabel: 'Web fetch',
        request: {
          approvalId: 'a3',
          toolCallId: 'c3',
          toolName: 'web_fetch',
          approvalKey: 'web_fetch:docs.rs',
          input: { url: 'https://docs.rs/serde' },
          leakTarget: 'host:docs.rs',
          alwaysAllow: [{ kind: 'leakTarget', target: 'host:docs.rs' }],
        },
      },
    })
    expect(leakHost.text()).toContain('chat.toolAllowAlwaysHost')
    expect(leakHost.text()).toContain('docs.rs')

    const profileFiles = mount(ChatToolApproval, {
      props: {
        toolLabel: 'Edit file',
        request: {
          approvalId: 'a4',
          toolCallId: 'c4',
          toolName: 'edit_file',
          approvalKey: 'edit_file:workspace',
          input: { path: 'workspace/notes.md' },
          alwaysAllow: [{ kind: 'profileFiles', access: 'write' }],
        },
      },
    })
    expect(profileFiles.text()).toContain('chat.toolAllowAlwaysProfileFiles')
  })

  it('shows HTTP-specific untrusted-content hint for http_request and memory hint for memory tools', () => {
    const httpUntrusted = mount(ChatToolApproval, {
      props: {
        toolLabel: 'HTTP request',
        request: {
          approvalId: 'u1',
          toolCallId: 'cu1',
          toolName: 'http_request',
          approvalKey: 'http_request:https://api.example.com',
          input: { method: 'POST', url: 'https://api.example.com/items' },
          isAfterUntrustedContent: true,
        },
      },
    })
    expect(httpUntrusted.text()).toContain(
      'toolPermissions.untrustedQuestionHttp'
    )
    expect(httpUntrusted.text()).not.toContain(
      'toolPermissions.untrustedQuestion '
    )

    const memoryUntrusted = mount(ChatToolApproval, {
      props: {
        toolLabel: 'Add to memory',
        request: {
          approvalId: 'u2',
          toolCallId: 'cu2',
          toolName: 'memory_add',
          approvalKey: 'core:memory:write',
          input: { file: 'core.md', fact: 'Test' },
          isAfterUntrustedContent: true,
        },
      },
    })
    expect(memoryUntrusted.text()).toContain(
      'toolPermissions.untrustedQuestion'
    )
    expect(memoryUntrusted.text()).not.toContain(
      'toolPermissions.untrustedQuestionHttp'
    )
  })
})
