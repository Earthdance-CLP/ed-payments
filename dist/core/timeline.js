// What a processor's webhook said about a checkout, reduced to the facts a person reading its history needs: the kind of
// event, the amount, the fee, a decline's code and reason, a refund's id, a dispute's state. Payloads carry billing names,
// addresses and card details, so nothing else of them is kept (docs/decisions/0003-checkout-timeline.md).
import { declineCodeOf } from './declines.js';
import { captureOrderId, moneyCents, orderCustomId, refundCaptureId } from './paypal.js';
import { paymentIntentId } from './stripe.js';
import { parseTag } from './types.js';
const opt = (key, value) => (value === null || value === undefined || value === '' ? {} : { [key]: value });
/** The ledger's word for a reversal (webhooks.ts), so the timeline and the refunds list say it alike. */
export const REVERSED_REASON = 'Reversed by PayPal';
const ownTag = (app, metadata) => (metadata?.app === app ? metadata.checkoutId : undefined);
/** What a Stripe event says about one of the app's checkouts, or null for one that isn't about a payment (or isn't kept). */
export function stripeTimeline(app, event) {
    const at = event.created * 1000;
    const o = event.data.object;
    if (event.type.startsWith('checkout.session.')) {
        const s = o;
        const kind = sessionKind(event.type, s);
        if (!kind)
            return null;
        const checkoutId = s.metadata?.app === app ? (s.client_reference_id ?? undefined) : undefined;
        return { lookup: { ...opt('checkoutId', checkoutId), processorCheckoutId: s.id }, facts: { kind, at, ...opt('amountCents', s.amount_total) } };
    }
    switch (event.type) {
        case 'payment_intent.succeeded':
        case 'payment_intent.processing':
        case 'payment_intent.requires_action':
        case 'payment_intent.payment_failed': {
            const pi = o;
            const kind = event.type === 'payment_intent.succeeded' ? 'paid' : event.type === 'payment_intent.payment_failed' ? 'failed' : 'pending';
            const err = kind === 'failed' ? pi.last_payment_error : null;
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
            };
        }
        case 'refund.created':
        case 'refund.updated':
        case 'refund.failed': {
            const r = o;
            const pi = r.payment_intent;
            if (!pi)
                return null;
            const kind = event.type === 'refund.failed' || r.status === 'failed' || r.status === 'canceled' ? 'refund_failed' : r.status === 'succeeded' ? 'refunded' : 'refund_pending';
            return { lookup: { paymentRef: pi }, facts: { kind, at, amountCents: r.amount, refundId: r.id, ...opt('declineReason', kind === 'refund_failed' ? r.failure_reason : undefined) } };
        }
        case 'charge.dispute.created':
        case 'charge.dispute.closed': {
            const d = o;
            const pi = paymentIntentId(d);
            if (!pi)
                return null;
            const closed = event.type === 'charge.dispute.closed';
            return {
                lookup: { paymentRef: pi },
                facts: {
                    kind: closed ? 'dispute_closed' : 'disputed',
                    at,
                    amountCents: d.amount,
                    dispute: { id: d.id, ...opt('status', d.status), ...opt('reason', d.reason), ...(closed ? opt('outcome', d.status) : {}) },
                },
            };
        }
        default:
            // charge.refunded repeats what the refund's own events say; payment_method.detached is about no payment.
            return null;
    }
}
function sessionKind(type, s) {
    switch (type) {
        case 'checkout.session.completed':
            return s.payment_status === 'unpaid' ? 'pending' : 'paid';
        case 'checkout.session.async_payment_succeeded':
            return 'paid';
        case 'checkout.session.async_payment_failed':
            return 'failed';
        case 'checkout.session.expired':
            return 'expired';
        default:
            return null;
    }
}
const ownCheckout = (app, customId) => {
    const tag = parseTag(customId);
    return tag?.app === app ? tag.id : undefined;
};
/** What a PayPal event says about one of the app's checkouts, or null for one that isn't about a payment. */
export function paypalTimeline(app, event, now) {
    const parsed = Date.parse(event.create_time ?? '');
    const at = Number.isFinite(parsed) ? parsed : now;
    switch (event.event_type) {
        case 'CHECKOUT.ORDER.APPROVED': {
            const order = event.resource;
            return {
                lookup: { ...opt('checkoutId', ownCheckout(app, orderCustomId(order))), processorCheckoutId: order.id },
                facts: { kind: 'approved', at, ...opt('amountCents', moneyCents(order.purchase_units?.[0]?.amount)) },
            };
        }
        case 'PAYMENT.CAPTURE.COMPLETED':
        case 'PAYMENT.CAPTURE.PENDING':
        case 'PAYMENT.CAPTURE.DECLINED':
        case 'PAYMENT.CAPTURE.DENIED': {
            const c = event.resource;
            const kind = event.event_type === 'PAYMENT.CAPTURE.COMPLETED' ? 'paid' : event.event_type === 'PAYMENT.CAPTURE.PENDING' ? 'pending' : 'failed';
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
            };
        }
        case 'PAYMENT.CAPTURE.REFUNDED':
        case 'PAYMENT.CAPTURE.REVERSED': {
            const r = event.resource;
            const captureId = refundCaptureId(r);
            if (!captureId)
                return null;
            const facts = { at, ...opt('amountCents', moneyCents(r.amount)), refundId: r.id };
            if (event.event_type === 'PAYMENT.CAPTURE.REVERSED')
                return { lookup: { paymentRef: captureId }, facts: { kind: 'reversed', ...facts, reason: REVERSED_REASON } };
            const kind = r.status === 'FAILED' || r.status === 'CANCELLED' ? 'refund_failed' : r.status === 'PENDING' ? 'refund_pending' : 'refunded';
            return { lookup: { paymentRef: captureId }, facts: { kind, ...facts } };
        }
        case 'CUSTOMER.DISPUTE.CREATED':
        case 'CUSTOMER.DISPUTE.RESOLVED': {
            const d = event.resource;
            const captureId = d.disputed_transactions?.[0]?.seller_transaction_id;
            if (!captureId)
                return null;
            return {
                lookup: { paymentRef: captureId },
                facts: {
                    kind: event.event_type === 'CUSTOMER.DISPUTE.CREATED' ? 'disputed' : 'dispute_closed',
                    at,
                    ...opt('amountCents', moneyCents(d.dispute_amount)),
                    dispute: { id: d.dispute_id, ...opt('status', d.status), ...opt('reason', d.reason), ...opt('outcome', d.dispute_outcome?.outcome_code) },
                },
            };
        }
        default:
            return null;
    }
}
/** The payment on the processor's own site, for staff: Stripe's dashboard (its test side for test keys), PayPal's activity page. */
export function dashboardUrl(c, o) {
    if (c.processor === 'stripe') {
        // Only a PaymentIntent has a payments page; a session id there would be Stripe's "not found".
        const pi = [c.paymentRef, c.processorCheckoutId].find((id) => id?.startsWith('pi_'));
        return pi ? `https://dashboard.stripe.com/${o.stripeLive ? '' : 'test/'}payments/${encodeURIComponent(pi)}` : null;
    }
    return c.paymentRef ? `${o.paypalApiBase.includes('sandbox') ? 'https://www.sandbox.paypal.com' : 'https://www.paypal.com'}/activity/payment/${encodeURIComponent(c.paymentRef)}` : null;
}
//# sourceMappingURL=timeline.js.map