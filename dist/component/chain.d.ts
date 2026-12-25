import type { Doc, Id } from './_generated/dataModel.js';
import { type MutationCtx, type QueryCtx } from './_generated/server.js';
/** How long a PayPal capture's claim keeps the buyer from cancelling; after that it is stale (the capture died). */
export declare const CAPTURE_CLAIM_MS: number;
type Thing = {
    app: string;
    ref: {
        type: string;
        id: string;
    };
    purpose: string;
};
/**
 * How a started payment for the thing stands when one paid it (and wasn't refunded in full), is paying it by bank (and
 * counts: not owed back) or waits for its payer to confirm micro-deposits (verifying: it pays once they do); null when none did. A refund_needed one was turned away (the app refused it, the amount was
 * wrong, the buyer cancelled, or another payment came first, which is found itself), so it doesn't pay the thing.
 */
export declare function paidForRef(ctx: QueryCtx, t: Thing, except?: Id<'checkouts'>): Promise<'paid' | 'processing' | 'verifying' | null>;
/** Why a lapsed schedule can't start again: since it lapsed, another schedule or a started payment has the thing. */
export declare const TAKEN_FROM_LAPSED = "This is paid another way now (a new schedule or payment), so this schedule can\u2019t start again.";
/** Whether another live schedule, or a started payment paid or on its way, has the thing of lapsed schedule s. */
export declare function takenFromLapsed(ctx: QueryCtx, s: Doc<'schedules'>): Promise<boolean>;
/** The newest started checkout for the thing still open (other than `except`, the one a press is replacing). */
export declare function openForRef(ctx: QueryCtx, t: Thing, except?: Id<'checkouts'>): Promise<Id<'checkouts'> | null>;
/** The last checkout in a chain of presses (replacedBy), from the one an app kept; the id itself when it wasn't replaced. */
export declare function lastInChain(ctx: QueryCtx, id: string): Promise<string>;
/**
 * Whether the thing this checkout pays for was already paid: by the charge it retries, by another
 * retry of it, or (a schedule's) by any other payment for the same schedule and period.
 */
export declare function paidElsewhere(ctx: MutationCtx, c: Doc<'checkouts'>): Promise<boolean>;
/**
 * A press that replaced another closed it as the buyer's cancel does (closedBy 'press'), but the two are one attempt to
 * pay for one thing: a payment on the replaced one is still the attempt's, and the chain decides which pays (paidInChain).
 * One the buyer cancelled themselves (Edit) stays cancelled even when a later press names it.
 */
export declare const cancelledByBuyer: (c: Doc<"checkouts">) => boolean;
/**
 * The other checkouts linked to c by presses (replacedBy, either way): one attempt to pay for one thing, of which the
 * first payment to settle is the one paid. createForRef links only checkouts of one app, ref and purpose. Off-session
 * charges are never replaced.
 */
export declare function chainOf(ctx: QueryCtx, c: Doc<'checkouts'>): Promise<Doc<'checkouts'>[]>;
/** Whether another checkout in c's chain of presses was paid, or is being paid by bank. */
export declare function paidInChain(ctx: QueryCtx, c: Doc<'checkouts'>): Promise<boolean>;
/**
 * A payment that came first in its chain: paid, or a bank payment on its way that was told to the app. One on a checkout
 * the chain or the buyer had closed is owed back when it arrives, so it never counts, even while it is processing.
 */
export declare const counts: (x: Doc<"checkouts">) => boolean;
/**
 * c's payment came first in its chain of presses: the others still open are closed, so the buyer's other tab can't pay
 * them (a payment that comes anyway is owed back). So is one waiting on micro-deposits, in the chain or (for a started
 * payment) anywhere for the thing, as its payer could still confirm it and be debited a second time. A starting schedule
 * of theirs ends without telling the app, as for a replaced one. One a PayPal capture holds right now is left to settle,
 * and is owed back. Returns the ids closed, for the client to close at the processor too (none: nothing).
 */
export declare function closeChain(ctx: MutationCtx, c: Doc<'checkouts'>, now: number): Promise<{
    closed?: string[];
}>;
/** Whether a payment other than `except` paid (or is paying, by bank) a schedule's period. */
export declare function periodPaid(ctx: QueryCtx, scheduleId: Id<'schedules'>, period: string, except?: Id<'checkouts'>): Promise<boolean>;
export {};
//# sourceMappingURL=chain.d.ts.map