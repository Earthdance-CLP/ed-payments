import type { PaypalEvent } from './paypal.js';
import type { StripeEvent } from './stripe.js';
/**
 * paid: the money is in. pending: on its way, or waiting on the payer (a bank payment, 3-D Secure, a PayPal hold). approved:
 * the PayPal buyer approved, not yet captured. failed: refused. expired: nobody paid in time. refunded / refund_pending /
 * refund_failed: one refund and how it stands. reversed: PayPal took the payment back itself (a chargeback it settled, a
 * reversal), not a refund anyone sent. disputed / dispute_closed: a chargeback opened, and decided.
 */
export type TimelineKind = 'paid' | 'pending' | 'approved' | 'failed' | 'expired' | 'refunded' | 'refund_pending' | 'refund_failed' | 'reversed' | 'disputed' | 'dispute_closed';
export interface TimelineDispute {
    id: string;
    /** The processor's word for where it stands (needs_response, won, lost; OPEN, RESOLVED). */
    status?: string;
    reason?: string;
    /** How it ended, when it has (Stripe's final status, PayPal's outcome code). */
    outcome?: string;
}
/** One processor event about one checkout. Amounts in cents; a refund's amount is that refund's, not the total refunded. */
export interface TimelineFacts {
    kind: TimelineKind;
    /** When the processor says it happened (ms). */
    at: number;
    amountCents?: number;
    feeCents?: number;
    /** A refused payment's code (insufficient_funds, a PayPal response code); a refused refund's in declineReason. */
    declineCode?: string;
    declineReason?: string;
    /** Why a payment waits: PayPal's hold reason, or what Stripe asks of the payer (verify_with_microdeposits, use_stripe_sdk or redirect_to_url for 3-D Secure). */
    pendingReason?: string;
    /** Why, in words, when the kind alone doesn't say (a reversal's 'Reversed by PayPal', as the ledger words it). */
    reason?: string;
    refundId?: string;
    dispute?: TimelineDispute;
}
/** How the checkout an event is about is found: the app's own tag first, else the processor's ids. */
export interface TimelineLookup {
    checkoutId?: string;
    processorCheckoutId?: string;
    paymentRef?: string;
}
export interface TimelineNote {
    lookup: TimelineLookup;
    facts: TimelineFacts;
}
/** The ledger's word for a reversal (webhooks.ts), so the timeline and the refunds list say it alike. */
export declare const REVERSED_REASON = "Reversed by PayPal";
/** What a Stripe event says about one of the app's checkouts, or null for one that isn't about a payment (or isn't kept). */
export declare function stripeTimeline(app: string, event: StripeEvent): TimelineNote | null;
/** What a PayPal event says about one of the app's checkouts, or null for one that isn't about a payment. */
export declare function paypalTimeline(app: string, event: PaypalEvent, now: number): TimelineNote | null;
/** The payment on the processor's own site, for staff: Stripe's dashboard (its test side for test keys), PayPal's activity page. */
export declare function dashboardUrl(c: {
    processor: 'stripe' | 'paypal';
    paymentRef?: string | null;
    processorCheckoutId?: string | null;
}, o: {
    stripeLive: boolean;
    paypalApiBase: string;
}): string | null;
//# sourceMappingURL=timeline.d.ts.map