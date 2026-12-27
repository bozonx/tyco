import { ref } from 'vue'

import type { ChatToolApprovalRequest } from './chat-tool-loop'
import type { ChatToolAnswer, ChatToolDecision } from './chat-tool-policy'
import {
  httpApprovalCoversSecrets,
  httpOriginAccessCovers,
} from './http-origin-approval'

interface PendingApproval {
  request: ChatToolApprovalRequest
  resolve: (decision: ChatToolDecision) => void
}

/**
 * Whether allowing `answered` for the session or profile also covers `other`
 * waiting in the same turn. Calls that require their own card (`canAllowBatch:
 * false`) are never auto-approved, and HTTP calls must be covered in origin,
 * address class, read/write access and secret bindings.
 */
function coversWaitingRequest(
  answered: ChatToolApprovalRequest,
  other: ChatToolApprovalRequest
): boolean {
  if (other.canAllowSession === false || other.canAllowBatch === false)
    return false
  const hasHttpApproval = Boolean(answered.httpApproval || other.httpApproval)
  if (answered.leakTarget) {
    if (other.leakTarget !== answered.leakTarget) return false
    if (!hasHttpApproval) return true
  } else if (other.leakTarget || other.approvalKey !== answered.approvalKey) {
    return false
  }
  if (hasHttpApproval) {
    const granted = answered.httpApproval
    const required = other.httpApproval
    if (!granted || !required) return false
    if (
      granted.origin !== required.origin ||
      granted.addressClass !== required.addressClass
    )
      return false
    if (
      required.access &&
      !httpOriginAccessCovers(granted.access, required.access)
    )
      return false
    if (!httpApprovalCoversSecrets(granted, required.secretVariableIds ?? []))
      return false
  }
  return true
}

/**
 * The tool calls of a chat that wait for the user. The chat shows them in the
 * message; nothing else of the interface is blocked while they wait
 */
export function createChatToolApprovals() {
  const pending = ref<ChatToolApprovalRequest[]>([])
  const waiting = new Map<string, PendingApproval>()

  const settleOne = (approvalId: string, decision: ChatToolDecision) => {
    const entry = waiting.get(approvalId)
    if (!entry) return undefined
    waiting.delete(approvalId)
    pending.value = pending.value.filter(
      (request) => request.approvalId !== approvalId
    )
    entry.resolve(decision)
    return entry.request
  }

  /**
   * Answers a call. Allowing it for the chat or for good answers the calls
   * waiting with the same key too, as allowing a leak target in any way does
   * for the calls to that target
   */
  const settle = (approvalId: string, answer: ChatToolAnswer) => {
    if (answer === 'allow-batch' || answer === 'deny-batch') {
      const batchId = waiting.get(approvalId)?.request.batchId
      const decision = answer === 'allow-batch' ? 'allow-once' : 'deny'
      if (batchId) settleBatch(batchId, decision)
      else settleOne(approvalId, decision)
      return
    }
    const decision = answer
    const request = settleOne(approvalId, decision)
    if (!request || decision === 'deny') return
    if (decision === 'allow-once') return
    for (const other of [...waiting.values()].map((entry) => entry.request)) {
      if (coversWaitingRequest(request, other))
        settleOne(other.approvalId, 'allow-once')
    }
  }

  /** Answers every call of a batch that still waits */
  const settleBatch = (batchId: string, decision: 'allow-once' | 'deny') => {
    for (const entry of [...waiting.values()])
      if (
        entry.request.batchId === batchId &&
        // a call answered on its own card is never allowed with the rest
        (decision === 'deny' || entry.request.canAllowBatch !== false)
      )
        settleOne(entry.request.approvalId, decision)
  }

  /** Waits for the user's answer; an aborted turn is a refusal */
  const request = (
    approval: ChatToolApprovalRequest,
    signal: AbortSignal
  ): Promise<ChatToolDecision> => {
    if (signal.aborted) return Promise.resolve('deny')
    return new Promise((resolve) => {
      waiting.set(approval.approvalId, { request: approval, resolve })
      pending.value = [...pending.value, approval]
      signal.addEventListener(
        'abort',
        () => settle(approval.approvalId, 'deny'),
        { once: true }
      )
    })
  }

  return {
    /** The requests on screen, oldest first */
    pending,
    request,
    answer: settle,
    answerBatch: settleBatch,
    isPending: (approvalId: string) => waiting.has(approvalId),
    /** Refuses everything that still waits, e.g. when the chat is left */
    cancelAll: () => {
      for (const approvalId of [...waiting.keys()])
        settleOne(approvalId, 'deny')
    },
  }
}
