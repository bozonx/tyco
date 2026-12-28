import type {
  BillingSttModel,
  BillingSttProtocol,
  SttConfig,
  SttProvider,
} from '@tyco/shared'

import { billingSttEndpointUrl } from './billing-stt-models'

/** Wire protocol used by the active speech recognition backend */
export type SttProtocol = BillingSttProtocol | 'sherpaOnnx'

/** What dictation runs on: the chosen provider with its settings */
export interface SttModel {
  provider: SttProvider
  /** Upstream wire protocol (`deepgram`, `google`, or `sherpaOnnx`) */
  protocol: SttProtocol
  /** The model id sent to the provider / gateway */
  modelId: string
  /** See `BillingSttSettings.language`; absent for models without a choice */
  language?: string
  /** The WebSocket address of the Billing gateway endpoint or self-hosted server */
  baseUrl?: string
}

/** A sherpa-onnx server runs the one model it was started with */
const SHERPA_ONNX_MODEL_ID = 'sherpa-onnx'

function inferBillingSttProtocol(
  modelId: string
): BillingSttProtocol | undefined {
  const normalized = modelId.trim().toLowerCase()
  if (normalized.startsWith('google/')) return 'google'
  if (normalized.startsWith('deepgram/')) return 'deepgram'
  return undefined
}

export function activeBillingSttModel(
  stt: SttConfig | undefined
): BillingSttModel | undefined {
  const billing = stt?.providers?.billing
  const id = billing?.modelId?.trim()
  if (!id) return undefined
  return billing?.models?.find((model) => model.id === id)
}

export function activeSttProtocol(
  stt: SttConfig | undefined
): SttProtocol | undefined {
  if (!stt) return undefined
  if (stt.provider === 'sherpaOnnx') return 'sherpaOnnx'
  const selected = activeBillingSttModel(stt)
  if (selected) return selected.protocol
  return inferBillingSttProtocol(stt.providers?.billing?.modelId ?? '')
}

export function isDeepgramStt(stt: SttConfig | undefined): boolean {
  return activeSttProtocol(stt) === 'deepgram'
}

export function isGeminiLiveStt(stt: SttConfig | undefined): boolean {
  return activeSttProtocol(stt) === 'google'
}

/** The model dictation uses, by the provider chosen in the settings */
export function activeSttModel(
  config: SttConfig,
  billingBaseUrl?: string
): SttModel {
  if (config.provider === 'sherpaOnnx') {
    return {
      provider: 'sherpaOnnx',
      protocol: 'sherpaOnnx',
      modelId: SHERPA_ONNX_MODEL_ID,
      baseUrl: config.providers.sherpaOnnx.baseUrl,
    }
  }
  const billing = config.providers.billing
  const selected = activeBillingSttModel(config)
  const modelId = selected?.id ?? billing.modelId.trim()
  const protocol =
    selected?.protocol ?? inferBillingSttProtocol(modelId) ?? 'deepgram'
  const baseUrl = billingBaseUrl
    ? billingSttEndpointUrl(billingBaseUrl, protocol)
    : undefined
  return {
    provider: 'billing',
    protocol,
    modelId,
    ...(protocol === 'deepgram' ? { language: billing.language } : {}),
    ...(baseUrl ? { baseUrl } : {}),
  }
}
