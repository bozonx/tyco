import { isDialogAvailable } from '../lib/app/development-features'
import { createRouter, createMemoryHistory } from 'vue-router'

import { clientLogger } from '../lib/logger'
import { APP_ROUTES } from '../lib/navigation/routes'
import { useDesktopStore } from '../stores/desktop'
import ChatView from '../views/ChatView.vue'
import CorrectionView from '../views/CorrectionView.vue'
import EditorView from '../views/EditorView.vue'
import HistoryView from '../views/HistoryView.vue'
import HomeView from '../views/HomeView.vue'
import SelectionView from '../views/SelectionView.vue'
import ChatPromptsView from '../views/ChatPromptsView.vue'
import FavoritesView from '../views/FavoritesView.vue'
import SettingsView from '../views/SettingsView.vue'
import QuickAiRequestView from '../views/QuickAiRequestView.vue'
import StylingView from '../views/StylingView.vue'
import TransformationView from '../views/TransformationView.vue'
import TranslateView from '../views/TranslateView.vue'
import VoiceCommandsView from '../views/VoiceCommandsView.vue'
import VoiceView from '../views/VoiceView.vue'
import WriteView from '../views/WriteView.vue'

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    {
      path: APP_ROUTES.VOICE_COMMANDS.path,
      name: APP_ROUTES.VOICE_COMMANDS.name,
      component: VoiceCommandsView,
    },
    {
      path: APP_ROUTES.HOME.path,
      name: APP_ROUTES.HOME.name,
      component: HomeView,
    },
    {
      path: APP_ROUTES.EDITOR.path,
      name: APP_ROUTES.EDITOR.name,
      component: EditorView,
    },
    {
      path: APP_ROUTES.HISTORY.path,
      name: APP_ROUTES.HISTORY.name,
      component: HistoryView,
    },
    {
      path: APP_ROUTES.CONFIG.path,
      name: APP_ROUTES.CONFIG.name,
      component: SettingsView,
    },
    {
      path: APP_ROUTES.CHAT.path,
      name: APP_ROUTES.CHAT.name,
      component: ChatView,
      props: true,
    },
    {
      path: APP_ROUTES.DIALOG.path,
      name: APP_ROUTES.DIALOG.name,
      // an optional mode: its view loads only when opened
      component: () => import('../views/DialogView.vue'),
      beforeEnter: () =>
        !isDialogAvailable(useDesktopStore().userConfig)
          ? APP_ROUTES.HOME.path
          : true,
    },
    {
      path: APP_ROUTES.WRITE.path,
      name: APP_ROUTES.WRITE.name,
      component: WriteView,
    },
    {
      path: APP_ROUTES.VOICE.path,
      name: APP_ROUTES.VOICE.name,
      component: VoiceView,
    },
    {
      path: APP_ROUTES.CORRECTION.path,
      name: APP_ROUTES.CORRECTION.name,
      component: CorrectionView,
    },
    {
      path: APP_ROUTES.TRANSLATE.path,
      name: APP_ROUTES.TRANSLATE.name,
      component: TranslateView,
    },
    {
      path: APP_ROUTES.STYLING.path,
      name: APP_ROUTES.STYLING.name,
      component: StylingView,
    },
    {
      path: APP_ROUTES.TRANSFORMATION.path,
      name: APP_ROUTES.TRANSFORMATION.name,
      component: TransformationView,
    },
    {
      path: APP_ROUTES.QUICK_AI_REQUEST.path,
      name: APP_ROUTES.QUICK_AI_REQUEST.name,
      component: QuickAiRequestView,
      props: { inputMode: 'text' },
    },
    {
      path: APP_ROUTES.VOICE_QUICK_AI_REQUEST.path,
      name: APP_ROUTES.VOICE_QUICK_AI_REQUEST.name,
      component: QuickAiRequestView,
      props: { inputMode: 'voice' },
    },
    {
      path: APP_ROUTES.CHAT_PROMPTS.path,
      name: APP_ROUTES.CHAT_PROMPTS.name,
      component: ChatPromptsView,
    },
    {
      path: APP_ROUTES.FAVORITES.path,
      name: APP_ROUTES.FAVORITES.name,
      component: FavoritesView,
    },
    {
      path: APP_ROUTES.SELECT.path,
      name: APP_ROUTES.SELECT.name,
      component: SelectionView,
    },
  ],
})

router.beforeEach((to) => {
  if (
    to.path === APP_ROUTES.VOICE_COMMANDS.path &&
    !useDesktopStore().userConfig.isInDevelopment
  ) {
    return APP_ROUTES.HOME.path
  }
  if (
    to.path === APP_ROUTES.CHAT.path &&
    to.query.profile &&
    !useDesktopStore().userConfig.isInDevelopment
  ) {
    return APP_ROUTES.CHAT.path
  }
  return true
})

router.onError((error) => {
  clientLogger.error('Navigation error', error, 'router')
})

export default router
