import type { Scheduler } from 'convex/server';
import { type StripePaymentIntent } from '../core/stripe.js';
import { type Payer, type Processor, type Ref, type SavedMethodKind } from '../core/types.js';
import type { Checkout, OnPagePayment, Payments, RunActionCtx } from './index.js';
export interface SavedMethod {
    /** Stripe's `pm_…`, or `paypal:<payment token id>` for a method in PayPal's vault. */
    paymentMethodId: string;
    processor: Processor;
    /** card or ach (Stripe), card or paypal (an account in PayPal's vault). */
    kind: 'card' | 'ach' | 'paypal';
    /** e.g. "Visa •••• 4242", "Chase bank account •••• 6789", "PayPal (jo@example.com)". */
    label: string;
    /** An off-session charge of it was declined; don't offer it again. */
    declined: boolean;
    /** With savedMethods' forAmountCents: what charging it that amount costs at the app's rates. */
    feeCents?: number;
    /** When it was saved (ms). */
    createdAt: number;
}
/** The owner's Stripe Customer, made (or adopted, when the app already had one) the first time. */
export declare function ensureCustomer(p: Payments, ctx: RunActionCtx, owner: Ref, payer: Payer | null, adopt: string | undefined): Promise<{
    email: string;
    id: string;
    stripeCustomerId: string;
} | null>;
export declare function setupPaymentMethod(p: Payments, ctx: RunActionCtx, a: {
    owner: Ref;
    payer: Payer;
    stripeCustomerId?: string;
    methods?: readonly SavedMethodKind[];
    limitKey?: string;
}): Promise<{
    clientSecret: string;
    stripeCustomerId: string;
}>;
/** Both processors' saved methods of the owner, newest first, leaving out removed ones. A processor the app hasn't set up is skipped. */
export declare function savedMethods(p: Payments, ctx: RunActionCtx, a: {
    owner: Ref;
    stripeCustomerId?: string;
    limitKey?: string;
    forAmountCents?: number;
}): Promise<SavedMethod[]>;
export type VerifiedMethod = SavedMethod & {
    /** The processor's customer the method is saved to. */
    customerId: string;
    /** Stripe methods only: the same as customerId. */
    stripeCustomerId?: string;
};
export declare function verifyMethodOwner(p: Payments, ctx: RunActionCtx, a: {
    owner: Ref;
    paymentMethodId: string;
    stripeCustomerId?: string;
    limitKey?: string;
}): Promise<VerifiedMethod>;
/** verifyMethodOwner without the rate limit, for the library's own calls. */
export declare function verifyOwner(p: Payments, ctx: RunActionCtx, a: {
    owner: Ref;
    paymentMethodId: string;
    stripeCustomerId?: string;
}): Promise<VerifiedMethod>;
/**
 * The owner removes a saved method: deleted from PayPal's vault, or detached from the Stripe Customer
 * (a key without write access to PaymentMethods can't; the method is then only hidden, and logged).
 * Either way the library never offers or charges it again. Whether it may go (a bid still relying on
 * it, say) is the app's to decide first.
 */
export declare function removeSavedMethod(p: Payments, ctx: RunActionCtx, a: {
    owner: Ref;
    paymentMethodId: string;
    stripeCustomerId?: string;
    limitKey?: string;
}): Promise<void>;
/**
 * Records what a PaymentIntent says, when it says something final enough: paid (the amount is checked
 * against the checkout by the component), processing, or waiting for its payer to confirm micro-deposits
 * (verifying: never canceled or expired here). Returns false when it is still open, waiting for the buyer
 * otherwise, canceled or odd, for the caller to decide.
 */
export declare function settleIntent(p: Payments, ctx: RunActionCtx, c: Checkout, given: StripePaymentIntent): Promise<boolean>;
/**
 * The checkouts settling a chain's first payment closed in the ledger (closeChain) are closed at Stripe too, so the
 * buyer's other tab can't pay them: a PaymentIntent canceled, a session expired. A session waiting on micro-deposits
 * can't be closed: it is complete, so it doesn't expire, and Stripe won't cancel a session's PaymentIntent. Its payer can
 * still confirm the deposits at Stripe. PayPal orders need nothing, as a closed checkout's order is never captured. Best
 * effort: a payment that comes anyway is owed back.
 */
export declare function closeAtProcessor(p: Payments, ctx: RunActionCtx, settled: object): Promise<void>;
/**
 * This checkout's PaymentIntent, found among the customer's own since it started (after a try whose
 * answer never came back). Null only when Stripe has certainly none; when the list is too long to
 * be sure, it throws, so nobody charges again on a guess.
 */
export declare function findIntent(p: Payments, c: Checkout): Promise<StripePaymentIntent | null>;
/**
 * Charges an off-session checkout. A decline fails it (onFailed, the method marked declined). A
 * transient error (no answer, 429, 5xx) is tried again a minute later, then two... up to
 * MAX_CHARGE_ATTEMPTS, after which (or at once, for anything else odd) a charge_unknown issue asks a
 * person. Before trying again, the customer's PaymentIntents are searched for this checkout, since an
 * unanswered try may have charged: Stripe replays a key's first answer (even a 500), so a later try
 * uses a new key only after that search found nothing.
 */
export declare function chargeNow(p: Payments, ctx: RunActionCtx & {
    scheduler: Scheduler;
}, checkoutId: string, manual: boolean): Promise<void>;
/** What the sweep does with an off- or on-session checkout. Returns whether it looked at it. */
export declare function sweepIntent(p: Payments, ctx: RunActionCtx & {
    scheduler: Scheduler;
}, c: Checkout, expired: boolean, now: number): Promise<boolean>;
/** The return page for an on-session payment (Stripe adds ?payment_intent= after a redirect, e.g. a bank login or 3-D Secure). */
export declare function completeIntentReturn(p: Payments, ctx: RunActionCtx, c: Checkout): Promise<void>;
/** A PaymentIntent the buyer can still pay on the page: none tried yet, declined, or waiting for them (3-D Secure). */
export declare const REUSABLE_INTENT: ReadonlySet<string>;
/** A retry's payment at the processor. Another press may ask for it again under the same key (resume), so all of it comes from the row. */
export declare function startRetry(p: Payments, ctx: RunActionCtx, c: Checkout): Promise<{
    id: string;
    onPage: OnPagePayment;
}>;
export declare function retryOnSession(p: Payments, ctx: RunActionCtx, a: {
    checkoutId: string;
    expiresAt?: number;
    limitKey?: string;
}): Promise<{
    checkoutId: string;
    clientSecret: string;
}>;
/** The same as retryOnSession, paid with PayPal's buttons (a PayPal account or a card) on the app's page. */
export declare function retryWithPaypal(p: Payments, ctx: RunActionCtx, a: {
    checkoutId: string;
    returnPath: string;
    expiresAt?: number;
    limitKey?: string;
}): Promise<{
    checkoutId: string;
    embedded: {
        processor: 'paypal';
        orderId: string;
        clientId: string;
        returnUrl: string;
    };
}>;
/**
 * A payment_intent.* webhook for an off- or on-session checkout. succeeded, processing and requires_action
 * (micro-deposits) settle (from a fresh read of the PaymentIntent). payment_failed: an accepted bank payment that bounced, or an
 * off-session charge declined, fails the checkout, unless a fresh read says it is on its way or paid after all; on the app's
 * page the buyer may simply try again, so there it is only noted.
 */
export declare function onIntentEvent(p: Payments, ctx: RunActionCtx, type: string, pi: StripePaymentIntent): Promise<'handled' | 'ignored' | 'foreign'>;
//# sourceMappingURL=saved.d.ts.map