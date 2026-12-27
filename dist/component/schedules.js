// Repeating charges (monthly gifts). The component keeps the schedule and decides, in the same
// transaction that records each charge's outcome, what happens next: the next period, a retry a few
// days on, or lapsing. The client's worker asks claim() which charges are due and makes them as
// ordinary off-session checkouts tagged with the schedule, so refunds, disputes, the sweep and the
// nightly comparison treat them like any other payment.
import { ConvexError, v } from 'convex/values';
import { mutation, query } from './_generated/server.js';
import { method, networkRef, payer, processor, ref, scheduleCallbacks } from './schema.js';
import { findSavedMethod, openIssue } from './lib.js';
import { METHOD_NOT_SAVED, METHOD_REMOVED } from '../core/declines.js';
import { chargeTimeOf, isAnchorDay, periodOf } from '../core/schedule.js';
import { scheduleView, LIVE, viewSchedule } from './scheduleView.js';
import { DAY, HOUR, scheduleIssueKey, MAX_AHEAD_MS, VAULT_WAIT_MS, VAULT_CHECK_MS, load, changed, unpaidFrom, restartAt, scheduleForThing } from './scheduleHelpers.js';
import { sameValue } from '../core/values.js';
import { failPeriod } from './schedulePeriods.js';
import { TAKEN_FROM_LAPSED, openForRef, paidForRef, takenFromLapsed } from './chain.js';
import { VERIFYING_SENTENCE } from '../core/stripe.js';
import { paypalSaved, takesFirstMethod, keepPaypalMethod, attach } from './scheduleMethod.js';
// ── Making and reading ─────────────────────────────────────────────────────────────────────────
export const create = mutation({
    args: {
        app: v.string(),
        owner: ref,
        ref,
        purpose: v.string(),
        description: v.string(),
        payer,
        processor,
        method,
        paymentMethodId: v.optional(v.string()),
        amountCents: v.number(),
        anchorDay: v.number(),
        hourUTC: v.number(),
        retryDays: v.array(v.number()),
        firstChargeAt: v.number(),
        /** The first charge time the app gave, as it gave it (firstChargeAt is it or now): a repeat start must give the same. */
        firstChargeAsked: v.optional(v.number()),
        callbacks: scheduleCallbacks,
        context: v.optional(v.any()),
        now: v.number(),
    },
    returns: v.object({ id: v.string(), created: v.boolean(), lastCheckoutId: v.union(v.string(), v.null()) }),
    handler: async (ctx, { now, firstChargeAt, firstChargeAsked, ...a }) => {
        if (!Number.isInteger(a.amountCents) || a.amountCents < 1)
            throw new ConvexError('A schedule needs an amount of at least one cent.');
        if (!isAnchorDay(a.anchorDay))
            throw new ConvexError('A schedule’s day of the month must be 1 to 28.');
        if (!Number.isInteger(a.hourUTC) || a.hourUTC < 0 || a.hourUTC > 23)
            throw new ConvexError('A schedule’s hour must be 0 to 23 (UTC).');
        if (firstChargeAt > now + MAX_AHEAD_MS)
            throw new ConvexError('A schedule can’t start more than two years ahead.');
        if (a.retryDays.some((d) => !(d > 0)) || a.retryDays.some((d, i) => i > 0 && d <= a.retryDays[i - 1]))
            throw new ConvexError('Retry days must be positive and increasing.');
        // One schedule per thing, decided here so a double submit makes one. A first payment's start (no method yet) is
        // refused by checkouts.createForRef instead, which also counts the thing's checkouts.
        const live = a.paymentMethodId ? await scheduleForThing(ctx, a) : null;
        if (live) {
            if (!sameSchedule(live, { ...a, firstChargeAsked: laterThan(firstChargeAsked, live.createdAt) }))
                throw new ConvexError('This already has a schedule. Change or cancel that one instead.');
            return { id: live._id, created: false, lastCheckoutId: live.lastCheckoutId ?? null };
        }
        // One payment per thing, as createForRef decides it: a started payment paid or on its way refuses; an open one isn't
        // joined (a schedule on a saved method charges off-session, not on that page), so it refuses too.
        if (a.paymentMethodId) {
            const paid = await paidForRef(ctx, a);
            if (paid)
                throw new ConvexError(paid === 'paid' ? 'This is already paid.' : paid === 'verifying' ? VERIFYING_SENTENCE : 'A payment for this is already on its way.');
            if (await openForRef(ctx, a))
                throw new ConvexError('A payment for this is already open on another page. Finish it there, or close it first.');
        }
        const at = Math.max(firstChargeAt, now);
        const id = await ctx.db.insert('schedules', {
            ...a,
            firstChargeAsked: laterThan(firstChargeAsked, now),
            interval: 'month',
            status: a.paymentMethodId ? 'active' : 'starting',
            nextChargeAt: at,
            period: periodOf(at),
            firstPeriod: periodOf(at),
            periodAttempts: 0,
            failures: 0,
            createdAt: now,
            updatedAt: now,
        });
        return { id, created: true, lastCheckoutId: null };
    },
});
/**
 * A first charge time the app gave, kept only when later than the start: one at or before it is "now", the same as none, so
 * a repeat start that leaves it out (or gave the time it started) matches whenever it comes, and a later one must be the same.
 */
const laterThan = (asked, start) => (asked !== undefined && asked > start ? asked : undefined);
/** The same schedule asked for again (a double submit, a retried action): every field the app gave matches, as a reused charge key's must. */
const sameSchedule = (s, a) => s.owner.type === a.owner.type &&
    s.owner.id === a.owner.id &&
    s.paymentMethodId === a.paymentMethodId &&
    s.amountCents === a.amountCents &&
    s.anchorDay === a.anchorDay &&
    s.firstChargeAsked === a.firstChargeAsked &&
    s.description === a.description &&
    s.processor === a.processor &&
    s.method === a.method &&
    sameValue(s.payer, a.payer) &&
    sameValue(s.context ?? null, a.context ?? null);
/** A starting schedule whose first checkout couldn't even be made (the app's call threw): gone, as if never asked for. */
export const discard = mutation({
    args: { id: v.string() },
    returns: v.null(),
    handler: async (ctx, { id }) => {
        const s = await load(ctx, id);
        if (s.status === 'starting' && !s.lastCheckoutId)
            await ctx.db.delete(s._id);
        return null;
    },
});
export const get = query({
    args: { id: v.string() },
    returns: v.union(scheduleView, v.null()),
    handler: async (ctx, { id }) => {
        const nid = ctx.db.normalizeId('schedules', id);
        const s = nid ? await ctx.db.get(nid) : null;
        return s ? await viewSchedule(ctx, s) : null;
    },
});
/** An owner's schedules in one app, newest first (at most 50), ended ones included. */
export const forOwner = query({
    args: { app: v.string(), owner: ref },
    returns: v.array(scheduleView),
    handler: async (ctx, { app, owner }) => {
        const rows = await ctx.db
            .query('schedules')
            .withIndex('by_owner', (q) => q.eq('app', app).eq('owner.type', owner.type).eq('owner.id', owner.id))
            .order('desc')
            .take(50);
        return await Promise.all(rows.map((s) => viewSchedule(ctx, s)));
    },
});
export const forRef = query({
    args: { ref },
    returns: v.array(scheduleView),
    handler: async (ctx, { ref }) => {
        const rows = await ctx.db
            .query('schedules')
            .withIndex('by_ref', (q) => q.eq('ref.type', ref.type).eq('ref.id', ref.id))
            .order('desc')
            .take(50);
        return await Promise.all(rows.map((s) => viewSchedule(ctx, s)));
    },
});
/** One app's schedules the worker should act on now: due charges and retries, and pauses that have ended. */
export const due = query({
    args: { app: v.string(), now: v.number(), limit: v.number() },
    returns: v.array(v.object({ id: v.string(), app: v.string() })),
    handler: async (ctx, { app, now, limit }) => {
        const out = [];
        for (const status of ['active', 'past_due', 'paused']) {
            const rows = await ctx.db
                .query('schedules')
                .withIndex('by_app_status_nextChargeAt', (q) => q.eq('app', app).eq('status', status).lte('nextChargeAt', now))
                .take(limit);
            out.push(...rows.map((s) => ({ id: s._id, app: s.app })));
        }
        return out;
    },
});
/** Schedules still relying on a saved method (not cancelled), so it isn't removed from under them. */
export const usingMethod = query({
    args: { paymentMethodId: v.string() },
    returns: v.number(),
    handler: async (ctx, { paymentMethodId }) => {
        const rows = await ctx.db
            .query('schedules')
            .withIndex('by_paymentMethodId', (q) => q.eq('paymentMethodId', paymentMethodId))
            .take(100);
        return rows.filter((s) => s.status !== 'cancelled').length;
    },
});
// ── Charging ───────────────────────────────────────────────────────────────────────────────────
const chargePlan = v.object({
    action: v.literal('charge'),
    key: v.string(),
    period: v.string(),
    amountCents: v.number(),
    paymentMethodId: v.string(),
    owner: ref,
    ref,
    purpose: v.string(),
    description: v.string(),
    payer,
    context: v.any(),
});
/**
 * Whether a saved method can still be charged: not known to be removed. One the library has no row
 * for, at either processor, is charged, and the processor's answer decides; calling it gone would
 * lapse the schedule as a hard decline on a guess.
 */
async function methodUsable(ctx, paymentMethodId) {
    if (!paymentMethodId)
        return false;
    const row = await findSavedMethod(ctx, paymentMethodId);
    return !row || row.removedAt === undefined;
}
/**
 * The worker asks whether a schedule's charge is due, and gets what to charge, keyed by schedule and
 * period (and attempt, for retries: a refused try charged nothing). A pause that has ended resumes
 * it; a charge still open (no answer yet) holds it back an hour; a method that is gone fails the
 * period as a hard decline, without a charge. A schedule waiting for a PayPal token saved after its
 * first payment gets check_vault (read that order again) until the wait is over, then fails as
 * METHOD_NOT_SAVED, without a charge.
 */
export const claim = mutation({
    args: { id: v.string(), app: v.string(), now: v.number() },
    returns: v.union(chargePlan, v.object({ action: v.literal('wait'), reason: v.string() }), v.object({ action: v.literal('check_vault'), orderId: v.string() })),
    handler: async (ctx, { id, app, now }) => {
        let s = await load(ctx, id);
        const wait = (reason) => ({ action: 'wait', reason });
        if (s.app !== app)
            return wait('Not this app’s schedule.');
        if (!LIVE.has(s.status))
            return wait(`The schedule is ${s.status}.`);
        if (s.nextChargeAt > now)
            return wait('Not due yet.');
        if (s.status === 'paused') {
            const before = s;
            await ctx.db.patch(s._id, { status: 'active', pausedUntil: undefined, updatedAt: now });
            await changed(ctx, before, ['resumed'], { reason: 'The pause ended.', now });
            s = await load(ctx, id);
            if (s.status !== 'active')
                return wait(`The schedule is ${s.status}.`);
        }
        const period = unpaidFrom(s, s.period);
        if (period !== s.period) {
            const nextChargeAt = chargeTimeOf(period, s);
            await ctx.db.patch(s._id, { period, periodAttempts: 0, failures: 0, firstFailedAt: undefined, nextChargeAt, updatedAt: now });
            if (nextChargeAt > now)
                return wait('That period is already paid.');
            s = await load(ctx, id);
        }
        const last = s.lastCheckoutId ? await ctx.db.get(s.lastCheckoutId) : null;
        if (last && (last.status === 'created' || last.status === 'pending')) {
            await ctx.db.patch(s._id, { nextChargeAt: now + HOUR, updatedAt: now });
            return wait('The last charge hasn’t finished.');
        }
        if (!s.paymentMethodId && s.paypalVaultPending) {
            const pending = s.paypalVaultPending;
            const deadline = pending.since + VAULT_WAIT_MS;
            // Past the wait, the order is still read once more unless it was read in the last two hours: a
            // schedule paused while waiting wasn't looked at during the pause.
            const readLately = pending.lastCheckAt !== undefined && now - pending.lastCheckAt <= 2 * VAULT_CHECK_MS;
            if (now < deadline || !readLately) {
                // The worker reads the order now (paypalTokenCreated attaches what it finds); whatever it
                // finds, or if PayPal can't be reached, it is looked at again within the hour.
                const nextChargeAt = now < deadline ? Math.min(now + VAULT_CHECK_MS, deadline) : now + VAULT_CHECK_MS;
                await ctx.db.patch(s._id, { paypalVaultPending: { ...pending, lastCheckAt: now }, nextChargeAt, updatedAt: now });
                return { action: 'check_vault', orderId: pending.orderId };
            }
            const reason = 'PayPal didn’t finish saving the payment method.';
            await ctx.db.patch(s._id, { paypalVaultPending: undefined });
            await failPeriod(ctx, { ...s, paypalVaultPending: undefined }, { period: s.period, reason, declineCode: METHOD_NOT_SAVED, kind: 'hard', now });
            return wait(reason);
        }
        if (!(await methodUsable(ctx, s.paymentMethodId))) {
            await failPeriod(ctx, s, { period: s.period, reason: 'The saved payment method is gone.', declineCode: METHOD_REMOVED, kind: 'hard', now });
            return wait('The saved payment method is gone.');
        }
        // Each try of a period has its own key; one already used (its checkout settled) is skipped, so a
        // retry never replays a refused try. checkouts.create counts the try.
        let attempt = s.periodAttempts;
        const keyOf = (n) => (n === 0 ? `schedule-${s._id}-${s.period}` : `schedule-${s._id}-${s.period}-${n + 1}`);
        for (let i = 0; i < 50; i++) {
            const used = await ctx.db
                .query('checkouts')
                .withIndex('by_chargeKey', (q) => q.eq('chargeKey', `${app}:${keyOf(attempt)}`))
                .first();
            if (!used || used.status === 'created' || used.status === 'pending')
                break;
            attempt++;
        }
        if (attempt !== s.periodAttempts)
            await ctx.db.patch(s._id, { periodAttempts: attempt });
        return {
            action: 'charge',
            key: keyOf(attempt),
            period: s.period,
            amountCents: s.amountCents,
            paymentMethodId: s.paymentMethodId ?? '',
            owner: s.owner,
            ref: s.ref,
            purpose: s.purpose,
            description: s.description,
            payer: s.payer,
            context: s.context ?? null,
        };
    },
});
/**
 * The worker couldn't make a claimed charge (it threw before any checkout existed), so the schedule leaves the due range
 * rather than staying first in it: tried again in an hour, then once a day, with a schedule_error issue open for a person
 * (the app's context validator changed, say). A checkout made for it later clears both (noteScheduleCheckout).
 */
export const chargeNotMade = mutation({
    args: { id: v.string(), app: v.string(), error: v.string(), now: v.number() },
    returns: v.null(),
    handler: async (ctx, { id, app, error, now }) => {
        const s = await owned(ctx, id, app);
        if (!LIVE.has(s.status))
            return null;
        await ctx.db.patch(s._id, { nextChargeAt: now + (s.chargeErrorAt === undefined ? HOUR : DAY), chargeErrorAt: s.chargeErrorAt ?? now, updatedAt: now });
        const detail = `Schedule ${s._id}'s charge for ${s.period} couldn't be made (tried again ${s.chargeErrorAt === undefined ? 'in an hour' : 'tomorrow'}): ${error}`;
        await openIssue(ctx, { kind: 'schedule_error', key: scheduleIssueKey(s._id), processor: s.processor, detail, now });
        return null;
    },
});
/**
 * The method a starting schedule's first payment saved (Stripe's setup_future_usage, PayPal's vault
 * with purchase), recorded as the owner's saved method and the schedule's. Repeats change nothing.
 */
export const attachMethod = mutation({
    args: {
        id: v.string(),
        stripe: v.optional(v.object({ stripeCustomerId: v.string(), stripePaymentMethodId: v.string(), kind: v.union(v.literal('card'), v.literal('ach')), label: v.string() })),
        paypal: v.optional(paypalSaved),
        now: v.number(),
    },
    returns: v.null(),
    handler: async (ctx, { id, stripe, paypal, now }) => {
        const s = await load(ctx, id);
        if (!(await takesFirstMethod(ctx, s)))
            return null;
        if (stripe) {
            const customer = await ctx.db
                .query('customers')
                .withIndex('by_stripeCustomerId', (q) => q.eq('stripeCustomerId', stripe.stripeCustomerId))
                .first();
            if (!customer || customer.app !== s.app || customer.owner.type !== s.owner.type || customer.owner.id !== s.owner.id)
                throw new ConvexError('That Stripe customer isn’t this schedule’s owner’s.');
            const row = await ctx.db
                .query('paymentMethods')
                .withIndex('by_stripePaymentMethodId', (q) => q.eq('stripePaymentMethodId', stripe.stripePaymentMethodId))
                .first();
            if (!row)
                await ctx.db.insert('paymentMethods', { customerId: customer._id, stripePaymentMethodId: stripe.stripePaymentMethodId, kind: stripe.kind, label: stripe.label, createdAt: now });
            await attach(ctx, s, stripe.stripePaymentMethodId, stripe.kind, now);
        }
        else if (paypal) {
            await keepPaypalMethod(ctx, s, paypal, now);
            await attach(ctx, s, `paypal:${paypal.paymentTokenId}`, paypal.kind, now);
        }
        return null;
    },
});
/**
 * A schedule's first PayPal payment was taken but PayPal answered vault status APPROVED (or nothing):
 * the method is saved later, its token sent in VAULT.PAYMENT-TOKEN.CREATED. Recorded before the
 * payment is settled, so the schedule starts knowing it waits. The PayPal customer is the order's
 * when it names one, else the owner's (whose id the order was made with).
 */
export const awaitPaypalVault = mutation({
    args: { id: v.string(), orderId: v.string(), paypalCustomerId: v.optional(v.string()), networkRef: v.optional(networkRef), now: v.number() },
    returns: v.null(),
    handler: async (ctx, { id, orderId, paypalCustomerId, networkRef, now }) => {
        const s = await load(ctx, id);
        if (s.paypalVaultPending || !(await takesFirstMethod(ctx, s)))
            return null;
        const owners = paypalCustomerId
            ? null
            : await ctx.db
                .query('paypalCustomers')
                .withIndex('by_owner', (q) => q.eq('app', s.app).eq('owner.type', s.owner.type).eq('owner.id', s.owner.id))
                .first();
        const customer = paypalCustomerId ?? owners?.paypalCustomerId;
        await ctx.db.patch(s._id, {
            paypalVaultPending: { orderId, ...(customer ? { paypalCustomerId: customer } : {}), ...(networkRef ? { networkRef } : {}), since: now },
            updatedAt: now,
        });
        return null;
    },
});
/**
 * VAULT.PAYMENT-TOKEN.CREATED: the schedule whose first payment saved this token takes it. Found by
 * the order the event names (the checkout's order), else by the PayPal customer among this app's
 * schedules waiting for a token; with several waiting, none is guessed ('ambiguous'). A token for a
 * schedule that can't take it any more (it lapsed waiting, was cancelled, or has a method) is still
 * kept as the owner's saved method, so the app can offer it. 'saved': nothing new to attach (also a
 * token this app saved another way); 'foreign': no schedule or saved method of this app has it.
 */
export const paypalTokenCreated = mutation({
    args: { app: v.string(), orderId: v.optional(v.string()), paypal: paypalSaved, now: v.number() },
    returns: v.union(v.literal('attached'), v.literal('saved'), v.literal('ambiguous'), v.literal('foreign')),
    handler: async (ctx, { app, orderId, paypal, now }) => {
        let s = null;
        if (orderId) {
            const c = await ctx.db
                .query('checkouts')
                .withIndex('by_processorCheckoutId', (q) => q.eq('processorCheckoutId', orderId))
                .first();
            if (c && c.app === app && c.processor === 'paypal' && c.scheduleId)
                s = await ctx.db.get(c.scheduleId);
        }
        if (!s) {
            const waiting = (await ctx.db
                .query('schedules')
                .withIndex('by_app_paypalVaultCustomer', (q) => q.eq('app', app).eq('paypalVaultPending.paypalCustomerId', paypal.paypalCustomerId))
                .take(10)).filter((x) => x.status !== 'cancelled' && !x.paymentMethodId);
            if (waiting.length > 1)
                return 'ambiguous';
            s = waiting[0] ?? null;
        }
        if (!s || s.app !== app) {
            const row = await ctx.db
                .query('paypalMethods')
                .withIndex('by_paymentTokenId', (q) => q.eq('paymentTokenId', paypal.paymentTokenId))
                .first();
            const customer = row ? await ctx.db.get(row.customerId) : null;
            return customer?.app === app ? 'saved' : 'foreign';
        }
        const methodId = `paypal:${paypal.paymentTokenId}`;
        if (s.paymentMethodId === methodId)
            return 'saved';
        const takes = await takesFirstMethod(ctx, s);
        // The capture's network reference is the first payment's; a token may not carry one.
        await keepPaypalMethod(ctx, s, { ...paypal, networkRef: s.paypalVaultPending?.networkRef ?? paypal.networkRef }, now);
        if (!takes) {
            if (s.paypalVaultPending)
                await ctx.db.patch(s._id, { paypalVaultPending: undefined, updatedAt: now });
            return 'saved';
        }
        await attach(ctx, s, methodId, paypal.kind, now);
        return 'attached';
    },
});
// ── Changes from the app ───────────────────────────────────────────────────────────────────────
const changeArgs = { id: v.string(), app: v.string(), by: v.optional(v.string()), now: v.number() };
async function owned(ctx, id, app) {
    const s = await load(ctx, id);
    if (s.app !== app)
        throw new ConvexError(`No schedule ${id}.`);
    return s;
}
/**
 * New amount (from the next charge), saved method (checked by the client to be the owner's), day of
 * the month or description. A new method on a schedule being retried charges the refused period
 * again at once; on a lapsed one it starts again from the next charge date.
 */
export const update = mutation({
    args: {
        ...changeArgs,
        amountCents: v.optional(v.number()),
        paymentMethodId: v.optional(v.string()),
        processor: v.optional(processor),
        method: v.optional(method),
        anchorDay: v.optional(v.number()),
        description: v.optional(v.string()),
    },
    returns: scheduleView,
    handler: async (ctx, { id, app, by, now, ...a }) => {
        const s = await owned(ctx, id, app);
        if (s.status === 'cancelled')
            throw new ConvexError('This schedule was cancelled.');
        if (s.status === 'starting')
            throw new ConvexError('This schedule hasn’t started yet.');
        const patch = { updatedAt: now };
        const changes = [];
        if (a.amountCents !== undefined && a.amountCents !== s.amountCents) {
            if (!Number.isInteger(a.amountCents) || a.amountCents < 1)
                throw new ConvexError('A schedule needs an amount of at least one cent.');
            patch.amountCents = a.amountCents;
            changes.push('amount');
        }
        if (a.description !== undefined)
            patch.description = a.description;
        if (a.anchorDay !== undefined && a.anchorDay !== s.anchorDay) {
            if (!isAnchorDay(a.anchorDay))
                throw new ConvexError('A schedule’s day of the month must be 1 to 28.');
            patch.anchorDay = a.anchorDay;
            // The unpaid period keeps its place; only its day moves (charged now if that day has passed).
            if (s.status === 'active')
                patch.nextChargeAt = Math.max(now, chargeTimeOf(s.period, { anchorDay: a.anchorDay, hourUTC: s.hourUTC }));
            changes.push('anchor');
        }
        if (a.paymentMethodId !== undefined && a.paymentMethodId !== s.paymentMethodId) {
            patch.paymentMethodId = a.paymentMethodId;
            if (a.processor)
                patch.processor = a.processor;
            if (a.method)
                patch.method = a.method;
            changes.push('method');
            if (s.status === 'past_due')
                Object.assign(patch, { status: 'active', nextChargeAt: now, failures: 0, firstFailedAt: undefined });
            if (s.status === 'lapsed' && (await takenFromLapsed(ctx, s)))
                throw new ConvexError(TAKEN_FROM_LAPSED);
            if (s.status === 'lapsed')
                Object.assign(patch, { status: 'active', failures: 0, firstFailedAt: undefined, endReason: undefined, endedAt: undefined, periodAttempts: 0, ...restartAt(s, now) });
        }
        await ctx.db.patch(s._id, patch);
        if (changes.length)
            await changed(ctx, s, changes, { by, now });
        return await viewSchedule(ctx, await load(ctx, id));
    },
});
/** Skips charges until `until`, then the first charge date from then on charges again, by itself. */
export const pause = mutation({
    args: { ...changeArgs, until: v.number() },
    returns: scheduleView,
    handler: async (ctx, { id, app, by, now, until }) => {
        const s = await owned(ctx, id, app);
        if (!LIVE.has(s.status))
            throw new ConvexError(`A ${s.status} schedule can’t be paused.`);
        if (until <= now)
            throw new ConvexError('A pause has to end in the future.');
        if (until > now + MAX_AHEAD_MS)
            throw new ConvexError('A pause can’t be longer than two years.');
        await ctx.db.patch(s._id, { status: 'paused', pausedUntil: until, failures: 0, firstFailedAt: undefined, periodAttempts: 0, ...restartAt(s, until), updatedAt: now });
        await changed(ctx, s, ['paused'], { by, now });
        return await viewSchedule(ctx, await load(ctx, id));
    },
});
/** A paused or lapsed schedule charges again: from `at` (default now), at the first charge date of an unpaid period. */
export const resume = mutation({
    args: { ...changeArgs, at: v.optional(v.number()) },
    returns: scheduleView,
    handler: async (ctx, { id, app, by, now, at }) => {
        const s = await owned(ctx, id, app);
        if (s.status !== 'paused' && s.status !== 'lapsed')
            throw new ConvexError(`A ${s.status} schedule can’t be resumed.`);
        if (s.status === 'lapsed' && (await takenFromLapsed(ctx, s)))
            throw new ConvexError(TAKEN_FROM_LAPSED);
        if (at !== undefined && at > now + MAX_AHEAD_MS)
            throw new ConvexError('A schedule can’t start more than two years ahead.');
        await ctx.db.patch(s._id, {
            status: 'active',
            pausedUntil: undefined,
            failures: 0,
            firstFailedAt: undefined,
            periodAttempts: 0,
            endReason: undefined,
            endedAt: undefined,
            endedBy: undefined,
            ...restartAt(s, Math.max(at ?? now, now)),
            updatedAt: now,
        });
        await changed(ctx, s, ['resumed'], { by, now });
        return await viewSchedule(ctx, await load(ctx, id));
    },
});
/** Ends a schedule for good. A charge already on its way still settles (and is reported). */
export const cancel = mutation({
    args: { ...changeArgs, reason: v.string() },
    returns: scheduleView,
    handler: async (ctx, { id, app, by, now, reason }) => {
        const s = await owned(ctx, id, app);
        if (s.status === 'cancelled')
            return await viewSchedule(ctx, s);
        await ctx.db.patch(s._id, { status: 'cancelled', endReason: reason, endedBy: by, endedAt: now, updatedAt: now });
        await changed(ctx, s, ['cancelled'], { reason, by, now });
        return await viewSchedule(ctx, await load(ctx, id));
    },
});
/**
 * A saved method was removed at the processor (a PayPal account holder cancelled the agreement, the
 * card was detached at Stripe): every schedule using it is cancelled, saying so, and the method is
 * marked removed so nothing offers or charges it again.
 */
export const methodRemoved = mutation({
    args: { paymentMethodId: v.string(), reason: v.string(), now: v.number() },
    returns: v.number(),
    handler: async (ctx, { paymentMethodId, reason, now }) => {
        const method = await findSavedMethod(ctx, paymentMethodId);
        if (method && method.removedAt === undefined)
            await ctx.db.patch(method._id, { removedAt: now });
        const rows = await ctx.db
            .query('schedules')
            .withIndex('by_paymentMethodId', (q) => q.eq('paymentMethodId', paymentMethodId))
            .take(100);
        let n = 0;
        for (const s of rows) {
            if (s.status === 'cancelled')
                continue;
            await ctx.db.patch(s._id, { status: 'cancelled', endReason: reason, endedBy: 'processor', endedAt: now, updatedAt: now });
            await changed(ctx, s, ['cancelled'], { reason, by: 'processor', now });
            n++;
        }
        return n;
    },
});
export { noteScheduleCheckout, scheduleAbandoned, scheduleFailed, schedulePaid, scheduleProcessing } from './schedulePeriods.js';
//# sourceMappingURL=schedules.js.map