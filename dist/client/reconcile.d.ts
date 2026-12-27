import type { CheckoutView, Payments, RunActionCtx } from './index.js';
export interface ReconcileResult {
    /** Payments compared. */
    checked: number;
    opened: number;
    resolved: number;
    /** Refunds found at a processor that the ledger was missing, now recorded. */
    refundsRecorded: number;
    /** Whether PayPal's Transaction Search ran (false when PayPal refuses it or PayPal isn't set up). */
    searched: boolean;
    /** Not everything was compared: a list stopped at its page cap before its end, or a read failed and its payment (or processor) was skipped. Logged, saying which. */
    truncated: boolean;
    /** Reads that failed, each logged. */
    errors: number;
}
type Checkout = NonNullable<CheckoutView>;
type Finding = {
    kind: 'missing_here' | 'missing_there' | 'amount_differs' | 'status_differs';
    detail: string;
};
/**
 * A payment recorded here that its processor has no trace of. One still on its way holds what it pays for until it settles,
 * which it now can't by itself: whether money moved is for a person to find out, so the issue says how, and how to end it.
 */
export declare function goneThere(c: Checkout): Finding;
/** The issues key of a payment: one issue per payment and kind, whoever finds it. */
export declare const issueKey: (c: Checkout) => string;
export declare function reconcile(p: Payments, ctx: RunActionCtx, days: number): Promise<ReconcileResult>;
export {};
//# sourceMappingURL=reconcile.d.ts.map