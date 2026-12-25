// What a processor's webhook said about a checkout, reduced to the facts a person reading its history needs: the kind of
// event, the amount, the fee, a decline's code and reason, a refund's id, a dispute's state. Payloads carry billing names,
// addresses and card details, so nothing else of them is kept (docs/decisions/0003-checkout-timeline.md).
import { declineCodeOf } from './declines.js'
import type { PaypalCapture, PaypalDispute, PaypalEvent, PaypalOrder, PaypalRefund } from './paypal.js'
import { captureOrderId, moneyCents, orderCustomId, refundCaptureId } from './paypal.js'
import type { StripeDispute, StripeEvent, StripePaymentIntent, StripeRefund, StripeSession } from './stripe.js'
import { paymentIntentId } from './stripe.js'
import { parseTag } from './types.js'

/**
 * paid: the money is in. pending: on its way, or waiting on the payer (a bank payment, 3-D Secure, a PayPal hold). approved:
 * the PayPal buyer approved, not yet captured. failed: refused. expired: nobody paid in time. refunded / refund_pending /
 * refund_failed: one refund and how it stands. reversed: PayPal took the payment back itself (a chargeback it settled, a
 * reversal), not a refund anyone sent. disputed / dispute_closed: a chargeback opened, and decided.
 */
export type TimelineKind = 'paid' | 'pending' | 'approved' | 'failed' | 'expired' | 'refunded' | 'refund_pending' | 'refund_failed' | 'reversed' | 'disputed' | 'dispute_closed'

export interface TimelineDispute {
  id: string
  /** The processor's word for where it stands (needs_response, won, lost; OPEN, RESOLVED). */
  status?: string
  reason?: string
  /** How it ended, when it has (Stripe's final status, PayPal's outcome code). */
  outcome?: string
}

/** One processor event about one checkout. Amounts in cents; a refund's amount is that refund's, not the total refunded. */
export interface TimelineFacts {
  kind: TimelineKind
  /** When the processor says it happened (ms). */
  at: number
  amountCents?: number
  feeCents?: number
  /** A refused payment's code (insufficient_funds, a PayPal response code); a refused refund's in declineReason. */
  declineCode?: string
  declineReason?: string
  /** Why a payment waits: PayPal's hold reason, or what Stripe asks of the payer (verify_with_microdeposits, use_stripe_sdk or redirect_to_url for 3-D Secure). */
  pendingReason?: string
  /** Why, in words, when the kind alone doesn't say (a reversal's 'Reversed by PayPal', as the ledger words it). */
  reason?: string
  refundId?: string
  dispute?: TimelineDispute
}

/** How the checkout an event is about is found: the app's own tag first, else the processor's ids. */
export interface TimelineLookup {
  checkoutId?: string
  processorCheckoutId?: string
  paymentRef?: string
}

export interface TimelineNote {
  lookup: TimelineLookup
  facts: TimelineFacts
}

const opt = <K extends string, V>(key: K, value: V | null | undefined): Partial<Record<K, V>> => (value === null || value === undefined || value === '' ? {} : ({ [key]: value } as Record<K, V>))

/** The ledger's word for a reversal (webhooks.ts), so the timeline and the refunds list say it alike. */
export const REVERSED_REASON = 'Reversed by PayPal'

const ownTag = (app: string, metadata: { app?: string; checkoutId?: string } | null | undefined) => (metadata?.app === app ? metadata.checkoutId : undefined)

/** What a Stripe event says about one of the app's checkouts, or null for one that isn't about a payment (or isn't kept). */
export function stripeTimeline(app: string, event: StripeEvent): TimelineNote | null {
  const at = event.created * 1000
  const o = event.data.object
  if (event.type.startsWith('checkout.session.')) {
    const s = o as unknown as StripeSession
    const kind = sessionKind(event.type, s)
    if (!kind) return null
    const checkoutId = s.metadata?.app === app ? (s.client_reference_id ?? undefined) : undefined
    return { lookup: { ...opt('checkoutId', checkoutId), processorCheckoutId: s.id }, facts: { kind, at, ...opt('amountCents', s.amount_total) } }
  }
  switch (event.type) {
    case 'payment_intent.succeeded':
    case 'payment_intent.processing':
    case 'payment_intent.requires_action':
    case 'payment_intent.payment_failed': {
      const pi = o as unknown as StripePaymentIntent
      const kind = event.type === 'payment_intent.succeeded' ? 'paid' : event.type === 'payment_intent.payment_failed' ? 'failed' : 'pending'
      const err = kind === 'failed' ? pi.last_payment_error : null
      return {
        lookup: { ...opt('checkoutId', ownTag(app, pi.metadata)), processorCheckoutId: pi.id, paymentRef: pi.id },
        facts: {
          kind,
          at,
          amountCents: kind === 'paid' && pi.amount_received ? pi.amount_received : pi.amount,
          ...opt('declineCode', err ? declineCodeOf({ processor: 'stripe', code: err.code, declineCode: err.decline_code }) : undefined),
          ...opt('declineReason', err?.message),
          ...(event.type === 'payment_intent.requires_action' ? opt('pendingReason', pi.next_action?.type) : {}),
        },
      }
    }
    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed': {
      const r = o as unknown as StripeRefund
      const pi = r.payment_intent
      if (!pi) return null
      const kind = event.type === 'refund.failed' || r.status === 'failed' || r.status === 'canceled' ? 'refund_failed' : r.status === 'succeeded' ? 'refunded' : 'refund_pending'
      return { lookup: { paymentRef: pi }, facts: { kind, at, amountCents: r.amount, refundId: r.id, ...opt('declineReason', kind === 'refund_failed' ? r.failure_reason : undefined) } }
    }
    case 'charge.dispute.created':
    case 'charge.dispute.closed': {
      const d = o as unknown as StripeDispute
      const pi = paymentIntentId(d)
      if (!pi) return null
      const closed = event.type === 'charge.dispute.closed'
      return {
        lookup: { paymentRef: pi },
        facts: {
          kind: closed ? 'dispute_closed' : 'disputed',
          at,
          amountCents: d.amount,
          dispute: { id: d.id, ...opt('status', d.status), ...opt('reason', d.reason), ...(closed ? opt('outcome', d.status) : {}) },
        },
      }
    }
    default:
      // charge.refunded repeats what the refund's own events say; payment_method.detached is about no payment.
      return null
  }
}

function sessionKind(type: string, s: StripeSession): TimelineKind | null {
  switch (type) {
    case 'checkout.session.completed':
      return s.payment_status === 'unpaid' ? 'pending' : 'paid'
    case 'checkout.session.async_payment_succeeded':
      return 'paid'
    case 'checkout.session.async_payment_failed':
      return 'failed'
    case 'checkout.session.expired':
      return 'expired'
    default:
      return null
  }
}

/** The fields of a capture PayPal's type leaves out: why it waits, and the card processor's answer. */
type CaptureDetail = PaypalCapture & { status_details?: { reason?: string }; processor_response?: { response_code?: string } }

const ownCheckout = (app: string, customId: string | null | undefined) => {
  const tag = parseTag(customId)
  return tag?.app === app ? tag.id : undefined
}

/** What a PayPal event says about one of the app's checkouts, or null for one that isn't about a payment. */
export function paypalTimeline(app: string, event: PaypalEvent, now: number): TimelineNote | null {
  const parsed = Date.parse(event.create_time ?? '')
  const at = Number.isFinite(parsed) ? parsed : now
  switch (event.event_type) {
    case 'CHECKOUT.ORDER.APPROVED': {
      const order = event.resource as unknown as PaypalOrder
      return {
        lookup: { ...opt('checkoutId', ownCheckout(app, orderCustomId(order))), processorCheckoutId: order.id },
        facts: { kind: 'approved', at, ...opt('amountCents', moneyCents(order.purchase_units?.[0]?.amount)) },
      }
    }
    case 'PAYMENT.CAPTURE.COMPLETED':
    case 'PAYMENT.CAPTURE.PENDING':
    case 'PAYMENT.CAPTURE.DECLINED':
    case 'PAYMENT.CAPTURE.DENIED': {
      const c = event.resource as unknown as CaptureDetail
      const kind = event.event_type === 'PAYMENT.CAPTURE.COMPLETED' ? 'paid' : event.event_type === 'PAYMENT.CAPTURE.PENDING' ? 'pending' : 'failed'
      return {
        lookup: { ...opt('checkoutId', ownCheckout(app, c.custom_id)), ...opt('processorCheckoutId', captureOrderId(c)), paymentRef: c.id },
        facts: {
          kind,
          at,
          ...opt('amountCents', moneyCents(c.amount)),
          ...(kind === 'paid' ? opt('feeCents', moneyCents(c.seller_receivable_breakdown?.paypal_fee)) : {}),
          ...(kind === 'failed' ? opt('declineCode', c.processor_response?.response_code ?? c.status_details?.reason) : {}),
          ...(kind === 'pending' ? opt('pendingReason', c.status_details?.reason) : {}),
        },
      }
    }
    case 'PAYMENT.CAPTURE.REFUNDED':
    case 'PAYMENT.CAPTURE.REVERSED': {
      const r = event.resource as unknown as PaypalRefund
      const captureId = refundCaptureId(r)
      if (!captureId) return null
      const facts = { at, ...opt('amountCents', moneyCents(r.amount)), refundId: r.id }
      if (event.event_type === 'PAYMENT.CAPTURE.REVERSED') return { lookup: { paymentRef: captureId }, facts: { kind: 'reversed', ...facts, reason: REVERSED_REASON } }
      const kind = r.status === 'FAILED' || r.status === 'CANCELLED' ? 'refund_failed' : r.status === 'PENDING' ? 'refund_pending' : 'refunded'
      return { lookup: { paymentRef: captureId }, facts: { kind, ...facts } }
    }
    case 'CUSTOMER.DISPUTE.CREATED':
    case 'CUSTOMER.DISPUTE.RESOLVED': {
      const d = event.resource as unknown as PaypalDispute
      const captureId = d.disputed_transactions?.[0]?.seller_transaction_id
      if (!captureId) return null
      return {
        lookup: { paymentRef: captureId },
        facts: {
          kind: event.event_type === 'CUSTOMER.DISPUTE.CREATED' ? 'disputed' : 'dispute_closed',
          at,
          ...opt('amountCents', moneyCents(d.dispute_amount)),
          dispute: { id: d.dispute_id, ...opt('status', d.status), ...opt('reason', d.reason), ...opt('outcome', d.dispute_outcome?.outcome_code) },
        },
      }
    }
    default:
      return null
  }
}

/** The payment on the processor's own site, for staff: Stripe's dashboard (its test side for test keys), PayPal's activity page. */
export function dashboardUrl(c: { processor: 'stripe' | 'paypal'; paymentRef?: string | null; processorCheckoutId?: string | null }, o: { stripeLive: boolean; paypalApiBase: string }): string | null {
  if (c.processor === 'stripe') {
    // Only a PaymentIntent has a payments page; a session id there would be Stripe's "not found".
    const pi = [c.paymentRef, c.processorCheckoutId].find((id) => id?.startsWith('pi_'))
    return pi ? `https://dashboard.stripe.com/${o.stripeLive ? '' : 'test/'}payments/${encodeURIComponent(pi)}` : null
  }
  return c.paymentRef ? `${o.paypalApiBase.includes('sandbox') ? 'https://www.sandbox.paypal.com' : 'https://www.paypal.com'}/activity/payment/${encodeURIComponent(c.paymentRef)}` : null
}
