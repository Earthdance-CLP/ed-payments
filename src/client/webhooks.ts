// The two webhook routes. Each: check the signature (400 if bad), record the event id (200 at once
// if it was handled before), then act. Events for objects that aren't this app's checkouts, or that
// the component doesn't know, are answered 200 and counted as foreign, never retried forever (fix c).
// A real failure after the signature check answers 500, so the processor tries again later.
import type { PaypalCapture, PaypalDispute, PaypalEvent, PaypalOrder, PaypalPaymentToken, PaypalRefund } from '../core/paypal.js'
import {
  RECURRING_USAGE_PATTERN,
  captureEventOrder,
  captureOrderId,
  moneyCents,
  orderCustomId,
  parsePaypalEvent,
  paymentTokenLabel,
  paypalMethodId,
  paypalTokenOf,
  refundCaptureId,
  verifyPaypalWebhook,
} from '../core/paypal.js'
import type { StripeCharge, StripeDispute, StripeEvent, StripeRefund, StripeSession } from '../core/stripe.js'
import { STRIPE_API_VERSION, STRIPE_EVENTS, parseStripeEvent, paymentIntentId, stripe, verifyStripeSignature, type StripePaymentIntent } from '../core/stripe.js'
import { parseTag } from '../core/types.js'
import { REVERSED_REASON, paypalTimeline, stripeTimeline, type TimelineNote } from '../core/timeline.js'
import type { Payments, RunActionCtx } from './index.js'
import { onIntentEvent } from './saved.js'
import { capturePaypal, settlePaypalOrder, settleStripeSession } from './hostedSettle.js'
import { serverErrorText, paypalRefundState, refusesRequest, stripeRefundState } from './util.js'

/** What the app does with Stripe events the library doesn't know, or for objects that aren't this app's. */
export type UnhandledStripeEvent = (ctx: RunActionCtx, event: StripeEvent) => Promise<void>

type Outcome = 'handled' | 'ignored' | 'foreign'

/**
 * How far a PayPal delivery's transmission time may be from now: PayPal's retry span (it retries a failed delivery for up to
 * 3 days, https://developer.paypal.com/api/rest/webhooks/). The event-id record stops a replay inside it.
 */
const PAYPAL_WEBHOOK_TOLERANCE_MS = 3 * 24 * 60 * 60_000

/** What to check when a processor's deliveries are refused: the secret the deployment verifies them with. */
const REFUSED_HINT = {
  stripe: 'If this keeps happening, STRIPE_WEBHOOK_SECRET on the deployment isn’t the endpoint’s signing secret (run npx ed-payments webhooks).',
  paypal: 'If this keeps happening, PAYPAL_WEBHOOK_ID on the deployment isn’t the webhook PayPal sends to (run npx ed-payments webhooks).',
} as const

/**
 * Refuses a delivery with 400 and says so where a person will see it: the log, and a webhook_refused issue (at most one an
 * hour per processor). A wrong secret or webhook id refuses every delivery, losing payments, disputes and removed methods.
 */
async function refuse(p: Payments, ctx: RunActionCtx, processor: 'stripe' | 'paypal', why: string, answer: string): Promise<Response> {
  const name = processor === 'stripe' ? 'Stripe' : 'PayPal'
  console.error(`payments: ${name} webhook refused: ${why}`)
  try {
    await ctx.runMutation(p.component.issues.webhookRefused, { processor, detail: `${name} webhook refused: ${why}. ${REFUSED_HINT[processor]}`, now: Date.now() })
  } catch (err) {
    console.error(`payments: couldn’t record a refused ${name} webhook: ${serverErrorText(err)}`)
  }
  return text(400, answer)
}

const text = (status: number, body: string) => new Response(body, { status })

/**
 * The timeline is history for people, kept after the event was acted on and in its own transaction: a failure there is
 * logged and the event stays handled, as nothing about money depends on it.
 */
async function keepInTimeline(p: Payments, ctx: RunActionCtx, processor: 'stripe' | 'paypal', eventId: string, note: TimelineNote & { app: string; type: string }) {
  try {
    await ctx.runMutation(p.component.timeline.record, { processor, eventId, note })
  } catch (err) {
    console.error(`payments: ${processor} event ${eventId} (${note.type}) was handled but not added to its checkout's timeline: ${serverErrorText(err)}`)
  }
}

/** `note` is what the event says about a checkout, kept in its timeline once the event was acted on. */
async function once(p: Payments, ctx: RunActionCtx, processor: 'stripe' | 'paypal', id: string, type: string, note: TimelineNote | null, act: () => Promise<Outcome>): Promise<Response> {
  if ((await ctx.runMutation(p.component.events.begin, { processor, eventId: id, type, now: Date.now() })) === 'seen') return text(200, 'Already handled')
  try {
    const outcome = await act()
    await ctx.runMutation(p.component.events.finish, { processor, eventId: id, outcome })
    if (note && outcome !== 'foreign') await keepInTimeline(p, ctx, processor, id, { app: p.app, type, ...note })
    return text(200, outcome)
  } catch (err) {
    console.error(`payments: ${processor} event ${id} (${type}) failed, the processor will retry: ${serverErrorText(err)}`)
    return text(500, 'Failed; will be retried')
  }
}

// ── Stripe ───────────────────────────────────────────────────────────────────────────────────────

export async function handleStripeWebhook(p: Payments, ctx: RunActionCtx, request: Request, onUnhandled?: UnhandledStripeEvent): Promise<Response> {
  const keys = p.options.stripe?.()
  if (!keys?.secretKey || !keys.webhookSecret) return text(503, 'Stripe isn’t set up on this deployment')
  const body = await request.text()
  if (!(await verifyStripeSignature(body, request.headers.get('stripe-signature'), keys.webhookSecret, Date.now()))) return await refuse(p, ctx, 'stripe', 'bad signature', 'Bad signature')
  const event = parseStripeEvent(body)
  if (!event) return text(400, 'Not a Stripe event')
  noteApiVersion(event.api_version)
  return await once(p, ctx, 'stripe', event.id, event.type, stripeTimeline(p.app, event), async () => {
    const outcome = await actOnStripe(p, ctx, event)
    // An event of a kind the library handles, for one of this app's objects, is the library's alone.
    const ours = outcome === 'handled' || (outcome === 'ignored' && KNOWN.has(event.type))
    if (!ours && onUnhandled) await onUnhandled(ctx, event)
    return outcome
  })
}

const KNOWN: ReadonlySet<string> = new Set(STRIPE_EVENTS)

/** API versions already noted by this instance, so a busy endpoint says it once, not on every delivery. */
const notedVersions = new Set<string>()

/**
 * An endpoint keeps the API version it was made with, so after an upgrade its events may be shaped for another version than
 * the one the library reads; the CLI says so when it runs, and this says it at run time.
 */
function noteApiVersion(version: string | null | undefined) {
  if (!version || version === STRIPE_API_VERSION || notedVersions.has(version)) return
  notedVersions.add(version)
  console.warn(
    `payments: Stripe sends this endpoint's events in API version ${version}; the library reads ${STRIPE_API_VERSION}. Remove the endpoint at Stripe and run npx ed-payments webhooks again (then set the new STRIPE_WEBHOOK_SECRET).`,
  )
}

async function actOnStripe(p: Payments, ctx: RunActionCtx, event: StripeEvent): Promise<Outcome> {
  const object = event.data.object
  if (event.type.startsWith('checkout.session.')) return await onSession(p, ctx, event.type, object as unknown as StripeSession)
  switch (event.type) {
    case 'payment_intent.succeeded':
    case 'payment_intent.processing':
    case 'payment_intent.payment_failed':
    case 'payment_intent.requires_action':
      return await onIntentEvent(p, ctx, event.type, object as unknown as StripePaymentIntent)
    case 'charge.refunded':
      return await onChargeRefunded(p, ctx, object as unknown as StripeCharge)
    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed':
      return await onStripeRefund(p, ctx, object as unknown as StripeRefund)
    case 'charge.dispute.created':
    case 'charge.dispute.closed':
      return await onStripeDispute(p, ctx, event.type, object as unknown as StripeDispute)
    case 'payment_method.detached':
      return await onMethodGone(p, ctx, object.id, 'The card or bank account was removed at Stripe.')
    default:
      return 'ignored'
  }
}

async function onSession(p: Payments, ctx: RunActionCtx, type: string, s: StripeSession): Promise<Outcome> {
  // Not tagged with this app (a payment link, another app on the same account): not ours.
  if (s.metadata?.app !== p.app || !s.client_reference_id) return 'foreign'
  const c = (await ctx.runQuery(p.component.checkouts.byProcessorId, { processorCheckoutId: s.id })) ?? (await ctx.runQuery(p.component.checkouts.get, { id: s.client_reference_id }))
  if (!c || c.app !== p.app || c.processor !== 'stripe') {
    console.warn(`payments: Stripe session ${s.id} is tagged ${p.app} but no checkout has it`)
    return 'foreign'
  }
  switch (type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      await settleStripeSession(p, ctx, c.id, s)
      return 'handled'
    case 'checkout.session.async_payment_failed':
      await ctx.runMutation(p.component.checkouts.settleFailed, { id: c.id, reason: 'The bank payment failed.', now: Date.now() })
      return 'handled'
    case 'checkout.session.expired':
      await ctx.runMutation(p.component.checkouts.abandon, { id: c.id, reason: 'expired', now: Date.now() })
      return 'handled'
    default:
      return 'ignored'
  }
}

/**
 * A charge was refunded (in full or in part, here or in the dashboard). Since 2022 Stripe doesn't
 * list the refunds in this event, so they are fetched and each recorded; the ledger matches its own.
 */
async function onChargeRefunded(p: Payments, ctx: RunActionCtx, charge: StripeCharge): Promise<Outcome> {
  const pi = charge.payment_intent
  const c = pi ? await ctx.runQuery(p.component.checkouts.byPaymentRef, { paymentRef: pi }) : null
  if (!pi || !c || c.app !== p.app) return 'foreign'
  const refunds = await stripe.refundsOf(p.stripeKeys(), pi, { fetch: p.fetch })
  for (const r of refunds.data) await recordStripeRefund(p, ctx, pi, r)
  return 'handled'
}

async function onStripeRefund(p: Payments, ctx: RunActionCtx, r: StripeRefund): Promise<Outcome> {
  const pi = r.payment_intent
  if (!pi) return 'foreign'
  return (await recordStripeRefund(p, ctx, pi, r)) === 'foreign' ? 'foreign' : 'handled'
}

function recordStripeRefund(p: Payments, ctx: RunActionCtx, pi: string, r: StripeRefund) {
  return ctx.runMutation(p.component.refunds.recordExternal, {
    processor: 'stripe',
    paymentRef: pi,
    processorRefundId: r.id,
    amountCents: r.amount,
    state: stripeRefundState(r.status),
    refundId: r.metadata?.app === p.app ? r.metadata.refundId : undefined,
    now: Date.now(),
  })
}

async function onStripeDispute(p: Payments, ctx: RunActionCtx, type: string, d: StripeDispute): Promise<Outcome> {
  const pi = paymentIntentId(d)
  if (!pi) return 'foreign'
  const res = await ctx.runMutation(p.component.disputes.record, {
    processor: 'stripe',
    paymentRef: pi,
    disputeId: d.id,
    status: type === 'charge.dispute.created' ? 'opened' : 'closed',
    outcome: type === 'charge.dispute.closed' ? d.status : undefined,
    lost: type === 'charge.dispute.closed' && d.status === 'lost',
    reason: d.reason,
    amountCents: d.amount,
    now: Date.now(),
  })
  if (type === 'charge.dispute.created') await digestNow(p, ctx, res)
  return res === 'foreign' ? 'foreign' : 'handled'
}

/** A dispute opened has a deadline to answer: the issues digest goes to the app now, not at the nightly run. */
async function digestNow(p: Payments, ctx: RunActionCtx, recorded: 'foreign' | 'recorded') {
  if (recorded === 'recorded' && ctx.scheduler) await ctx.scheduler.runAfter(0, p.wiring.worker.issuesDigest, {})
}

/**
 * A saved method was removed at the processor (detached at Stripe; at PayPal, the payer cancelled the
 * agreement or the token was deleted): marked removed, and the schedules using it cancelled. A
 * method this library never saved isn't its business.
 */
async function onMethodGone(p: Payments, ctx: RunActionCtx, paymentMethodId: string, reason: string): Promise<Outcome> {
  const tokenId = paypalTokenOf(paymentMethodId)
  const known = tokenId
    ? (await ctx.runQuery(p.component.customers.paypalMethod, { paymentTokenId: tokenId }))?.app === p.app
    : !!(await ctx.runQuery(p.component.customers.method, { stripePaymentMethodId: paymentMethodId }))
  if (!known) return 'foreign'
  await ctx.runMutation(p.component.schedules.methodRemoved, { paymentMethodId, reason, now: Date.now() })
  return 'handled'
}

// ── PayPal ───────────────────────────────────────────────────────────────────────────────────────

export async function handlePaypalWebhook(p: Payments, ctx: RunActionCtx, request: Request): Promise<Response> {
  const keys = p.options.paypal?.()
  if (!keys?.clientId || !keys.clientSecret || !keys.webhookId) return text(503, 'PayPal isn’t set up on this deployment')
  const body = await request.text()
  const event = parsePaypalEvent(body)
  if (!event) return text(400, 'Not a PayPal event')
  // Checked here, before PayPal is asked, so a delivery from long ago costs no call to PayPal.
  const sentAt = Date.parse(request.headers.get('paypal-transmission-time') ?? '')
  if (!Number.isFinite(sentAt) || Math.abs(Date.now() - sentAt) > PAYPAL_WEBHOOK_TOLERANCE_MS) {
    return await refuse(p, ctx, 'paypal', `stale or missing transmission time (${request.headers.get('paypal-transmission-time') ?? 'none'})`, 'Stale or missing transmission time')
  }
  let verified: boolean
  try {
    verified = await p.withPaypal(ctx, (call) => verifyPaypalWebhook(keys, call.token, request.headers, body, { fetch: p.fetch }))
  } catch (err) {
    // PayPal refusing the request itself (a webhook id that isn't one, as a typo'd PAYPAL_WEBHOOK_ID gets) won't mend by retrying.
    if (refusesRequest(err)) return await refuse(p, ctx, 'paypal', `PayPal won’t check the signature: ${err.message}`, 'PayPal won’t check the signature')
    // PayPal couldn't be asked: not the sender's fault, so let it retry.
    console.error(`payments: couldn’t verify PayPal event ${event.id}: ${serverErrorText(err)}`)
    return text(500, 'Couldn’t verify; will be retried')
  }
  if (!verified) return await refuse(p, ctx, 'paypal', 'bad signature', 'Bad signature')
  return await once(p, ctx, 'paypal', event.id, event.event_type, paypalTimeline(p.app, event, Date.now()), async () => await actOnPaypal(p, ctx, event))
}

/** The checkout a PayPal object belongs to: by this app's tag first, else by the order id. */
async function paypalCheckout(p: Payments, ctx: RunActionCtx, customId: string | null | undefined, orderId: string | null) {
  const tag = parseTag(customId)
  if (customId && tag?.app !== p.app) return null
  const c = (tag ? await ctx.runQuery(p.component.checkouts.get, { id: tag.id }) : null) ?? (orderId ? await ctx.runQuery(p.component.checkouts.byProcessorId, { processorCheckoutId: orderId }) : null)
  return c && c.app === p.app && c.processor === 'paypal' ? c : null
}

async function actOnPaypal(p: Payments, ctx: RunActionCtx, event: PaypalEvent): Promise<Outcome> {
  switch (event.event_type) {
    case 'CHECKOUT.ORDER.APPROVED': {
      // The buyer approved; capture now rather than wait for them to come back (fix a).
      const order = event.resource as unknown as PaypalOrder
      const c = await paypalCheckout(p, ctx, orderCustomId(order), order.id)
      if (!c) return 'foreign'
      // capturePaypal leaves a checkout that was given up alone; the buyer is simply never charged.
      // After a decline only the buyer captures (the buttons call completeReturn), so this leaves
      // it alone and answers 200: PayPal sending the event again wouldn't change anything.
      await capturePaypal(p, ctx, c.id, order.id, 'background')
      return 'handled'
    }
    case 'PAYMENT.CAPTURE.COMPLETED':
    case 'PAYMENT.CAPTURE.PENDING':
    case 'PAYMENT.CAPTURE.DECLINED':
    case 'PAYMENT.CAPTURE.DENIED': {
      const capture = event.resource as unknown as PaypalCapture
      const c = await paypalCheckout(p, ctx, capture.custom_id, captureOrderId(capture))
      if (!c) return 'foreign'
      const status = event.event_type === 'PAYMENT.CAPTURE.COMPLETED' ? 'COMPLETED' : event.event_type === 'PAYMENT.CAPTURE.PENDING' ? 'PENDING' : 'DECLINED'
      await settlePaypalOrder(p, ctx, c.id, captureEventOrder({ ...capture, status }, captureOrderId(capture) ?? c.processorCheckoutId ?? ''))
      return 'handled'
    }
    case 'PAYMENT.CAPTURE.REFUNDED':
    case 'PAYMENT.CAPTURE.REVERSED': {
      const r = event.resource as unknown as PaypalRefund
      const captureId = refundCaptureId(r)
      const amount = moneyCents(r.amount)
      if (!captureId || amount === null) return 'foreign'
      const tag = parseTag(r.custom_id)
      const res = await ctx.runMutation(p.component.refunds.recordExternal, {
        processor: 'paypal',
        paymentRef: captureId,
        processorRefundId: r.id,
        amountCents: amount,
        state: paypalRefundState(r.status),
        refundId: tag?.app === p.app ? tag.id : undefined,
        reason: event.event_type === 'PAYMENT.CAPTURE.REVERSED' ? REVERSED_REASON : undefined,
        now: Date.now(),
      })
      return res === 'foreign' ? 'foreign' : 'handled'
    }
    case 'VAULT.PAYMENT-TOKEN.DELETED': {
      const id = typeof event.resource.id === 'string' ? event.resource.id : null
      return id ? await onMethodGone(p, ctx, paypalMethodId(id), 'The payer removed this payment method at PayPal.') : 'foreign'
    }
    case 'VAULT.PAYMENT-TOKEN.CREATED':
      return await onPaypalTokenCreated(p, ctx, event.resource as unknown as PaypalPaymentToken)
    case 'CUSTOMER.DISPUTE.CREATED':
    case 'CUSTOMER.DISPUTE.RESOLVED': {
      const d = event.resource as unknown as PaypalDispute
      const captureId = d.disputed_transactions?.[0]?.seller_transaction_id
      if (!captureId) return 'foreign'
      const res = await ctx.runMutation(p.component.disputes.record, {
        processor: 'paypal',
        paymentRef: captureId,
        disputeId: d.dispute_id,
        status: event.event_type === 'CUSTOMER.DISPUTE.CREATED' ? 'opened' : 'closed',
        outcome: d.dispute_outcome?.outcome_code,
        lost: d.dispute_outcome?.outcome_code === 'RESOLVED_BUYER_FAVOUR',
        reason: d.reason,
        amountCents: moneyCents(d.dispute_amount) ?? undefined,
        now: Date.now(),
      })
      if (event.event_type === 'CUSTOMER.DISPUTE.CREATED') await digestNow(p, ctx, res)
      return res === 'foreign' ? 'foreign' : 'handled'
    }
    default:
      return 'ignored'
  }
}

/**
 * A PayPal method saved after the payment that asked for it (the capture said vault APPROVED): the
 * schedule waiting for it takes it (schedules.paypalTokenCreated says how it is found). PayPal sends
 * this event for every token, so one this app saved another way (a setup token, a VAULTED capture)
 * is simply handled. With no order named and several schedules of the same PayPal customer waiting,
 * none is guessed: the schedules worker reads each one's order again and finds its own token there.
 */
async function onPaypalTokenCreated(p: Payments, ctx: RunActionCtx, t: PaypalPaymentToken): Promise<Outcome> {
  const what = paymentTokenLabel(t)
  const customerId = t.customer?.id
  if (typeof t.id !== 'string' || !customerId || !what) return 'foreign'
  const ntr = t.payment_source?.card?.network_transaction_reference
  const res = await ctx.runMutation(p.component.schedules.paypalTokenCreated, {
    app: p.app,
    orderId: t.metadata?.order_id,
    paypal: {
      paypalCustomerId: customerId,
      paymentTokenId: t.id,
      kind: what.kind,
      label: what.label,
      usagePattern: what.kind === 'paypal' ? RECURRING_USAGE_PATTERN : undefined,
      networkRef: ntr?.id ? { id: ntr.id, ...(ntr.network ? { network: ntr.network } : {}) } : undefined,
    },
    now: Date.now(),
  })
  if (res === 'ambiguous') {
    console.warn(`payments: PayPal token ${t.id} names no order, and more than one schedule of its customer waits for one; none was given it`)
    return 'ignored'
  }
  return res === 'foreign' ? 'foreign' : 'handled'
}
