// Which row of the refund ledger a refund seen at the processor is.
import type { Doc } from './_generated/dataModel.js'

type Row = Pick<Doc<'refunds'>, '_id' | 'status' | 'amountCents' | 'processorRefundId' | 'formerRefundIds' | 'attempts' | 'hostData'>

export interface SeenRefund {
  processorRefundId: string
  amountCents: number
  state: 'done' | 'pending' | 'failed'
  /** The row the library tagged it with when it sent it, if it did. */
  tagged?: string | null
}

/**
 * A row sent again before the library kept earlier attempts' ids apart (formerRefundIds unset): the id it carries may be the
 * attempt that failed, not the one on its way.
 */
export const idMayBeFormer = (r: Pick<Row, 'status' | 'processorRefundId' | 'formerRefundIds' | 'attempts'>) =>
  r.status === 'sending' && !!r.processorRefundId && !!r.attempts && r.formerRefundIds === undefined

/**
 * The row a refund at the processor is, 'new' when it is one the ledger lacks, or 'none' when it says nothing new. One row can
 * have several refunds at the processor: each attempt the processor failed left one there, all with the row's tag, and
 * webhooks and the nightly comparison name them all again. Only the current attempt's may change the row.
 */
export function whichRefund<R extends Row>(rows: readonly R[], seen: SeenRefund): R | 'new' | 'none' {
  const named = rows.find((r) => r.processorRefundId === seen.processorRefundId)
  // A failed refund stays failed at both processors, so anything else said of it is old news delivered late.
  if (named) return named.status === 'failed' ? 'none' : named
  if (rows.some((r) => r.formerRefundIds?.includes(seen.processorRefundId))) return 'none'

  const tagged = seen.tagged ? rows.find((r) => r._id === seen.tagged) : undefined
  if (tagged) {
    const free = !tagged.processorRefundId || idMayBeFormer(tagged)
    // Once it was sent again, a failure under an unknown id may be any attempt's; the sweep asks about the current one.
    if (seen.state === 'failed') return free && !tagged.attempts && (tagged.status === 'sending' || tagged.status === 'failed') ? tagged : 'none'
    // Marked done by hand: linked only once the processor's is done, as below.
    if (tagged.status === 'manual' && free) return seen.state === 'done' ? tagged : 'none'
    // Money going back under a row that failed or was never recorded as sent is that row's. One that already has its
    // refund, or was dismissed, can't take a second: that one is recorded on its own.
    if (tagged.status === 'dismissed') return 'new'
    return free || tagged.status === 'failed' ? tagged : 'new'
  }

  if (seen.state === 'failed') return 'none'
  // A refund done by hand, now seen at the processor: linked only once the processor's is done, as one still pending may
  // yet fail (refunding nothing); until then it is left alone, neither linked nor recorded beside the hand one.
  const byHand = rows.find((r) => r.status === 'manual' && !r.processorRefundId && r.amountCents === seen.amountCents)
  if (byHand) return seen.state === 'done' ? byHand : 'none'
  // A request carrying the app's notes, made in the dashboard instead of sent from here: it is that
  // refund, so the notes reach on.refunded (an external row would be counted without them).
  return rows.find((r) => r.hostData && (r.status === 'requested' || r.status === 'approved') && !r.processorRefundId && r.amountCents === seen.amountCents) ?? 'new'
}

/** What a row keeps of the attempts before its current one, whose refunds are still listed at the processor. */
export const retired = (r: Pick<Row, 'processorRefundId' | 'formerRefundIds'>) => ({
  processorRefundId: undefined,
  formerRefundIds: [...(r.formerRefundIds ?? []), ...(r.processorRefundId ? [r.processorRefundId] : [])],
})
