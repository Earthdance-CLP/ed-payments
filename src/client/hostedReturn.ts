// The page the buyer comes back to, and the buyer closing a checkout they won't pay. Split from hosted.ts.
import { ConvexError } from 'convex/values'
import { getOrderOrNull, paypal } from '../core/paypal.js'
import { intentState, sessionState, stripe } from '../core/stripe.js'
import { ProcessorError, type Processor, type Ref } from '../core/types.js'
import type { Checkout, CheckoutStatus, Payments, RunActionCtx, Verification } from './index.js'
import { completeIntentReturn, settleIntent } from './saved.js'
import { orderPaid, capturePaypal, settlePaypalOrder, settleStripeSession } from './hostedSettle.js'
import { ownLimit, refuse, serverErrorText } from './util.js'

const FINAL: ReadonlySet<CheckoutStatus> = new Set(['paid', 'refund_needed', 'failed', 'abandoned'])

/** See Payments.completeReturn. `limit`: publicApi's rate limit, taken once the token is found to be a checkout's, so a made-up token costs no one's budget. */
export async function completeReturn(
  p: Payments,
  ctx: RunActionCtx,
  { processor, token }: { processor: Processor; token: string },
  o: { limit?: (checkoutId: string) => Promise<void> } = {},
): Promise<{ checkoutId: string; ref: Ref; purpose: string; status: CheckoutStatus; declined?: true; reordered?: true; verification?: Verification } | null> {
  if (!token || token.length > 255) return null
  const found = await ctx.runQuery(p.component.checkouts.byProcessorId, { processorCheckoutId: token })
  if (!found && processor === 'paypal') return await reorderedReturn(p, ctx, token, o.limit)
  if (!found || found.processor !== processor || found.app !== p.app) return null
  await o.limit?.(found.id)
  let outcome: 'declined' | 'reordered' | undefined
  if (!FINAL.has(found.status) || found.status === 'abandoned') {
    if (found.kind !== 'hosted' && found.processor === 'stripe') await completeIntentReturn(p, ctx, found)
    else if (processor === 'paypal') {
      const order = await p.withPaypal(ctx, (call) => paypal.getOrder(call, token))
      if (order.status === 'APPROVED') outcome = await capturePaypal(p, ctx, found.id, token, 'buyer')
      else if (order.status === 'COMPLETED') await settlePaypalOrder(p, ctx, found.id, order)
    } else {
      await settleStripeSession(p, ctx, found.id, await stripe.retrieveSession(p.stripeKeys(), token, { fetch: p.fetch }))
    }
  }
  const now = await ctx.runQuery(p.component.checkouts.get, { id: found.id })
  return {
    checkoutId: found.id,
    ref: found.ref,
    purpose: found.purpose,
    status: now?.status ?? found.status,
    ...(now?.status === 'verifying' && now.verification ? { verification: now.verification } : {}),
    ...(outcome === 'declined' ? { declined: true as const } : outcome === 'reordered' ? { declined: true as const, reordered: true as const } : {}),
  }
}

/**
 * A PayPal order no checkout has any more: when it is one an open checkout of this app, paid on its page, moved
 * on from (re-ordered by the webhook or the sweep before the buyer came back), the buyer hears
 * declined + reordered, so the next press gets the new order. Found from the orders checkouts moved on
 * from (formerOrders), never by asking PayPal about a token anyone could make up.
 */
async function reorderedReturn(p: Payments, ctx: RunActionCtx, token: string, limit?: (checkoutId: string) => Promise<void>) {
  const c = await ctx.runQuery(p.component.checkouts.byFormerOrder, { orderId: token })
  if (!c || c.app !== p.app || (c.kind !== 'onPage' && c.kind !== 'onSession') || c.processor !== 'paypal' || c.processorCheckoutId === token || (c.status !== 'pending' && c.status !== 'created'))
    return null
  await limit?.(c.id)
  return { checkoutId: c.id, ref: c.ref, purpose: c.purpose, status: c.status, declined: true as const, reordered: true as const }
}

interface CancelOptions {
  limitKey?: string
  /** Closed by a later press (replaces), so a starting schedule of it ends without telling the app. */
  replaced?: boolean
  /** Its payer, or an admin, asked to give up a payment waiting on micro-deposits. Without it one is left waiting. */
  verifying?: boolean
  /** The admin who closed it, recorded in lastError. */
  by?: string
}

/** See Payments.cancel. */
export async function cancel(p: Payments, ctx: RunActionCtx, checkoutId: string, o: CancelOptions = {}): Promise<{ status: CheckoutStatus } | null> {
  const c = await ctx.runQuery(p.component.checkouts.get, { id: checkoutId })
  if (!c || c.app !== p.app || (c.kind !== 'hosted' && c.kind !== 'onPage')) return null
  const r = await cancelOpen(p, ctx, c, o)
  if (r.status !== 'verifying' || !o.verifying) return r
  // Read again: it may have become verifying just now, its webhook not here yet.
  const waiting = c.status === 'verifying' ? c : await ctx.runQuery(p.component.checkouts.get, { id: c.id })
  return waiting ? await cancelVerifying(p, ctx, waiting, o) : r
}

/**
 * A payment waiting on micro-deposits, given up so the thing can be paid another way. Its PaymentIntent is canceled at
 * Stripe before the checkout is closed here, so no debit can follow once another payment is started; money already moving is
 * settled as that instead. When Stripe can't be reached, or won't cancel it, nothing changes and the caller is told: Stripe
 * doesn't cancel a Checkout Session's PaymentIntent, so one made on Stripe's page (or embedded) waits until it is confirmed or runs out.
 */
async function cancelVerifying(p: Payments, ctx: RunActionCtx, c: Checkout, o: CancelOptions): Promise<{ status: CheckoutStatus }> {
  const keys = p.stripeKeys()
  const intentId = c.paymentRef
  if (!intentId) throw new Error(`Checkout ${c.id} waits on micro-deposits without a PaymentIntent.`)
  /** Where the PaymentIntent stands now: 'settled' when its money has started to move (recorded here), 'canceled', or still 'waiting'. */
  const look = async () => {
    const pi = await stripe.paymentIntent(keys, intentId, { fetch: p.fetch })
    const state = intentState(pi)
    if (state !== 'paid' && state !== 'processing') return state === 'canceled' ? 'canceled' : 'waiting'
    if (c.kind === 'hosted' && c.processorCheckoutId) await settleStripeSession(p, ctx, c.id, await stripe.retrieveSession(keys, c.processorCheckoutId, { fetch: p.fetch }))
    else await settleIntent(p, ctx, c, pi)
    return 'settled'
  }
  let now: 'settled' | 'canceled' | 'waiting'
  try {
    now = await look()
    if (now === 'waiting') {
      try {
        await stripe.cancelPaymentIntent(keys, intentId, { fetch: p.fetch })
        now = 'canceled'
      } catch (err) {
        // Not cancelable: a Checkout Session's, or confirmed, or canceled, in the moment between.
        if (!(err instanceof ProcessorError && err.status === 400)) throw err
        now = await look()
        if (now === 'waiting') console.error(`payments: Stripe won’t cancel ${intentId}, checkout ${c.id} waits on: ${serverErrorText(err)}`)
      }
    }
  } catch (err) {
    console.error(`payments: cancelling checkout ${c.id}, waiting on micro-deposits, failed: ${serverErrorText(err)}`)
    refuse('Stripe couldn’t be reached just now, so this payment wasn’t cancelled. Please try again in a moment.')
  }
  if (now === 'waiting') refuse('Stripe won’t cancel this payment, so it is still waiting for the two small deposits to be confirmed.', { code: 'not_cancelable' })
  if (now === 'settled') return { status: (await ctx.runQuery(p.component.checkouts.get, { id: c.id }))?.status ?? c.status }
  const r = await ctx.runMutation(p.component.checkouts.cancel, { id: c.id, giveBack: await startKey(p, ctx, c, o), verifying: true, by: o.by, now: Date.now() })
  return { status: r.outcome === 'already_handled' ? r.status : 'abandoned' }
}

/** The key a start is counted against now, for a checkout made before the row kept its own (startLimit). */
const startKey = async (p: Payments, ctx: RunActionCtx, c: Checkout, o: CancelOptions) => ownLimit(await p.limits(ctx, 'start', c.payer.email, 1, o.limitKey))

/** Closes a checkout still open; one that isn't is answered as it stands. */
async function cancelOpen(p: Payments, ctx: RunActionCtx, c: Checkout, o: CancelOptions): Promise<{ status: CheckoutStatus }> {
  if (c.status !== 'created' && c.status !== 'pending') return { status: c.status }
  if (c.kind === 'onPage' && c.processor === 'stripe' && c.processorCheckoutId) {
    const keys = p.stripeKeys()
    // The payer may have typed a bank account in with the webhook still on its way: that payment waits on micro-deposits, and
    // Edit or a changed press isn't asking to give it up.
    if (c.bankVerification === 'microdeposits' && (await settleIntent(p, ctx, c, await stripe.paymentIntent(keys, c.processorCheckoutId, { fetch: p.fetch }))))
      return { status: (await ctx.runQuery(p.component.checkouts.get, { id: c.id }))?.status ?? c.status }
    try {
      await stripe.cancelPaymentIntent(keys, c.processorCheckoutId, { fetch: p.fetch })
    } catch (err) {
      // Not cancelable any more: paid (or on its way) in the meantime, or already canceled.
      if (!(err instanceof ProcessorError && err.status === 400)) throw err
      if (await settleIntent(p, ctx, c, await stripe.paymentIntent(keys, c.processorCheckoutId, { fetch: p.fetch })))
        return { status: (await ctx.runQuery(p.component.checkouts.get, { id: c.id }))?.status ?? c.status }
    }
  } else if (c.processor === 'stripe' && c.processorCheckoutId) {
    const keys = p.stripeKeys()
    try {
      await stripe.expireSession(keys, c.processorCheckoutId, { fetch: p.fetch })
    } catch (err) {
      // Not open any more: paid (or on its way) in the meantime, or already expired.
      if (!(err instanceof ProcessorError && err.status === 400)) throw err
      const s = await stripe.retrieveSession(keys, c.processorCheckoutId, { fetch: p.fetch })
      const state = sessionState(s)
      if (state === 'paid' || state === 'processing') {
        await settleStripeSession(p, ctx, c.id, s)
        return { status: (await ctx.runQuery(p.component.checkouts.get, { id: c.id }))?.status ?? c.status }
      }
    }
  }
  const giveBack = await startKey(p, ctx, c, o)
  const close = (checked: boolean) =>
    ctx.runMutation(p.component.checkouts.cancel, {
      id: c.id,
      giveBack,
      checked: checked || undefined,
      replaced: o.replaced || undefined,
      now: Date.now(),
    })
  let r = await close(false)
  if (r.outcome === 'check_processor' && c.processorCheckoutId) {
    // A capture claimed it and never finished: PayPal says whether the money was taken.
    const orderId = c.processorCheckoutId
    const order = await p.withPaypal(ctx, (call) => getOrderOrNull(call, orderId))
    if (order && orderPaid(order)) {
      await settlePaypalOrder(p, ctx, c.id, order)
      return { status: (await ctx.runQuery(p.component.checkouts.get, { id: c.id }))?.status ?? c.status }
    }
    r = await close(true)
  }
  if (r.outcome === 'being_paid') throw new ConvexError('This payment is being paid right now, so it can’t be cancelled. Check again in a moment.')
  if (r.outcome === 'check_processor') r = await close(true)
  return { status: r.outcome === 'already_handled' ? r.status : 'abandoned' }
}
