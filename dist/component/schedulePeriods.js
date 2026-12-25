import {} from './_generated/server.js';
import {} from '../core/declines.js';
import { chargeTimeOf, retryTime, shiftPeriod } from '../core/schedule.js';
import { DAY, HOUR, tellHost, changed, scheduleIssueKey, scheduleForThing } from './scheduleHelpers.js';
import { resolveIssue } from './lib.js';
import { takenFromLapsed } from './chain.js';
/** A checkout was made for a schedule (checkouts.create): it is the period's latest try. */
export async function noteScheduleCheckout(ctx, scheduleId, checkoutId, period, offSession, now) {
    const s = await ctx.db.get(scheduleId);
    if (!s)
        return;
    if (!offSession) {
        await ctx.db.patch(s._id, { lastCheckoutId: checkoutId, updatedAt: now });
        return;
    }
    if (s.period !== period)
        return;
    // Looked at again in a day if no outcome ever comes back; an outcome sets the real next time.
    await ctx.db.patch(s._id, { lastCheckoutId: checkoutId, periodAttempts: s.periodAttempts + 1, nextChargeAt: now + DAY, chargeErrorAt: undefined, updatedAt: now });
    if (s.chargeErrorAt !== undefined)
        await resolveIssue(ctx, scheduleIssueKey(s._id), 'schedule_error', now);
}
/**
 * One refusal of the schedule's current period: retried later, or (retries used up, or a hard decline)
 * lapsed. A paused schedule (a charge on its way when the payer paused) stays paused until its own
 * time, when the period is charged again; only the error is kept, and the host told.
 */
export async function failPeriod(ctx, s, f) {
    if (s.status === 'paused') {
        await ctx.db.patch(s._id, { period: f.period, lastError: f.reason, updatedAt: f.now });
        const reported = {
            checkoutId: f.checkoutId ?? null,
            period: f.period,
            attempt: s.failures + 1,
            final: false,
            reason: f.reason,
            declineCode: f.declineCode ?? null,
            declineKind: f.kind,
            nextRetryAt: null,
        };
        return await tellHost(ctx, s._id, 'onFailed', reported, f.now, f.checkoutId);
    }
    const failures = (s.period === f.period ? s.failures : 0) + 1;
    const firstFailedAt = failures === 1 ? f.now : (s.firstFailedAt ?? f.now);
    const due = retryTime({ firstFailedAt, failures, kind: f.kind, retryDays: s.retryDays });
    // A retry whose day has already passed (the worker didn't run, an answer came late) waits an hour, so tries never come back to back.
    const retry = due === null ? null : Math.max(due, f.now + HOUR);
    await ctx.db.patch(s._id, {
        period: f.period,
        failures,
        firstFailedAt,
        lastError: f.reason,
        updatedAt: f.now,
        ...(retry === null ? { status: 'lapsed', endReason: f.reason, endedBy: undefined, endedAt: f.now } : { status: 'past_due', nextChargeAt: retry }),
    });
    await tellHost(ctx, s._id, 'onFailed', { checkoutId: f.checkoutId ?? null, period: f.period, attempt: failures, final: retry === null, reason: f.reason, declineCode: f.declineCode ?? null, declineKind: f.kind, nextRetryAt: retry }, f.now, f.checkoutId);
}
/** A period was paid or is on its way (a bank debit): the schedule moves to the next period. */
export async function advance(ctx, s, period, now) {
    const lastPaidPeriod = s.lastPaidPeriod && s.lastPaidPeriod > period ? s.lastPaidPeriod : period;
    if (s.period > period) {
        if (lastPaidPeriod !== s.lastPaidPeriod)
            await ctx.db.patch(s._id, { lastPaidPeriod, updatedAt: now });
        return;
    }
    const next = shiftPeriod(period, 1);
    // A schedule still waiting for its PayPal token is due at once, so the worker's next run reads the
    // order for it (claim's check_vault), and again each hour until the wait is over, when the payer
    // is asked for another method rather than at the next charge.
    const nextChargeAt = s.paypalVaultPending ? Math.min(chargeTimeOf(next, s), now) : chargeTimeOf(next, s);
    await ctx.db.patch(s._id, {
        lastPaidPeriod,
        period: next,
        periodAttempts: 0,
        failures: 0,
        firstFailedAt: undefined,
        lastError: undefined,
        // A paused or ended schedule keeps its own next time (or none).
        ...(s.status === 'active' || s.status === 'past_due' || s.status === 'starting' ? { status: 'active', nextChargeAt } : {}),
        updatedAt: now,
    });
}
/**
 * A schedule that never started because its first checkout expired or failed, whose first payment
 * arrived anyway on a checkout the payer didn't cancel: it starts after all, unless another schedule
 * has the thing by now (one live schedule per thing; that payment is owed back, settlePaid's paidElsewhere).
 */
export async function revivable(ctx, s, c) {
    if (s.status !== 'cancelled' || s.neverStarted !== true || (c.cancelledByBuyerAt !== undefined && c.closedBy !== 'press') || c.schedulePeriod !== s.firstPeriod)
        return false;
    const live = await scheduleForThing(ctx, s);
    return !live || live._id === s._id;
}
/** A schedule's first payment arrived (or is on its way): it starts. */
export async function start(ctx, s, c, now) {
    if (s.status === 'cancelled')
        await ctx.db.patch(s._id, { endReason: undefined, endedAt: undefined, endedBy: undefined, neverStarted: undefined });
    await advance(ctx, { ...s, status: 'starting' }, c.schedulePeriod ?? s.period, now);
    await changed(ctx, s, ['started'], { now });
}
export async function scheduleProcessing(ctx, c, now) {
    const s = c.scheduleId ? await ctx.db.get(c.scheduleId) : null;
    if (!s || !c.schedulePeriod)
        return;
    if (s.status === 'starting' || (await revivable(ctx, s, c)))
        return await start(ctx, s, c, now);
    if (s.status !== 'cancelled')
        await advance(ctx, s, c.schedulePeriod, now);
}
export async function schedulePaid(ctx, c, paid, now) {
    const s = c.scheduleId ? await ctx.db.get(c.scheduleId) : null;
    if (!s || !c.schedulePeriod)
        return;
    const first = c.schedulePeriod === s.firstPeriod;
    if (s.status === 'starting' || (await revivable(ctx, s, c)))
        await start(ctx, s, c, now);
    else if (s.status !== 'cancelled')
        await advance(ctx, s, c.schedulePeriod, now);
    await tellHost(ctx, s._id, 'onCharged', { checkoutId: c._id, period: c.schedulePeriod, paidCents: paid.paidCents, paymentRef: paid.paymentRef, first }, now, c._id);
}
/**
 * A schedule's charge was refused, bounced or given up. The current period is retried or lapses. A
 * bank debit that bounces after the schedule moved on takes it back to that period, unless the next
 * period was already tried, or the schedule lapsed and another schedule or payment has its thing; then the host is only told.
 */
export async function scheduleFailed(ctx, c, f, now) {
    const s = c.scheduleId ? await ctx.db.get(c.scheduleId) : null;
    const period = c.schedulePeriod;
    if (!s || !period || s.status === 'cancelled')
        return;
    if (s.status === 'starting')
        return await notStarted(ctx, s, 'The first payment failed.', now);
    const kind = f.kind ?? 'soft';
    if (s.period === period)
        return await failPeriod(ctx, s, { period, reason: f.reason, declineCode: f.declineCode, kind, now, checkoutId: c._id });
    // A lapsed one goes back only while nothing else has its thing (one live schedule per thing), as for resume and update.
    const backAllowed = s.status !== 'lapsed' || !(await takenFromLapsed(ctx, s));
    if (f.wasProcessing && s.period === shiftPeriod(period, 1) && s.periodAttempts === 0 && backAllowed) {
        const lastPaidPeriod = s.lastPaidPeriod === period ? undefined : s.lastPaidPeriod;
        const back = { ...s, period, failures: 0, lastPaidPeriod };
        await ctx.db.patch(s._id, { period, failures: 0, firstFailedAt: undefined, lastPaidPeriod, status: s.status === 'lapsed' ? 'active' : s.status });
        return await failPeriod(ctx, back, { period, reason: f.reason, declineCode: f.declineCode, kind, now, checkoutId: c._id });
    }
    await tellHost(ctx, s._id, 'onFailed', { checkoutId: c._id, period, attempt: 1, final: false, reason: f.reason, declineCode: f.declineCode ?? null, declineKind: kind, nextRetryAt: null }, now, c._id);
}
/**
 * A starting schedule's first checkout was abandoned or failed: the schedule never starts. Quiet: closed by another press
 * in the same attempt (replaces, or another payment of the chain came first), which the app follows by the press itself.
 */
export async function scheduleAbandoned(ctx, c, now, o = {}) {
    const s = c.scheduleId ? await ctx.db.get(c.scheduleId) : null;
    if (s?.status === 'starting')
        await notStarted(ctx, s, 'The first payment wasn’t completed.', now, o.quiet);
}
export async function notStarted(ctx, s, reason, now, quiet = false) {
    await ctx.db.patch(s._id, { status: 'cancelled', endReason: reason, endedAt: now, updatedAt: now, neverStarted: true });
    if (!quiet)
        await changed(ctx, s, ['not_started'], { reason, now });
}
//# sourceMappingURL=schedulePeriods.js.map