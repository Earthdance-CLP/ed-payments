import type { Doc, Id } from './_generated/dataModel.js';
import { type MutationCtx, type QueryCtx } from './_generated/server.js';
import { type DeclineKind } from '../core/declines.js';
/** A checkout was made for a schedule (checkouts.create): it is the period's latest try. */
export declare function noteScheduleCheckout(ctx: MutationCtx, scheduleId: Id<'schedules'>, checkoutId: Id<'checkouts'>, period: string, offSession: boolean, now: number): Promise<void>;
/**
 * One refusal of the schedule's current period: retried later, or (retries used up, or a hard decline)
 * lapsed. A paused schedule (a charge on its way when the payer paused) stays paused until its own
 * time, when the period is charged again; only the error is kept, and the host told.
 */
export declare function failPeriod(ctx: MutationCtx, s: Doc<'schedules'>, f: {
    period: string;
    reason: string;
    declineCode?: string;
    kind: DeclineKind;
    now: number;
    checkoutId?: Id<'checkouts'>;
}): Promise<void>;
/** A period was paid or is on its way (a bank debit): the schedule moves to the next period. */
export declare function advance(ctx: MutationCtx, s: Doc<'schedules'>, period: string, now: number): Promise<void>;
export type CheckoutDoc = Doc<'checkouts'>;
/**
 * A schedule that never started because its first checkout expired or failed, whose first payment
 * arrived anyway on a checkout the payer didn't cancel: it starts after all, unless another schedule
 * has the thing by now (one live schedule per thing; that payment is owed back, settlePaid's paidElsewhere).
 */
export declare function revivable(ctx: QueryCtx, s: Doc<'schedules'>, c: Pick<CheckoutDoc, 'schedulePeriod' | 'cancelledByBuyerAt' | 'closedBy'>): Promise<boolean>;
/** A schedule's first payment arrived (or is on its way): it starts. */
export declare function start(ctx: MutationCtx, s: Doc<'schedules'>, c: CheckoutDoc, now: number): Promise<void>;
export declare function scheduleProcessing(ctx: MutationCtx, c: CheckoutDoc, now: number): Promise<void>;
export declare function schedulePaid(ctx: MutationCtx, c: CheckoutDoc, paid: {
    paidCents: number;
    paymentRef: string;
}, now: number): Promise<void>;
/**
 * A schedule's charge was refused, bounced or given up. The current period is retried or lapses. A
 * bank debit that bounces after the schedule moved on takes it back to that period, unless the next
 * period was already tried, or the schedule lapsed and another schedule or payment has its thing; then the host is only told.
 */
export declare function scheduleFailed(ctx: MutationCtx, c: CheckoutDoc, f: {
    reason: string;
    declineCode?: string;
    kind?: DeclineKind;
    wasProcessing: boolean;
}, now: number): Promise<void>;
/**
 * A starting schedule's first checkout was abandoned or failed: the schedule never starts. Quiet: closed by another press
 * in the same attempt (replaces, or another payment of the chain came first), which the app follows by the press itself.
 */
export declare function scheduleAbandoned(ctx: MutationCtx, c: CheckoutDoc, now: number, o?: {
    quiet?: boolean;
}): Promise<void>;
export declare function notStarted(ctx: MutationCtx, s: Doc<'schedules'>, reason: string, now: number, quiet?: boolean): Promise<void>;
//# sourceMappingURL=schedulePeriods.d.ts.map