<template>
  <DropdownMenu
    class="listen-source-picker"
    size="sm"
    placement="top"
    max-trigger-width="12rem"
    :icon="sourceIcon"
    :label="sourceLabel"
    :title="t('listen.sourceLabel')"
    :disabled="disabled"
    :items="items"
    @open-change="onOpenChange"
  />
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import {
  type AudioAppsWatch,
  levelBars,
  watchAudioApps,
} from '../../lib/listen/audio-apps'
import {
  MICROPHONE_AND_SYSTEM_MIX_SOURCE,
  SYSTEM_MIX_SOURCE,
} from '../../lib/listen/listen-model'
import { isModeSwitchKey } from '../../lib/listen/quick-mode-switch'
import { clientLogger } from '../../lib/logger'
import { tauriNetIpc } from '../../lib/net/tauri-net'
import { useDesktopStore } from '../../stores/desktop'
import DropdownMenu, { type DropdownMenuItem } from '../common/DropdownMenu.vue'
import type { AudioApp, CaptureSource } from '@tyco/shared'

const props = defineProps<{
  source: CaptureSource
  /** What the user knows the source's application by, if not listed */
  appLabel?: string
  disabled?: boolean
}>()
const emit = defineEmits<{
  /** `label` is what the user knows the application by */
  (e: 'switch-mode'): void
  (e: 'select', source: CaptureSource, label?: string): void
}>()
const { t } = useI18n()
const desktopStore = useDesktopStore()

const apps = ref<AudioApp[]>([])
let watch: AudioAppsWatch | undefined
let isOpen = false
let generation = 0

const sourceIcon = computed(() => {
  if (props.source.kind === 'application') return 'mdi:application-outline'
  if (props.source.kind === 'microphoneAndSystemMix') return 'mdi:account-voice'
  return 'mdi:volume-high'
})

const sourceLabel = computed(() => {
  if (props.source.kind === 'microphoneAndSystemMix')
    return t('listen.microphoneAndSystemMix')
  if (props.source.kind !== 'application') return t('listen.systemMix')
  const appId = props.source.appId
  return (
    apps.value.find((app) => app.id === appId)?.label ?? props.appLabel ?? appId
  )
})

const items = computed<DropdownMenuItem[]>(() => {
  const list: DropdownMenuItem[] = [
    {
      label: t('listen.systemMix'),
      icon: 'mdi:volume-high',
      selected: props.source.kind === 'systemMix',
      action: () => emit('select', SYSTEM_MIX_SOURCE),
    },
    {
      label: t('listen.microphoneAndSystemMix'),
      icon: 'mdi:account-voice',
      selected: props.source.kind === 'microphoneAndSystemMix',
      action: () => emit('select', MICROPHONE_AND_SYSTEM_MIX_SOURCE),
    },
  ]
  if (desktopStore.desktopState.canListenToApps && !apps.value.length)
    list.push({
      label: t('listen.noPlayingApps'),
      disabled: true,
      action: () => undefined,
    })
  for (const app of desktopStore.desktopState.canListenToApps ? apps.value : [])
    list.push({
      label: `${app.label}  ${levelBars(app.level)}`,
      icon: 'mdi:application-outline',
      selected:
        props.source.kind === 'application' && props.source.appId === app.id,
      action: () =>
        emit('select', { kind: 'application', appId: app.id }, app.label),
    })
  list.push({
    label: t('listen.switchToVoice'),
    icon: 'mdi:microphone',
    separatorBefore: true,
    action: () => emit('switch-mode'),
  })
  return list
})

function stopWatching() {
  watch?.stop()
  watch = undefined
}

/** The streams are followed only while the list is open */
function onOpenChange(open: boolean) {
  isOpen = open
  const run = ++generation
  if (!open) {
    stopWatching()
    apps.value = []
    return
  }
  if (watch || !desktopStore.desktopState.canListenToApps) return
  void watchAudioApps(tauriNetIpc, (next) => {
    if (isOpen && run === generation) apps.value = next
  })
    .then((started) => {
      if (isOpen && run === generation) watch = started
      else started.stop()
    })
    .catch((error: unknown) =>
      clientLogger.error(
        'Could not list the playing applications',
        error,
        'stt'
      )
    )
}

onUnmounted(() => {
  isOpen = false
  generation += 1
  stopWatching()
})
function handleModeSwitch(event: KeyboardEvent) {
  if (props.disabled || !isModeSwitchKey(event)) return
  event.preventDefault()
  emit('switch-mode')
}
onMounted(() => window.addEventListener('keydown', handleModeSwitch))
onUnmounted(() => window.removeEventListener('keydown', handleModeSwitch))
</script>
