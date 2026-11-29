import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import { createCommand } from '../../lib/commands/command-config'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import { installFakeDesktop } from '../../test/install-fake-desktop'
import FieldSelect from '../common/FieldSelect.vue'
import CommandProfileField from './CommandProfileField.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

describe('CommandProfileField', () => {
  it('switches a profile reference atomically', async () => {
    const desktop = installFakeDesktop()
    desktop.backend.handle('list_ai_profiles', () => [
      {
        id: 'work:writer',
        name: 'Writer',
        memoryMode: 'off' as const,
        projectPermissions: {},
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    await useAiProfilesStore(desktop.pinia).loadAll()
    const command = createCommand('core.profileTask', 'agent')
    command.operationConfig = {
      profileId: 'writer',
      vaultId: 'work',
      prompt: 'Review',
      extraTools: [],
    }
    const wrapper = mount(CommandProfileField, {
      props: { command },
      global: { plugins: [desktop.pinia] },
    })
    await flushPromises()
    expect(wrapper.getComponent(FieldSelect).props('modelValue')).toBe(
      'work:writer'
    )
    wrapper
      .getComponent(FieldSelect)
      .vm.$emit('update:modelValue', 'main-writer')
    expect(wrapper.emitted('update-config')).toEqual([
      [{ profileId: 'main-writer', prompt: 'Review', extraTools: [] }],
    ])
    wrapper.unmount()
    desktop.dispose()
  })
})
