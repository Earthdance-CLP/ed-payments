// Shared by the schedule modules: time limits, loading one, telling the host what changed, where a schedule restarts.
import { ConvexError } from 'convex/values';
import {} from './_generated/server.js';
import { hostCallbackError, openIssue } from './lib.js';
import { chargeTimeOf, firstChargeFrom, periodOf, shiftPeriod } from '../core/schedule.js';
import { scheduleBase } from './scheduleView.js';
export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;
/** Charges are never scheduled further ahead than this (a start date, a pause). */
export const MAX_AHEAD_MS = 2 * 366 * DAY;
/**
 * How long a schedule waits for a PayPal token that is saved after its first payment (vault APPROVED)
 * before the payer is asked for another method. PayPal sends it once the save is done, normally
 * within minutes.
 */
export const VAULT_WAIT_MS = 3 * DAY;
/**
 * How often the worker reads the first payment's order again while waiting for that token: the
 * order shows it once saved, whether or not VAULT.PAYMENT-TOKEN.CREATED reaches the app or names
 * the order.
 */
export const VAULT_CHECK_MS = HOUR;
/** The key of a schedule's schedule_error issue. */
export const scheduleIssueKey = (id) => `schedule:${id}`;
export async function load(ctx, id) {
    const nid = ctx.db.normalizeId('schedules', id);
    const s = nid ? await ctx.db.get(nid) : null;
    if (!s)
        throw new ConvexError(`No schedule ${id}.`);
    return s;
}
/** Calls one of the host's schedule callbacks with the schedule as it now stands; a throw (its writes rolled back) becomes a callback_failed issue. */
export async function tellHost(ctx, id, name, args, now, checkoutId) {
    const s = await ctx.db.get(id);
    const handle = s?.callbacks[name];
    if (!s || !handle)
        return;
    try {
        await ctx.runMutation(handle, { ...scheduleBase(s), ...args });
    }
    catch (err) {
        await openIssue(ctx, { kind: 'callback_failed', key: `schedule:${s._id}:${name}`, checkoutId, processor: s.processor, detail: `schedule ${name} failed: ${hostCallbackError(err)}`, now });
    }
}
export async function changed(ctx, before, changes, o) {
    await tellHost(ctx, before._id, 'onChanged', { changes, previousStatus: before.status, previousAmountCents: before.amountCents, reason: o.reason ?? null, by: o.by ?? null }, o.now);
}
/**
 * The thing's schedule (an app's ref and purpose) that pays it: one running, paused or past due. Not a cancelled or lapsed
 * one (the thing is free again), nor one starting: a starting schedule's first payment is a checkout, which counts as one.
 */
export async function scheduleForThing(ctx, t) {
    const rows = ctx.db.query('schedules').withIndex('by_ref', (q) => q.eq('ref.type', t.ref.type).eq('ref.id', t.ref.id));
    for await (const s of rows)
        if (s.app === t.app && s.purpose === t.purpose && s.status !== 'cancelled' && s.status !== 'lapsed' && s.status !== 'starting')
            return s;
    return null;
}
/** The next period that hasn't been paid, at or after `period`. */
export const unpaidFrom = (s, period) => (s.lastPaidPeriod && period <= s.lastPaidPeriod ? shiftPeriod(s.lastPaidPeriod, 1) : period);
/** Where a schedule starts again (a resume, a new method after it lapsed): the first charge time from `at` whose period is unpaid. */
export function restartAt(s, at) {
    const clock = { anchorDay: s.anchorDay, hourUTC: s.hourUTC };
    const first = firstChargeFrom(at, clock);
    const period = unpaidFrom(s, periodOf(first));
    return { period, nextChargeAt: period === periodOf(first) ? first : chargeTimeOf(period, clock) };
}
//# sourceMappingURL=scheduleHelpers.js.map