import { computed, type Ref } from 'vue'

import {
  DEFAULT_ACTION_PAGES,
  type MainActionConfig,
  PROFILE_ACTION_KINDS,
  STANDARD_ACTION_IDS,
  type StandardActionId,
} from '@tyco/shared'

import {
  type MainActionChoice,
  type MainActionGroup,
  buildMainActionOptions,
  commandGroup,
  mainActionOptionId,
  pluginActionGroup,
  standardActionGroup,
} from '../lib/action-menu/main-action-options'
import { isMainActionVisible } from '../lib/action-menu/main-actions'
import {
  chatPromptLabel,
  describeChatPrompts,
} from '../lib/chat-prompts/chat-prompts'
import { normalizeCommands } from '../lib/commands/command-config'
import { commandLabel, isMenuCommand } from '../lib/commands/command-runtime'
import { isPluginVisible } from '../lib/plugins/development-plugins'
import { resolveInstalledPlugins } from '../lib/plugins/plugin-settings'
import { slotList } from '../lib/shortcut-slots/shortcut-slots'
import { slotItemLabel } from '../lib/shortcut-slots/slot-library'
import { translationLanguageLabel } from '../lib/translation/translation-languages'
import { useActionMenuStore } from '../stores/action-menu'
import { useAiProfilesStore } from '../stores/ai-profiles'
import { usePluginRuntimeStore } from '../stores/plugin-runtime'
import { useOperationsStore } from '../stores/operations'
import { useI18n } from './use-i18n'
import { useSettingsContext } from './use-settings-context'
import { entityLabel } from '../lib/ai-profiles/workspace-groups'
import {
  configProfileFields,
  configProfileKey,
} from '../lib/ai-profiles/profile-ref'

const OPENS_DIALOG = new Set<StandardActionId>([
  'translationMenu',
  'transformationMenu',
  'stylingMenu',
  'chatPromptsMenu',
  'favoritesMenu',
  'quickAiRequest',
  'voiceQuickAiRequest',
  'screenshotQuickAiRequest',
  'screenshotToCurrentChat',
  'voiceScreenshotQuickAiRequest',
  'voiceCommands',
])

export function useMainActionChoices(
  slots: Ref<readonly (MainActionConfig | null)[]>
) {
  const { t, locale } = useI18n()
  const { draft: userConfig } = useSettingsContext()
  const { pluginFactories } = usePluginRuntimeStore()
  const actionMenuStore = useActionMenuStore()
  const aiProfilesStore = useAiProfilesStore()
  const operationsStore = useOperationsStore()

  const commands = computed(() => normalizeCommands(userConfig.value.commands))

  const optionId = mainActionOptionId

  const languages = computed(() => [
    ...new Set([
      ...slotList(userConfig.value.translation.targetLanguages).filter(
        (language): language is string => !!language
      ),
      ...slots.value.flatMap((slot) =>
        slot?.type === 'translation' ? [slot.language] : []
      ),
    ]),
  ])

  const transformations = computed(() =>
    userConfig.value.transformations.items.filter((item) => item.rule.trim())
  )

  const styling = computed(() =>
    userConfig.value.styling.items.filter((item) => item.rule.trim())
  )

  const prompts = computed(() =>
    describeChatPrompts(userConfig.value.chatPrompts.items, {
      profiles: aiProfilesStore.profiles,
      areProfilesLoaded: aiProfilesStore.areProfilesLoaded,
      confirmedMissingProfileIds: aiProfilesStore.confirmedMissingProfileIds,
      connectedWorkspaceIds: aiProfilesStore.connectedWorkspaceIds,
    })
  )

  const actionPages = computed(() => {
    const pages = userConfig.value.actionPages
    return pages && pages.length > 0 ? pages : DEFAULT_ACTION_PAGES
  })

  const canOfferGroup = (group: MainActionGroup) =>
    group.kind !== 'plugin' ||
    isPluginVisible(group.plugin, userConfig.value.isInDevelopment)

  const isVisible = (action: MainActionConfig) =>
    isMainActionVisible(action, userConfig.value)

  const availableActions = computed((): MainActionChoice[] =>
    (
      [
        ...aiProfilesStore.profiles.flatMap((entry) => {
          // the workspace is named when another profile has the same name
          const profile = {
            ...entry,
            name: entityLabel(
              entry,
              aiProfilesStore.profiles,
              aiProfilesStore.workspaces,
              t('settings.aiWorkspaces.main')
            ),
          }
          return PROFILE_ACTION_KINDS.map((action) => ({
            config: {
              type: 'profile' as const,
              ...configProfileFields(profile.id),
              action,
            },
            name:
              action === 'chat'
                ? `${t('action.askInCurrentChat')}: ${profile.name}`
                : `${t(`action.${action}`)}: ${profile.name}${action === 'askInNewChat' ? '' : '…'}`,
            group: { kind: 'profile' as const, profileId: profile.id },
          }))
        }),
        ...prompts.value.map((view) => ({
          config: { type: 'chatPrompt' as const, promptId: view.prompt.id },
          name: t('chatPrompts.actionName', { prompt: view.label }),
          group: view.runProfileId
            ? { kind: 'profile' as const, profileId: view.runProfileId }
            : { kind: 'chatPrompts' as const },
        })),
        ...STANDARD_ACTION_IDS.map((actionId) => ({
          config: { type: 'standard' as const, actionId },
          name:
            actionId === 'directCorrection'
              ? t('settings.hotkeyActions.selectionCorrection')
              : actionId === 'openEditor'
                ? t('nav.editor')
                : actionId === 'openHistory'
                  ? t('nav.history')
                  : actionId === 'openSettings'
                    ? t('nav.settings')
                    : actionId === 'openDialog'
                      ? t('nav.dialog')
                      : actionId === 'quickInput'
                        ? t('settings.hotkeyActions.quickInput')
                        : actionId === 'voiceInput'
                          ? t('menu.voiceInput')
                          : actionId === 'listen'
                            ? t('listen.title')
                            : OPENS_DIALOG.has(actionId)
                              ? `${t(`action.${actionId}`)}…`
                              : t(`action.${actionId}`),
          group: standardActionGroup(actionId),
        })),
        ...actionPages.value.map((_, index) => ({
          config: { type: 'actionPage' as const, pageIndex: index },
          name: t('settings.actionPage', { page: index + 1 }),
          group: { kind: 'actionPages' as const },
        })),
        ...languages.value.map((language) => ({
          config: { type: 'translation' as const, language },
          name: translationLanguageLabel(language, locale?.value ?? 'en-US'),
          group: { kind: 'translation' as const },
        })),
        ...transformations.value.map((item) => ({
          config: {
            type: 'transformation' as const,
            transformationId: item.id,
          },
          name: slotItemLabel(item),
          group: { kind: 'transformation' as const },
        })),
        ...styling.value.map((item) => ({
          config: { type: 'styling' as const, stylingId: item.id },
          name: slotItemLabel(item),
          group: { kind: 'styling' as const },
        })),
        ...actionMenuStore
          .getRegisteredActions()
          .filter((action) =>
            canOfferGroup(
              pluginActionGroup(action.id ?? '', action.ownerPluginId)
            )
          )
          .flatMap((action) =>
            action.id
              ? [
                  {
                    config: { type: 'plugin' as const, actionId: action.id },
                    name: action.labelKey
                      ? t(action.labelKey)
                      : (action.label ?? action.name ?? action.id),
                    group: pluginActionGroup(action.id, action.ownerPluginId),
                  },
                ]
              : []
          ),
        ...commands.value
          .filter(
            (command) =>
              canOfferGroup(commandGroup(command, operationsStore)) &&
              isMenuCommand(command, operationsStore)
          )
          .map((command) => ({
            config: { type: 'command' as const, commandId: command.id },
            name: commandLabel(command),
            group: commandGroup(command, operationsStore),
          })),
      ] satisfies MainActionChoice[]
    ).filter((choice) => isVisible(choice.config))
  )

  const pluginLabels = computed(
    () =>
      new Map(
        resolveInstalledPlugins(pluginFactories, userConfig.value).map(
          (plugin) => [
            plugin.pluginId,
            plugin.labelKey
              ? t(plugin.labelKey)
              : plugin.label || plugin.pluginId,
          ]
        )
      )
  )

  function groupLabel(group: MainActionGroup): string {
    switch (group.kind) {
      case 'basic':
        return t('settings.mainActionGroups.basic')
      case 'actionPages':
        return t('settings.mainActionGroups.actionPages')
      case 'askAi':
        return t('quickAiRequest.defaultProfile')
      case 'profile': {
        const profile = aiProfilesStore.getProfile(group.profileId)
        return profile
          ? `${t('settings.chatPromptProfile')}: ${profile.name}`
          : t('settings.mainActionGroups.profiles')
      }
      case 'profiles':
        return t('settings.mainActionGroups.profiles')
      case 'chatPrompts':
        return t('settings.mainActionGroups.chatPrompts')
      case 'translation':
        return t('settings.mainActionGroups.translation')
      case 'aiCommands':
        return t('settings.mainActionGroups.aiCommands')
      case 'transformation':
        return t('settings.mainActionGroups.transformation')
      case 'styling':
        return t('settings.mainActionGroups.styling')
      case 'commands':
        return t('settings.mainActionGroups.commands')
      case 'unavailable':
        return t('settings.mainActionGroups.unavailable')
      case 'plugin':
        return pluginLabels.value.get(group.plugin) ?? group.plugin
    }
  }

  function unavailableName(slot: MainActionConfig): string {
    if (slot.type === 'profileChat') {
      const profile = aiProfilesStore.getProfile(configProfileKey(slot))
      return profile
        ? `${t('action.askInCurrentChat')}: ${profile.name}`
        : t('settings.mainActionProfileRemoved')
    }
    if (slot.type === 'profile') {
      const profile = aiProfilesStore.getProfile(configProfileKey(slot))
      const actionName =
        slot.action === 'chat'
          ? t('action.askInCurrentChat')
          : t(`action.${slot.action}`)
      return profile
        ? `${profile.name} — ${actionName}`
        : t('settings.mainActionProfileRemoved')
    }
    if (slot.type === 'actionPage') {
      return t('settings.actionPage', { page: slot.pageIndex + 1 })
    }
    if (slot.type === 'transformation') {
      const item = userConfig.value.transformations.items.find(
        (entry) => entry.id === slot.transformationId
      )
      return item
        ? item.name.trim() || t('settings.mainActionTransformationRemoved')
        : t('settings.mainActionTransformationRemoved')
    }
    if (slot.type === 'styling') {
      const item = userConfig.value.styling.items.find(
        (entry) => entry.id === slot.stylingId
      )
      return item
        ? item.name.trim() || t('settings.mainActionStylingRemoved')
        : t('settings.mainActionStylingRemoved')
    }
    if (slot.type === 'chatPrompt') {
      const prompt = userConfig.value.chatPrompts.items.find(
        (item) => item.id === slot.promptId
      )
      return prompt
        ? t('chatPrompts.actionName', { prompt: chatPromptLabel(prompt) })
        : t('settings.mainActionPromptRemoved')
    }
    if (slot.type === 'translation') return slot.language
    if (slot.type === 'standard' && slot.actionId === 'openDialog')
      return t('nav.dialog')
    if (slot.type !== 'command') return slot.actionId
    const command = commands.value.find((item) => item.id === slot.commandId)
    return t('commands.unavailableInMenu', {
      name: command ? commandLabel(command) : slot.commandId,
    })
  }

  const actionOptions = computed(() =>
    buildMainActionOptions({
      choices: availableActions.value,
      slots: slots.value.filter((slot) => slot && isVisible(slot)),
      unavailableName,
      groupLabel,
    })
  )

  return {
    availableActions,
    actionOptions,
    commands,
    operationsStore,
    optionId,
    isVisible,
    groupLabel,
    unavailableName,
  }
}
