import { type Value } from 'convex/values';
import { ProcessorError, type Payer, type Processor } from '../core/types.js';
/** What a PayPal checkout's lastError says once PayPal declined what the buyer chose (paypalDeclinedAt marks it; capturePaypal). */
export declare const PAYPAL_DECLINED = "PayPal declined the card or account the buyer chose; waiting for them to choose another.";
/** A payer as recorded: the email and name trimmed, an empty name left out. */
export declare const cleanPayer: (p: Payer) => Payer;
/** `url` with one more query parameter. Not encoded: Stripe's {CHECKOUT_SESSION_ID} must reach Stripe as it is, and PayPal's ids are letters and digits. */
export declare const withParam: (url: string, name: string, value: string) => string;
/** What the payer's page showed at the press: OnPagePayment's start args (the processor whose fields it showed, and the total). */
export interface Shown {
    processor: Processor;
    totalCents: number;
}
/**
 * Refuses, with code 'quote_changed', a start whose processor or amount isn't what the payer's page showed (`shown`), so
 * no one is charged a total they weren't shown. Called before anything is counted or asked of a processor.
 */
export declare function refuseChangedQuote(a: {
    amountCents: number;
    processor: Processor;
    shown?: Shown;
}): void;
/**
 * Refuses with a sentence the payer reads: the payment components show only a ConvexError's words (its string, or its
 * data's `message`), anything else as their own fallback sentence. `data` (e.g. { code: 'sold_out' }) goes beside the
 * message for the app's own page to act on. Use it in `start`, `onSaved`, a setup token's action, anywhere a payer's
 * press reaches the server.
 */
export declare function refuse(message: string, data?: Record<string, Value>): never;
/**
 * A thrown error as a sentence, for the server's records and logs (lastError, an issue's detail, console) and an app's own
 * catch around a library call. A payer's page shows only payerMessage's (react), an admin page adminMessage's.
 */
export declare const serverErrorText: (err: unknown) => string;
/** @deprecated Use serverErrorText. remove-after: 2027-03-01 once ed-schedule and ed-market import serverErrorText. */
export declare const errorText: (err: unknown) => string;
/** The caller's own key among a call's rate limits (Payments.limits), not the one everyone shares. */
export declare function ownLimit(limits: {
    key: string;
    windowMs: number;
}[] | undefined): {
    key: string;
    windowMs: number;
} | undefined;
/** A 4xx that says the request is wrong, not that the app's token, too many requests or the network is. */
export declare const refusesRequest: (err: unknown) => err is ProcessorError;
export type RefundState = 'done' | 'pending' | 'failed';
/** Stripe's refund status in the ledger's words. */
export declare const stripeRefundState: (status: string | null) => RefundState;
/** PayPal's refund status in the ledger's words. */
export declare const paypalRefundState: (status: string) => RefundState;
//# sourceMappingURL=util.d.ts.map