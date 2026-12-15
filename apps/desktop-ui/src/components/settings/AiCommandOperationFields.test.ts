import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import { useAiProfilesStore } from '../../stores/ai-profiles'
import { createCommand } from '../../lib/commands/command-config'
import { installFakeDesktop } from '../../test/install-fake-desktop'
import ConfirmModal from '../common/ConfirmModal.vue'
import FieldSelect from '../common/FieldSelect.vue'
import AiCommandAddToolModal from './AiCommandAddToolModal.vue'
import AiCommandOperationFields from './AiCommandOperationFields.vue'
import type { ToolRef } from '@tyco/shared'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, string>) => {
      if (params?.name) return `${key}:${params.name}`
      return key
    },
  }),
}))

vi.mock('../../composables/use-plugin-tool-sources', () => ({
  usePluginToolSources: () => ({ value: [] }),
}))

describe('AiCommandOperationFields', () => {
  it.each(['core.aiTask', 'core.profileTask'])(
    'omits project creation from the tool picker for %s',
    (operationId) => {
      const desktop = installFakeDesktop()
      const wrapper = mount(AiCommandOperationFields, {
        props: { command: createCommand(operationId, 'agent'), warnings: [] },
        global: { plugins: [desktop.pinia], stubs: { ConfirmModal: true } },
      })
      const groups = wrapper
        .getComponent(AiCommandAddToolModal)
        .props('candidateGroups')
      expect(
        groups.flatMap((group) => group.items.map(({ ref }) => ref))
      ).not.toContainEqual(
        expect.objectContaining({ sourceKind: 'core', sourceId: 'projects' })
      )
      wrapper.unmount()
      desktop.dispose()
    }
  )

  it('configures profile files, projects and tools independently for a profile command', async () => {
    const desktop = installFakeDesktop()
    const profile = {
      id: 'work:writer',
      name: 'Writer',
      memoryMode: 'off' as const,
      projectPermissions: {},
      tools: { sources: {}, tools: { 'core:web:web_fetch': 'ask' as const } },
      createdAt: 1,
      updatedAt: 1,
    }
    desktop.backend.handle('list_ai_profiles', () => [profile])
    desktop.backend.handle('list_ai_file_roots', () => [
      {
        path: 'projects/docs',
        name: 'Docs',
        read: 'allow',
        write: 'deny',
        delete: 'deny',
      },
      {
        path: 'projects/ask-write',
        name: 'AskWrite',
        read: 'allow',
        write: 'ask',
        delete: 'ask',
      },
      {
        path: 'projects/ask-delete',
        name: 'AskDelete',
        read: 'allow',
        write: 'allow',
        delete: 'ask',
      },
    ])
    const profiles = useAiProfilesStore(desktop.pinia)
    await profiles.loadAll()
    const command = createCommand('core.profileTask', 'agent')
    command.operationConfig = {
      profileId: 'writer',
      vaultId: 'work',
      prompt: 'Review',
      tools: [],
    }
    const wrapper = mount(AiCommandOperationFields, {
      props: { command, warnings: [] },
      global: { plugins: [desktop.pinia], stubs: { ConfirmModal: true } },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('commands.profileContextNote')
    expect(wrapper.text()).toContain('Docs')

    const [files, project, askWriteProject, askDeleteProject] =
      wrapper.findAllComponents(FieldSelect)
    expect(files!.props('modelValue')).toBe('read')
    expect(files!.props('options').map(({ id }) => id)).toEqual([
      'none',
      'read',
      'write',
      'full',
    ])
    expect(project!.props('modelValue')).toBe('none')
    expect(project!.props('options').map(({ id }) => id)).toEqual([
      'none',
      'read',
    ])
    expect(askWriteProject!.props('options').map(({ id }) => id)).toEqual([
      'none',
      'read',
    ])
    expect(askDeleteProject!.props('options').map(({ id }) => id)).toEqual([
      'none',
      'read',
      'write',
    ])

    const modal = wrapper.getComponent(AiCommandAddToolModal)
    expect(
      modal.props('candidateGroups').find(({ id }) => id === 'http')?.items
    ).toMatchObject([{ ref: { toolName: 'http_request' } }])
    const web = modal
      .props('candidateGroups')
      .find((group: { id: string }) => group.id === 'web')!
    const fetchItem = web.items.find(
      (item: { ref: ToolRef }) => item.ref.toolName === 'web_fetch'
    )!
    modal.vm.$emit('add', fetchItem.ref)
    expect(wrapper.emitted('update')).toEqual([
      [
        'tools',
        [{ sourceKind: 'core', sourceId: 'web', toolName: 'web_fetch' }],
      ],
    ])
    wrapper.unmount()
    desktop.dispose()
  })

  it('shows empty state when no tools are added', () => {
    const desktop = installFakeDesktop()
    const command = createCommand('core.aiTask', 'agent')
    const wrapper = mount(AiCommandOperationFields, {
      props: {
        command: {
          ...command,
          operationConfig: { ...command.operationConfig, tools: [] },
        },
        warnings: [],
      },
      global: { stubs: { AiCommandAddToolModal: true, ConfirmModal: true } },
    })

    expect(wrapper.text()).not.toContain('commands.aiNoTools')
    expect(wrapper.find('.field-row-action button').text()).toContain(
      'commands.aiAddTool'
    )
    expect(wrapper.find('input[type="number"]').exists()).toBe(false)

    wrapper.unmount()
    desktop.dispose()
  })

  it('opens add tool modal when clicking add button and handles adding a tool', async () => {
    const desktop = installFakeDesktop()
    const command = createCommand('core.aiTask', 'agent')
    const wrapper = mount(AiCommandOperationFields, {
      props: {
        command: {
          ...command,
          operationConfig: { ...command.operationConfig, tools: [] },
        },
        warnings: [],
      },
      global: {
        stubs: {
          AiCommandAddToolModal: {
            props: ['open', 'candidateGroups', 'isSelected'],
            template:
              '<div v-if="open" class="modal-stub"><button class="add-btn" @click="$emit(\'add\', { sourceKind: \'core\', sourceId: \'web\', toolName: \'web_search\' })">Add</button></div>',
          },
          ConfirmModal: true,
        },
      },
    })

    const addBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('commands.aiAddTool'))!
    await addBtn.trigger('click')

    expect(wrapper.find('.modal-stub').exists()).toBe(true)

    await wrapper.find('.add-btn').trigger('click')

    expect(wrapper.emitted('update')?.at(-1)).toEqual([
      'tools',
      [{ sourceKind: 'core', sourceId: 'web', toolName: 'web_search' }],
    ])

    wrapper.unmount()
    desktop.dispose()
  })

  it('offers HTTP requests among the tools', () => {
    const desktop = installFakeDesktop()
    const command = createCommand('core.aiTask', 'agent')
    const wrapper = mount(AiCommandOperationFields, {
      props: {
        command: {
          ...command,
          operationConfig: { ...command.operationConfig, tools: [] },
        },
        warnings: [],
      },
      global: { stubs: { AiCommandAddToolModal: true, ConfirmModal: true } },
    })

    const groups = wrapper
      .findComponent({ name: 'AiCommandAddToolModal' })
      .props('candidateGroups') as { id: string; items: { ref: ToolRef }[] }[]
    expect(
      groups.find((group) => group.id === 'http')?.items.map((item) => item.ref)
    ).toEqual([
      { sourceKind: 'core', sourceId: 'http', toolName: 'http_request' },
    ])

    wrapper.unmount()
    desktop.dispose()
  })

  it('displays added tools and requests confirmation on removal', async () => {
    const desktop = installFakeDesktop()
    const command = createCommand('core.aiTask', 'agent')
    const webRef: ToolRef = {
      sourceKind: 'core',
      sourceId: 'web',
      toolName: 'web_search',
    }
    const wrapper = mount(AiCommandOperationFields, {
      props: {
        command: {
          ...command,
          operationConfig: { ...command.operationConfig, tools: [webRef] },
        },
        warnings: [],
      },
      global: {
        stubs: {
          AiCommandAddToolModal: true,
          BaseDialog: { template: '<div><slot /></div>' },
        },
      },
    })

    expect(wrapper.find('.ai-tool-row').exists()).toBe(true)
    expect(wrapper.text()).toContain('chatTools.web.searchLabel')

    const confirmModalBefore = wrapper.findComponent(ConfirmModal)
    expect(confirmModalBefore.props('open')).toBe(false)

    const deleteBtn = wrapper.get(
      '.ai-tool-row button[aria-label="common.delete"]'
    )
    await deleteBtn.trigger('click')

    const confirmModal = wrapper.findComponent(ConfirmModal)
    expect(confirmModal.props('open')).toBe(true)
    expect(confirmModal.props('title')).toBe(
      'commands.aiRemoveToolConfirmTitle'
    )
    expect(confirmModal.props('message')).toContain('chatTools.web.searchLabel')

    // Cancel removal
    confirmModal.vm.$emit('cancel')
    await wrapper.vm.$nextTick()
    expect(confirmModal.props('open')).toBe(false)
    expect(wrapper.emitted('update')).toBeUndefined()

    // Open again and confirm removal
    await deleteBtn.trigger('click')
    expect(confirmModal.props('open')).toBe(true)

    confirmModal.vm.$emit('confirm')
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('update')?.at(-1)).toEqual(['tools', []])

    wrapper.unmount()
    desktop.dispose()
  })

  it('displays unavailable tools and removes them when confirmed', async () => {
    const desktop = installFakeDesktop()
    const command = createCommand('core.aiTask', 'agent')
    const unavailableRef: ToolRef = {
      sourceKind: 'plugin',
      sourceId: 'missing-plugin',
      toolName: 'doSomething',
    }
    const wrapper = mount(AiCommandOperationFields, {
      props: {
        command: {
          ...command,
          operationConfig: {
            ...command.operationConfig,
            tools: [unavailableRef],
          },
        },
        warnings: [],
      },
      global: {
        stubs: {
          AiCommandAddToolModal: true,
          BaseDialog: { template: '<div><slot /></div>' },
        },
      },
    })

    expect(wrapper.text()).toContain('commands.aiToolsUnavailable')
    expect(wrapper.text()).toContain('doSomething')
    expect(wrapper.text()).toContain('commands.aiToolUnavailable')

    const deleteBtn = wrapper.get(
      '.ai-tool-row button[aria-label="common.delete"]'
    )
    await deleteBtn.trigger('click')

    const confirmModal = wrapper.findComponent(ConfirmModal)
    expect(confirmModal.props('open')).toBe(true)
    expect(confirmModal.props('message')).toContain('doSomething')

    confirmModal.vm.$emit('confirm')
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('update')?.at(-1)).toEqual(['tools', []])

    wrapper.unmount()
    desktop.dispose()
  })
})
