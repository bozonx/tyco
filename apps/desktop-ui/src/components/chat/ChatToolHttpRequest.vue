<template>
  <div class="tool-http">
    <div class="tool-http-line">
      <span class="tool-http-method">{{ request.method }}</span>
      <span class="tool-http-url" :title="request.url">{{ request.url }}</span>
    </div>
    <div class="tool-http-meta">
      <Badge :tone="request.addressClass === 'public' ? 'muted' : 'warning'">
        {{ t(ADDRESS_CLASS_KEYS[request.addressClass]) }}
      </Badge>
      <Badge v-if="!request.isEncrypted" tone="warning">
        {{
          request.secretVariables.length
            ? t('chatTools.http.unencryptedSecret')
            : t('chatTools.http.unencrypted')
        }}
      </Badge>
      <Badge
        v-for="name in request.secretVariables"
        :key="name"
        tone="muted"
        :title="t('chatTools.http.secretVariableSent')"
      >
        <AppIcon icon="mdi:lock-outline" size="sm" aria-hidden="true" />
        {{ name }}
      </Badge>
    </div>
    <template v-if="request.headers.length">
      <div class="tool-http-label">{{ t('chatTools.http.headers') }}</div>
      <pre class="tool-http-block">{{ headersText }}</pre>
    </template>
    <template v-if="request.bodyPreview !== undefined">
      <div class="tool-http-label">
        {{ t('chatTools.http.body', { bytes: request.bodyBytes }) }}
      </div>
      <pre class="tool-http-block">{{ request.bodyPreview }}</pre>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import AppIcon from '../common/AppIcon.vue'
import Badge from '../common/Badge.vue'
import type { AddressClass, HttpPreparedInfo } from '@tyco/shared'

const props = defineProps<{ request: HttpPreparedInfo }>()
const { t } = useI18n()

const ADDRESS_CLASS_KEYS: Record<AddressClass, string> = {
  public: 'chatTools.http.classPublic',
  private: 'chatTools.http.classPrivate',
  loopback: 'chatTools.http.classLoopback',
  blocked: 'chatTools.http.classBlocked',
}

const headersText = computed(() =>
  props.request.headers.map(([name, value]) => `${name}: ${value}`).join('\n')
)
</script>

<style scoped>
.tool-http {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}
.tool-http-line {
  display: flex;
  gap: var(--space-sm);
  min-width: 0;
  font-family: var(--font-mono, monospace);
  font-size: var(--text-caption);
}
.tool-http-method {
  font-weight: 600;
}
.tool-http-url {
  overflow: hidden;
  min-width: 0;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.tool-http-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
}
.tool-http-label {
  font-size: var(--text-caption);
  color: var(--app-text-muted);
}
.tool-http-block {
  overflow: auto;
  max-height: 12rem;
  margin: 0;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
