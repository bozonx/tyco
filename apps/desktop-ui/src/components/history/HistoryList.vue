<template>
  <div class="history-list" @play.capture="pauseOtherPlayers">
    <slot name="notice" />

    <div v-if="$slots.search" class="history-header-row">
      <div class="history-search-col">
        <slot name="search" />
      </div>
    </div>

    <div v-if="isLoading" class="history-loading" aria-busy="true" />

    <StateMessage
      v-else-if="filtered.length === 0"
      class="history-empty"
      :icon="isNarrowed ? 'mdi:text-search' : 'mdi:history'"
      :title="isNarrowed ? t('history.nothingFound') : t('history.empty')"
      :message="!isNarrowed ? emptyHint : undefined"
    />

    <template v-else>
      <div ref="scroller" class="history-items">
        <section v-for="group in groups" :key="group.key" class="history-group">
          <h3 class="history-group-title">
            {{ group.labelKey ? t(group.labelKey) : group.label }}
          </h3>
          <div class="history-group-items">
            <HistoryListItemView
              v-for="item in group.items"
              :key="item.id"
              :item="item"
              :expanded="expandedIds.has(item.id)"
              :original-shown="originalShownIds.has(item.id)"
              @toggle-expanded="toggleItem(expandedIds, item.id)"
              @toggle-original="toggleItem(originalShownIds, item.id)"
              :actions="actions"
              :original-actions="originalActions"
              @action="(actionId, item) => emit('action', actionId, item)"
            />
          </div>
        </section>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useNow } from '../../composables/use-now'
import { groupByDay } from '../../lib/history/history-list'
import type {
  HistoryListAction,
  HistoryListItem,
} from '../../lib/history/history-list-types'
import { createHistorySearch } from '../../lib/history/history-search'
import StateMessage from '../common/StateMessage.vue'
import HistoryListItemView from './HistoryListItem.vue'

const { t, locale } = useI18n()

export type {
  HistoryListItem,
  HistoryListItemFile,
  HistoryListAction,
} from '../../lib/history/history-list-types'

const emit = defineEmits<{
  (e: 'open', item: HistoryListItem): void
  (e: 'action', actionId: string, item: HistoryListItem): void
}>()

const props = withDefaults(
  defineProps<{
    items: HistoryListItem[]
    selectedId?: string
    searchQuery?: string
    openTitle?: string
    actions?: HistoryListAction[]
    /** Shown next to an expanded `original`. */
    originalActions?: HistoryListAction[]
    emptyHint?: string
    /** `items` are narrowed by a filter of the caller */
    isFiltered?: boolean
    /** The items have not arrived yet: show neither the list nor "empty". */
    isLoading?: boolean
  }>(),
  {
    searchQuery: '',
    openTitle: '',
    actions: () => [],
    originalActions: () => [],
    emptyHint: '',
    isFiltered: false,
    isLoading: false,
  }
)
const isNarrowed = computed(
  () => Boolean(props.searchQuery?.trim()) || props.isFiltered
)

/** One recording plays at a time: starting one pauses the others */
function pauseOtherPlayers(event: Event) {
  const root = event.currentTarget
  if (!(root instanceof HTMLElement)) return
  for (const media of root.querySelectorAll('audio, video'))
    if (media !== event.target) (media as HTMLMediaElement).pause()
}
const scroller = ref<HTMLElement | null>(null)
const expandedIds = ref(new Set<string>())
watch(
  () => props.selectedId,
  (id) => {
    if (id) expandedIds.value.add(id)
  },
  { immediate: true }
)
watch(
  () =>
    [
      scroller.value,
      props.items.some((item) => item.id === props.selectedId) &&
        props.selectedId,
    ] as const,
  ([container, id]) => {
    if (!container || !id) return
    const row = Array.from(
      container.querySelectorAll<HTMLElement>('[data-history-id]')
    ).find((element) => element.dataset.historyId === id)
    row?.scrollIntoView?.({ block: 'nearest' })
  },
  { flush: 'post' }
)
const originalShownIds = ref(new Set<string>())
function toggleItem(items: Set<string>, id: string) {
  if (items.has(id)) items.delete(id)
  else items.add(id)
}

const filtered = computed(() => {
  const search = createHistorySearch(props.searchQuery ?? '')

  if (search.isEmpty) return props.items

  return props.items.filter((item) =>
    search.matches([item.value, item.original?.text, item.searchText])
  )
})

const now = useNow()
const groups = computed(() =>
  groupByDay(filtered.value, (item) => item.time ?? 0, now.value, locale.value)
)
</script>

<style scoped>
.history-loading {
  flex: 1;
}

.history-list {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.history-header-row {
  display: flex;
  align-items: center;
  min-height: 2.25rem;
  margin-bottom: var(--space-lg);
  padding: 0 var(--space-xs);
}

.history-search-col {
  flex: 1 1 0;
  min-width: 0;
}

.history-items {
  flex: 1;
  min-height: 0;
  padding-right: var(--space-xs);
  overflow-y: auto;
  overscroll-behavior: contain;
}

.history-group + .history-group {
  margin-top: var(--space-md);
}

.history-group-title {
  margin: 0 0 var(--space-xs);
  padding: 0 var(--space-xs);
  font-size: var(--text-caption);
  font-weight: 600;
  color: var(--app-text-muted);
  letter-spacing: 0.02em;
}

.history-group-items {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
  margin: 0;
  padding: 0;
}
</style>
