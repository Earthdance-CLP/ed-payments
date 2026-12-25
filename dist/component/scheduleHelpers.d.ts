import type { Doc, Id } from './_generated/dataModel.js';
import { type MutationCtx, type QueryCtx } from './_generated/server.js';
export declare const HOUR: number;
export declare const DAY: number;
/** Charges are never scheduled further ahead than this (a start date, a pause). */
export declare const MAX_AHEAD_MS: number;
/**
 * How long a schedule waits for a PayPal token that is saved after its first payment (vault APPROVED)
 * before the payer is asked for another method. PayPal sends it once the save is done, normally
 * within minutes.
 */
export declare const VAULT_WAIT_MS: number;
/**
 * How often the worker reads the first payment's order again while waiting for that token: the
 * order shows it once saved, whether or not VAULT.PAYMENT-TOKEN.CREATED reaches the app or names
 * the order.
 */
export declare const VAULT_CHECK_MS: number;
/** The key of a schedule's schedule_error issue. */
export declare const scheduleIssueKey: (id: string) => string;
export declare function load(ctx: QueryCtx, id: string): Promise<Doc<'schedules'>>;
/** Calls one of the host's schedule callbacks with the schedule as it now stands; a throw (its writes rolled back) becomes a callback_failed issue. */
export declare function tellHost(ctx: MutationCtx, id: Id<'schedules'>, name: 'onCharged' | 'onFailed' | 'onChanged', args: Record<string, unknown>, now: number, checkoutId?: Id<'checkouts'>): Promise<void>;
export type ScheduleChange = 'started' | 'not_started' | 'amount' | 'method' | 'anchor' | 'paused' | 'resumed' | 'cancelled';
export declare function changed(ctx: MutationCtx, before: Doc<'schedules'>, changes: ScheduleChange[], o: {
    reason?: string;
    by?: string;
    now: number;
}): Promise<void>;
/**
 * The thing's schedule (an app's ref and purpose) that pays it: one running, paused or past due. Not a cancelled or lapsed
 * one (the thing is free again), nor one starting: a starting schedule's first payment is a checkout, which counts as one.
 */
export declare function scheduleForThing(ctx: QueryCtx, t: {
    app: string;
    ref: {
        type: string;
        id: string;
    };
    purpose: string;
}): Promise<Doc<'schedules'> | null>;
/** The next period that hasn't been paid, at or after `period`. */
export declare const unpaidFrom: (s: Pick<Doc<"schedules">, "lastPaidPeriod">, period: string) => string;
/** Where a schedule starts again (a resume, a new method after it lapsed): the first charge time from `at` whose period is unpaid. */
export declare function restartAt(s: Doc<'schedules'>, at: number): {
    period: string;
    nextChargeAt: number;
};
//# sourceMappingURL=scheduleHelpers.d.ts.map