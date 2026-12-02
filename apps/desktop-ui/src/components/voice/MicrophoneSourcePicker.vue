<template>
  <DropdownMenu
    size="sm"
    placement="top"
    icon="mdi:microphone"
    :label="label"
    :disabled="disabled"
    :items="items"
    @open-change="loadDevices"
  />
</template>
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { isModeSwitchKey } from '../../lib/listen/quick-mode-switch'
import { tauriNetIpc } from '../../lib/net/tauri-net'
import { listInputDevices } from '../../lib/stt/input-devices'
import { useDesktopStore } from '../../stores/desktop'
import DropdownMenu from '../common/DropdownMenu.vue'
import type { AudioInputDevice } from '@tyco/shared'

const props = defineProps<{ microphoneId?: string; disabled?: boolean }>()
const emit = defineEmits<{
  (e: 'select', id: string): void
  (e: 'switch'): void
}>()
const { t } = useI18n()
const desktop = useDesktopStore()
const devices = ref<AudioInputDevice[]>([])
/** The saved microphone's name while the list is not loaded or lacks it */
const savedLabel = computed(() =>
  props.microphoneId &&
  props.microphoneId === desktop.userConfig.stt.microphoneId
    ? desktop.userConfig.stt.microphoneLabel
    : undefined
)
const label = computed(
  () =>
    devices.value.find((device) => device.id === props.microphoneId)?.label ||
    savedLabel.value ||
    props.microphoneId ||
    t('settings.microphoneSystemDefault')
)
const items = computed(() => [
  {
    label: t('settings.microphoneSystemDefault'),
    icon: 'mdi:microphone',
    selected: !props.microphoneId,
    action: () => emit('select', ''),
  },
  ...devices.value.map((device) => ({
    label: device.label,
    icon: 'mdi:microphone',
    selected: props.microphoneId === device.id,
    action: () => emit('select', device.id),
  })),
  {
    label: t('listen.switchToListen'),
    icon: 'mdi:volume-high',
    separatorBefore: true,
    disabled: !desktop.desktopState.canListen,
    action: () => emit('switch'),
  },
])
let loadGeneration = 0
async function loadDevices(open: boolean) {
  const run = ++loadGeneration
  if (!open) return
  try {
    const listed = await listInputDevices(tauriNetIpc)
    if (run === loadGeneration) devices.value = listed
  } catch {
    if (run === loadGeneration) devices.value = []
  }
}
function handleModeSwitch(event: KeyboardEvent) {
  if (
    props.disabled ||
    !desktop.desktopState.canListen ||
    !isModeSwitchKey(event)
  )
    return
  event.preventDefault()
  emit('switch')
}
onMounted(() => window.addEventListener('keydown', handleModeSwitch))
onUnmounted(() => window.removeEventListener('keydown', handleModeSwitch))
</script>
