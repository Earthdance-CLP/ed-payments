// The checkout state machine. Every transition checks where the row is first and answers
// already_handled when it has moved on, so a repeated webhook, a reloaded return page and the sweep
// can all race without doing anything twice (Convex runs mutations one at a time per row).
import { ConvexError, v } from 'convex/values';
import { paginationOptsValidator, paginationResultValidator } from 'convex/server';
import { mutation, query } from './_generated/server.js';
import { callHost, callbackBase, checkoutView, findSavedMethod, loadCheckout, notifyHost, openIssue, resolveIssue, view } from './lib.js';
import { dollars } from '../core/money.js';
import { MICRODEPOSITS_DAYS } from '../core/stripe.js';
import { abandonReason, callbacks, checkoutKind, checkoutStatus, declineKind, method, payer, processor, ref, startLimit } from './schema.js';
import { giveBackOne, limitsArg, takeAll } from './limits.js';
import { noteScheduleCheckout, scheduleAbandoned, scheduleFailed, schedulePaid, scheduleProcessing } from './schedules.js';
import { CAPTURE_CLAIM_MS, cancelledByBuyer, chainOf, closeChain, counts, lastInChain, openForRef, paidElsewhere, paidForRef, periodPaid } from './chain.js';
import { scheduleForThing } from './scheduleHelpers.js';
const already = v.object({ outcome: v.literal('already_handled'), status: checkoutStatus });
const createArgs = {
    app: v.string(),
    ref,
    purpose: v.string(),
    description: v.string(),
    amountCents: v.number(),
    processor,
    method,
    payer,
    returnUrl: v.string(),
    cancelUrl: v.string(),
    expiresAt: v.number(),
    context: v.optional(v.any()),
    callbacks,
    kind: v.optional(checkoutKind),
    stripeCustomerId: v.optional(v.string()),
    paymentMethodId: v.optional(v.string()),
    chargeKey: v.optional(v.string()),
    retryOf: v.optional(v.string()),
    /** A schedule's charge or first payment, and the period it pays. */
    scheduleId: v.optional(v.string()),
    schedulePeriod: v.optional(v.string()),
    bankVerification: v.optional(v.literal('microdeposits')),
    limits: v.optional(limitsArg),
    /** The payer's own key among `limits`, kept so that closing the checkout hands its start back to it. */
    startLimit: v.optional(startLimit),
    now: v.number(),
};
/**
 * Makes the row before the processor is asked, so its id can be the processor's reference. Refuses
 * past the rate limits. A charge key already used is the same charge: its checkout is returned (not
 * made), and a different charge under it is refused, as Stripe refuses a key reused with other parameters.
 */
async function insertCheckout(ctx, { limits, now, retryOf, scheduleId: givenSchedule, schedulePeriod: givenPeriod, ...a }) {
    if (!Number.isInteger(a.amountCents) || a.amountCents < 1)
        throw new ConvexError('A checkout needs an amount of at least one cent.');
    // The same charge key is the same charge: two calls at once make one row.
    if (a.chargeKey) {
        const same = await ctx.db
            .query('checkouts')
            .withIndex('by_chargeKey', (q) => q.eq('chargeKey', a.chargeKey))
            .first();
        if (same) {
            const differs = same.amountCents !== a.amountCents || same.paymentMethodId !== a.paymentMethodId || same.ref.type !== a.ref.type || same.ref.id !== a.ref.id;
            if (differs)
                throw new ConvexError('That idempotency key was already used for a different charge (another amount, payment method or thing paid for).');
            return { id: same._id, created: false };
        }
    }
    if (limits)
        await takeAll(ctx, limits, now);
    const original = retryOf ? ctx.db.normalizeId('checkouts', retryOf) : null;
    if (retryOf && !original)
        throw new ConvexError(`No checkout ${retryOf}.`);
    // One open retry at a time, decided in this transaction, so two tabs can't each start one.
    if (original) {
        const open = await ctx.db
            .query('checkouts')
            .withIndex('by_retryOf', (q) => q.eq('retryOf', original))
            .filter((q) => q.or(q.eq(q.field('status'), 'created'), q.eq(q.field('status'), 'pending'), q.eq(q.field('status'), 'processing')))
            .first();
        if (open)
            throw new ConvexError('A payment for this is already open. Reload the page to continue it.');
    }
    // A retry pays what its charge was for: a schedule's charge carries its schedule and period on,
    // so paying the retry pays the period and a second payment for it is owed back.
    const from = original && !givenSchedule ? await ctx.db.get(original) : null;
    const inherited = from?.scheduleId && from.schedulePeriod ? { scheduleId: from.scheduleId, period: from.schedulePeriod } : null;
    const scheduleId = inherited?.scheduleId ?? givenSchedule;
    const schedulePeriod = inherited?.period ?? givenPeriod;
    const schedule = scheduleId ? ctx.db.normalizeId('schedules', scheduleId) : null;
    if (scheduleId && (!schedule || !schedulePeriod))
        throw new ConvexError(`No schedule ${scheduleId}.`);
    const id = await ctx.db.insert('checkouts', {
        ...a,
        ...(original ? { retryOf: original } : {}),
        ...(schedule ? { scheduleId: schedule } : {}),
        ...(schedulePeriod ? { schedulePeriod } : {}),
        status: 'created',
        refundedCents: 0,
        createdAt: now,
    });
    if (schedule && schedulePeriod)
        await noteScheduleCheckout(ctx, schedule, id, schedulePeriod, a.kind === 'offSession', now);
    return { id, created: true };
}
export const create = mutation({
    args: createArgs,
    returns: v.string(),
    handler: async (ctx, a) => (await insertCheckout(ctx, a)).id,
});
/**
 * create, saying whether this call made the checkout, so a repeat of a charge doesn't queue it again.
 * With `failed` (chargeSaved found the method isn't saved for the payer) the charge is recorded as
 * failed in the same transaction, onFailed included, so the payer can be asked to pay on the app's
 * page (a retry needs a failed charge). A repeat finds it already failed and calls nothing again.
 */
export const createCharge = mutation({
    args: { ...createArgs, failed: v.optional(v.object({ reason: v.string(), declineCode: v.string() })) },
    returns: v.object({ id: v.string(), created: v.boolean() }),
    handler: async (ctx, { failed, ...a }) => {
        const made = await insertCheckout(ctx, a);
        if (made.created && failed)
            await failCheckout(ctx, await loadCheckout(ctx, made.id), { ...failed, declineKind: 'hard', now: a.now });
        return made;
    },
});
/**
 * create for start and startScheduleCheckout: one payment per thing, an app's ref and purpose. Decided in this
 * transaction, so two starts at once (two tabs, a reload, a double press) make one checkout:
 * - a payment for the thing that is paid or on its way, or waiting for its payer to confirm micro-deposits (paidForRef; a paid first payment of a cancelled schedule no longer counts), or a schedule
 *   for it (scheduleForThing, whatever started it), refuses the start, nothing made ({ paid });
 * - with replaces, the earlier checkout (when it is this app's for the same ref and purpose) is marked replacedBy, and one
 *   already replaced gives the replacing checkout's id back (created: false), with nothing made and no start counted;
 * - another checkout for the thing still open gives its id back the same way, for the caller to start again with it as replaces.
 */
export const createForRef = mutation({
    args: { ...createArgs, replaces: v.optional(v.string()) },
    returns: v.union(v.object({ id: v.string(), created: v.boolean() }), v.object({ paid: v.union(v.literal('paid'), v.literal('processing'), v.literal('verifying')) })),
    handler: async (ctx, { replaces, ...a }) => {
        const oldId = replaces ? ctx.db.normalizeId('checkouts', replaces) : null;
        const old = oldId ? await ctx.db.get(oldId) : null;
        const same = old && old.app === a.app && old.ref.type === a.ref.type && old.ref.id === a.ref.id && old.purpose === a.purpose ? old : null;
        if (same?.replacedBy)
            return { id: same.replacedBy, created: false };
        const paid = (await paidForRef(ctx, a)) ?? ((await scheduleForThing(ctx, a)) ? 'paid' : null);
        if (paid)
            return { paid };
        const open = await openForRef(ctx, a, same?._id);
        if (open)
            return { id: open, created: false };
        const made = await insertCheckout(ctx, a);
        // One paid that no longer counts (refunded in full) isn't the same attempt: linked, its payment would send the new one back as a second.
        if (same && same.status !== 'paid')
            await ctx.db.patch(same._id, { replacedBy: made.id });
        return made;
    },
});
/** The last checkout in a chain of presses (replacedBy), from the one an app kept; the id itself when it wasn't replaced. */
export const latest = query({
    args: { id: v.string() },
    returns: v.string(),
    handler: (ctx, { id }) => lastInChain(ctx, id),
});
/** The processor made its checkout: remember its id; the buyer is on their way. */
export const attach = mutation({
    args: { id: v.string(), processorCheckoutId: v.string() },
    returns: v.union(v.object({ outcome: v.literal('attached') }), already),
    handler: async (ctx, { id, processorCheckoutId }) => {
        const c = await loadCheckout(ctx, id);
        if (c.status !== 'created')
            return { outcome: 'already_handled', status: c.status };
        await ctx.db.patch(c._id, { status: 'pending', processorCheckoutId });
        return { outcome: 'attached' };
    },
});
/**
 * A PayPal checkout on the app's page (onPage, or onSession's retry) whose order PayPal won't take again (too many tries, expired): the
 * payment goes on under a new order. The old order is never captured (capturePaypal takes only the
 * checkout's own), and its decline was the old order's, so the new one may be captured by the
 * webhook or the sweep once the buyer approves it. Refused while a capture holds the checkout; a stale
 * claim is ignored, as the caller has just found the old order unpaid at PayPal (gone, voided or spent).
 */
export const reorder = mutation({
    args: { id: v.string(), processorCheckoutId: v.string(), now: v.number() },
    returns: v.union(v.object({ outcome: v.literal('reordered') }), already),
    handler: async (ctx, { id, processorCheckoutId, now }) => {
        const c = await loadCheckout(ctx, id);
        const live = c.captureClaimedAt !== undefined && now - c.captureClaimedAt < CAPTURE_CLAIM_MS;
        if (c.status !== 'pending' || (c.kind !== 'onPage' && c.kind !== 'onSession') || c.processor !== 'paypal' || live)
            return { outcome: 'already_handled', status: c.status };
        if (c.processorCheckoutId)
            await ctx.db.insert('formerOrders', { checkoutId: c._id, orderId: c.processorCheckoutId });
        await ctx.db.patch(c._id, { processorCheckoutId, paypalDeclinedAt: undefined, captureClaimedAt: undefined });
        return { outcome: 'reordered' };
    },
});
/** The processor couldn't make its checkout; start throws to the buyer, and the row is closed. */
export const failStart = mutation({
    args: { id: v.string(), error: v.string(), now: v.number() },
    returns: v.null(),
    handler: async (ctx, { id, error, now }) => {
        const c = await loadCheckout(ctx, id);
        if (c.status !== 'created')
            return null;
        await ctx.db.patch(c._id, { status: 'failed', lastError: error, settledAt: now, startFailedAt: now });
        await scheduleAbandoned(ctx, c, now);
        return null;
    },
});
/** A bank payment was accepted and the money is on its way (days, for ACH). The host's onProcessing is told (e.g. to pause a deadline). */
export const markProcessing = mutation({
    args: { id: v.string(), paymentRef: v.optional(v.string()), method: v.optional(method), now: v.number() },
    returns: v.union(v.object({ outcome: v.literal('processing'), closed: v.optional(v.array(v.string())) }), already),
    handler: async (ctx, { id, paymentRef, method, now }) => {
        const c = await loadCheckout(ctx, id);
        // Like settlePaid, money on its way to a checkout that expired, or whose start failed, is still money taken. A
        // payment that failed at the processor (a bounced debit, a declined capture) stays failed: a late "processing" for it is stale.
        const stale = c.status === 'failed' && c.startFailedAt === undefined;
        if (!SETTLEABLE.has(c.status) || c.status === 'processing' || stale)
            return { outcome: 'already_handled', status: c.status };
        // startFailedAt is cleared: the lift from failed is allowed once, so a later failure of this payment is final.
        const patch = { status: 'processing', paymentRef: paymentRef ?? c.paymentRef, method: method ?? c.method, lastError: undefined, lastCheckedAt: now, startFailedAt: undefined };
        await ctx.db.patch(c._id, patch);
        await resolveIssue(ctx, c._id, 'charge_unknown', now);
        // The buyer cancelled it, or another payment came first (in its chain of presses, for its schedule's period, or for
        // the thing: another start, or a schedule other than its own): the money will be owed back when it arrives
        // (settlePaid's paidElsewhere), so the sale isn't going ahead, the host isn't told and its schedule doesn't move or start.
        if (cancelledByBuyer(c) || (await paidElsewhere(ctx, c)))
            return { outcome: 'processing' };
        await scheduleProcessing(ctx, { ...c, ...patch }, now);
        await notifyHost(ctx, { ...c, ...patch }, 'onProcessing', { paymentRef: patch.paymentRef ?? null, amountCents: c.amountCents }, now);
        return { outcome: 'processing', ...(await closeChain(ctx, c, now)) };
    },
});
/**
 * A Stripe bank payment whose account was typed in by hand: nothing is debited until the payer confirms two small deposits
 * on Stripe's page (up to MICRODEPOSITS_DAYS). The checkout waits as verifying, which the sweep never expires (it reads it
 * again every six hours, as processingDue says), and the host's onVerifying is told once, with Stripe's page and the dates.
 * Only an open checkout can start waiting: one closed meanwhile had its payment canceled at Stripe.
 */
export const markVerifying = mutation({
    args: { id: v.string(), paymentRef: v.string(), url: v.string(), arrivesAt: v.number(), now: v.number() },
    returns: v.union(v.object({ outcome: v.literal('verifying') }), already),
    handler: async (ctx, { id, paymentRef, url, arrivesAt, now }) => {
        const c = await loadCheckout(ctx, id);
        if (c.status !== 'created' && c.status !== 'pending')
            return { outcome: 'already_handled', status: c.status };
        const verification = { url, arrivesAt, deadline: c.createdAt + MICRODEPOSITS_DAYS * 24 * 60 * 60_000 };
        const patch = { status: 'verifying', paymentRef, method: 'ach', verification, lastError: undefined, lastCheckedAt: now };
        await ctx.db.patch(c._id, patch);
        await notifyHost(ctx, { ...c, ...patch }, 'onVerifying', { paymentRef, amountCents: c.amountCents, verifyUrl: url, arrivesAt, deadline: verification.deadline }, now);
        return { outcome: 'verifying' };
    },
});
const SETTLEABLE = new Set(['created', 'pending', 'verifying', 'processing', 'abandoned', 'failed']);
/**
 * The money arrived. Records it and calls the host's onPaid in this same transaction, so "paid" and
 * the host's order are written together or not at all. If onPaid refuses ({ refuse }) or throws (its
 * writes roll back), or the amount isn't what was asked, the checkout is refund_needed, a refund for
 * the whole amount is recorded, and onRefundNeeded is told. A payment for a checkout that was already
 * abandoned or failed is still money taken, so it is settled the same way.
 */
export const settlePaid = mutation({
    args: {
        id: v.string(),
        paymentRef: v.string(),
        paidCents: v.number(),
        processorFeeCents: v.optional(v.number()),
        /** Recorded when attach never ran (start died after the processor made its checkout). */
        processorCheckoutId: v.optional(v.string()),
        /** How it was actually paid, when that can differ from what was asked (an on-session retry may use another method). */
        method: v.optional(method),
        now: v.number(),
    },
    returns: v.union(v.object({ outcome: v.literal('paid'), closed: v.optional(v.array(v.string())) }), v.object({ outcome: v.literal('refund_needed'), reason: v.string(), refundId: v.string() }), already),
    handler: async (ctx, { id, paymentRef, paidCents, processorFeeCents, processorCheckoutId, method, now }) => {
        const loaded = await loadCheckout(ctx, id);
        if (!SETTLEABLE.has(loaded.status))
            return { outcome: 'already_handled', status: loaded.status };
        const c = { ...loaded, method: method ?? loaded.method };
        await ctx.db.patch(c._id, {
            paymentRef,
            paidCents,
            processorFeeCents: processorFeeCents ?? c.processorFeeCents,
            settledAt: now,
            lastError: undefined,
            method: c.method,
            processorCheckoutId: c.processorCheckoutId ?? processorCheckoutId,
        });
        await resolveIssue(ctx, c._id, 'charge_unknown', now);
        // The buyer cancelled before the money arrived: they were told it wasn't taken, so it goes back.
        const cancelled = cancelledByBuyer(c);
        let refusal = cancelled
            ? 'The buyer cancelled this payment before it arrived.'
            : paidCents === c.amountCents
                ? null
                : `The processor took ${dollars(paidCents)}, not the ${dollars(c.amountCents)} asked.`;
        // A charge and its on-session retries (a schedule's period, a chain of presses) pay for one thing: the second to arrive is owed back.
        const duplicate = !refusal && (await paidElsewhere(ctx, c));
        if (duplicate)
            refusal = 'This was already paid by another payment.';
        if (!refusal && c.callbacks.onPaid) {
            const paid = { ...callbackBase(c), amountCents: c.amountCents, paidCents, paymentRef };
            const res = await callHost(ctx, c.callbacks.onPaid, paid);
            refusal = !res.ok ? res.error : res.value && typeof res.value.refuse === 'string' ? res.value.refuse || 'Refused by the app.' : null;
        }
        if (refusal === null) {
            await ctx.db.patch(c._id, { status: 'paid' });
            await schedulePaid(ctx, { ...c, status: 'paid' }, { paidCents, paymentRef }, now);
            return { outcome: 'paid', ...(await closeChain(ctx, c, now)) };
        }
        console.warn(`payments: ${c.processor} payment ${paymentRef} for checkout ${c._id} needs a refund: ${refusal}`);
        await ctx.db.patch(c._id, { status: 'refund_needed', lastError: refusal });
        const refundId = await ctx.db.insert('refunds', { checkoutId: c._id, amountCents: paidCents, reason: refusal, origin: 'needed', status: 'requested', createdAt: now, updatedAt: now });
        const updated = (await ctx.db.get(c._id)) ?? c;
        await notifyHost(ctx, updated, 'onRefundNeeded', { amountCents: c.amountCents, paidCents, paymentRef, refundId, reason: refusal }, now);
        // Money the app turned away doesn't pay the period, and charging again would only be turned away
        // too. A duplicate isn't a refusal of the period (another payment paid it), nor is a payment the buyer cancelled.
        if (!duplicate && !cancelled)
            await scheduleFailed(ctx, updated, { reason: refusal, kind: 'hard', wasProcessing: loaded.status === 'processing' }, now);
        return { outcome: 'refund_needed', reason: refusal, refundId };
    },
});
/**
 * The processor says the payment failed (a declined capture or card, a bounced bank debit), or a
 * person gave up on a charge whose outcome was unknown. Nothing to refund. `declined` marks the
 * saved method the charge used, so it isn't offered again.
 */
export const settleFailed = mutation({
    args: {
        id: v.string(),
        reason: v.string(),
        declined: v.optional(v.boolean()),
        /** The processor's code for the refusal and how bad it is (core/declines.ts), when known. */
        declineCode: v.optional(v.string()),
        declineKind: v.optional(declineKind),
        processorCheckoutId: v.optional(v.string()),
        /** Stripe gave up on a payment waiting on micro-deposits (their time ran out, too many wrong tries, it canceled the payment): a verifying checkout fails as verification_expired. */
        verificationExpired: v.optional(v.boolean()),
        now: v.number(),
    },
    returns: v.union(v.object({ outcome: v.literal('failed') }), already),
    handler: async (ctx, { id, ...f }) => {
        const c = await loadCheckout(ctx, id);
        if (c.status !== 'created' && c.status !== 'pending' && c.status !== 'verifying' && c.status !== 'processing')
            return { outcome: 'already_handled', status: c.status };
        await failCheckout(ctx, c, f);
        return { outcome: 'failed' };
    },
});
/** How a payment that waited on micro-deposits fails, whatever Stripe said. */
const VERIFICATION_EXPIRED = { reason: 'The bank account wasn’t confirmed with its two small deposits in time.', declined: false, declineCode: 'verification_expired', declineKind: 'hard' };
/** settleFailed's work on a checkout still open: the row, the method marked, the host's onFailed and the schedule, in the caller's transaction. */
async function failCheckout(ctx, c, failure) {
    // However Stripe gives up on a payment waiting on micro-deposits (its time ran out, too many wrong tries, the payment
    // canceled), nothing was debited: the payer never confirmed the account, and the host hears one code for it. The library
    // never fails one it closes itself: closeChain abandons it first, so Stripe's word of the cancel finds it settled.
    const { reason, declined, declineCode, declineKind, processorCheckoutId, now } = c.status === 'verifying' && failure.verificationExpired ? { ...failure, ...VERIFICATION_EXPIRED } : failure;
    const wasProcessing = c.status === 'processing';
    const patch = { status: 'failed', lastError: reason, settledAt: now, processorCheckoutId: c.processorCheckoutId ?? processorCheckoutId, declineCode, declineKind, parkedAt: undefined };
    await ctx.db.patch(c._id, patch);
    if (declined && c.paymentMethodId)
        await markDeclined(ctx, c.paymentMethodId, reason, now);
    await resolveIssue(ctx, c._id, 'charge_unknown', now);
    await notifyHost(ctx, { ...c, ...patch }, 'onFailed', { reason, declined: declined ?? false, wasProcessing, declineCode: declineCode ?? null }, now);
    await scheduleFailed(ctx, { ...c, ...patch }, { reason, declineCode, kind: declineKind, wasProcessing }, now);
}
/**
 * An off-session charge whose outcome isn't known (no answer, Stripe down, an odd status). The row
 * stays waiting; the attempt is counted, and with `giveUp` an issue asks a person to decide.
 */
export const noteChargeAttempt = mutation({
    args: { id: v.string(), error: v.string(), processorCheckoutId: v.optional(v.string()), giveUp: v.boolean(), max: v.number(), now: v.number() },
    returns: v.number(),
    handler: async (ctx, { id, error, processorCheckoutId, giveUp, max, now }) => {
        const c = await loadCheckout(ctx, id);
        // Settled meanwhile (the webhook won the race): nothing is unknown any more.
        if (c.status !== 'created' && c.status !== 'pending')
            return c.chargeAttempts ?? 0;
        // Handed to a person: counted as the last try, so the sweep leaves it to them.
        const attempts = giveUp ? Math.max((c.chargeAttempts ?? 0) + 1, max) : (c.chargeAttempts ?? 0) + 1;
        const ref = c.processorCheckoutId ?? processorCheckoutId;
        await ctx.db.patch(c._id, {
            chargeAttempts: attempts,
            lastTriedAt: now,
            lastError: error,
            processorCheckoutId: ref,
            status: c.status === 'created' ? 'pending' : c.status,
            ...(giveUp ? { parkedAt: now } : {}),
        });
        if (giveUp) {
            await openIssue(ctx, {
                kind: 'charge_unknown',
                key: c._id,
                checkoutId: c._id,
                processor: c.processor,
                paymentRef: ref,
                detail: `The charge of ${dollars(c.amountCents)} for ${c.description} may or may not have gone through (${error}). Retry it (${c.processor === 'paypal' ? 'PayPal refuses a second payment for the same charge' : 'Stripe replays it rather than charging twice'}) or give up on it.`,
                now,
            });
        }
        return attempts;
    },
});
/**
 * A person asked for an off-session charge to be tried again: its issue closes and the client tries
 * once more. The count is kept, since it picks the next idempotency key.
 */
export const reopenCharge = mutation({
    args: { id: v.string(), now: v.number() },
    returns: v.null(),
    handler: async (ctx, { id, now }) => {
        const c = await loadCheckout(ctx, id);
        if (c.kind !== 'offSession')
            throw new ConvexError('Only a saved-method charge can be retried.');
        if (c.status !== 'created' && c.status !== 'pending')
            throw new ConvexError(`This charge is ${c.status}; there is nothing to retry.`);
        if (c.parkedAt !== undefined)
            await ctx.db.patch(c._id, { parkedAt: undefined });
        await resolveIssue(ctx, c._id, 'charge_unknown', now);
        return null;
    },
});
/**
 * An on-session payment the bank refused: the buyer may try again on the same page, so the checkout
 * stays open. `paypalDeclinedAt`: PayPal declined what the buyer chose at capture, so only the buyer
 * captures it from now on (kept whatever later writes lastError).
 */
export const noteError = mutation({
    args: { id: v.string(), error: v.string(), paypalDeclinedAt: v.optional(v.number()) },
    returns: v.null(),
    handler: async (ctx, { id, error, paypalDeclinedAt }) => {
        const c = await loadCheckout(ctx, id);
        if (c.status === 'pending' || c.status === 'created')
            await ctx.db.patch(c._id, { lastError: error, ...(paypalDeclinedAt === undefined ? {} : { paypalDeclinedAt }) });
        return null;
    },
});
/** Expired with nothing at the processor (or, reason replaced, a later retry is taking its place); the host's onAbandoned is told why. */
export const abandon = mutation({
    args: { id: v.string(), reason: abandonReason, now: v.number() },
    returns: v.union(v.object({ outcome: v.literal('abandoned') }), already),
    handler: async (ctx, { id, reason, now }) => {
        const c = await loadCheckout(ctx, id);
        if (c.status !== 'created' && c.status !== 'pending')
            return { outcome: 'already_handled', status: c.status };
        const patch = { status: 'abandoned', settledAt: now };
        await ctx.db.patch(c._id, patch);
        await scheduleAbandoned(ctx, { ...c, ...patch }, now);
        await notifyHost(ctx, { ...c, ...patch }, 'onAbandoned', { reason }, now);
        return { outcome: 'abandoned' };
    },
});
/**
 * The buyer closed a checkout they started (Edit on the app's page): abandoned now rather than when it
 * expires, and the start it took from their own rate limit (the checkout's startLimit) handed
 * back, so editing and continuing again isn't refused as too many tries. Only a waiting checkout is
 * closed, and only once, so cancelling can't refill the limit; the overall limit keeps its count.
 * Money that arrives anyway is owed back (settlePaid). being_paid: a PayPal capture is under way, so
 * it isn't closed. check_processor: a capture claimed it and never finished; ask PayPal whether it
 * was taken, then call again with `checked`. One waiting on micro-deposits is closed only with `verifying`, which the
 * client passes once its payment is canceled at Stripe.
 */
export const cancel = mutation({
    args: {
        id: v.string(),
        /** Only for a checkout made before its own key was kept (startLimit). */
        giveBack: v.optional(startLimit),
        checked: v.optional(v.boolean()),
        /** Closed by another press (replaces): a starting schedule of it ends without telling the app. */
        replaced: v.optional(v.boolean()),
        verifying: v.optional(v.boolean()),
        /** The admin who closed it, for people reading the row. */
        by: v.optional(v.string()),
        now: v.number(),
    },
    returns: v.union(v.object({ outcome: v.literal('abandoned') }), v.object({ outcome: v.literal('being_paid') }), v.object({ outcome: v.literal('check_processor') }), already),
    handler: async (ctx, { id, giveBack, checked, replaced, verifying, by, now }) => {
        const c = await loadCheckout(ctx, id);
        if (c.status !== 'created' && c.status !== 'pending' && !(verifying && c.status === 'verifying'))
            return { outcome: 'already_handled', status: c.status };
        if (c.captureClaimedAt !== undefined && now - c.captureClaimedAt < CAPTURE_CLAIM_MS)
            return { outcome: 'being_paid' };
        if (c.captureClaimedAt !== undefined && !checked)
            return { outcome: 'check_processor' };
        const patch = { status: 'abandoned', settledAt: now, cancelledByBuyerAt: now, ...(replaced ? { closedBy: 'press' } : {}), ...(by ? { lastError: `Cancelled by ${by}.` } : {}) };
        await ctx.db.patch(c._id, patch);
        const counted = c.startLimit ?? giveBack;
        if (counted && c.createdAt > now - counted.windowMs)
            await giveBackOne(ctx, counted.key, now, counted.windowMs);
        await scheduleAbandoned(ctx, { ...c, ...patch }, now, { quiet: replaced });
        await notifyHost(ctx, { ...c, ...patch }, 'onAbandoned', { reason: replaced ? 'replaced' : 'cancelled' }, now);
        return { outcome: 'abandoned' };
    },
});
/**
 * A PayPal capture takes the checkout before asking PayPal, so the buyer's cancel can't close it
 * while the money is being taken. Refused when it isn't waiting, or another capture's claim is live.
 */
export const claimCapture = mutation({
    args: { id: v.string(), orderId: v.optional(v.string()), now: v.number() },
    returns: v.union(v.object({ claimed: v.literal(true) }), v.object({ claimed: v.literal(false), status: checkoutStatus })),
    handler: async (ctx, { id, orderId, now }) => {
        const c = await loadCheckout(ctx, id);
        const live = c.captureClaimedAt !== undefined && now - c.captureClaimedAt < CAPTURE_CLAIM_MS;
        const replaced = orderId !== undefined && c.processorCheckoutId !== undefined && c.processorCheckoutId !== orderId;
        if ((c.status !== 'created' && c.status !== 'pending') || live || replaced)
            return { claimed: false, status: c.status };
        await ctx.db.patch(c._id, { captureClaimedAt: now });
        return { claimed: true };
    },
});
/** The capture ended without taking money (declined, not approved): the buyer may cancel again. */
export const releaseCapture = mutation({
    args: { id: v.string() },
    returns: v.null(),
    handler: async (ctx, { id }) => {
        const c = await loadCheckout(ctx, id);
        if (c.captureClaimedAt !== undefined)
            await ctx.db.patch(c._id, { captureClaimedAt: undefined });
        return null;
    },
});
/** What the processor kept, learned after the sale. */
export const recordFee = mutation({
    args: { id: v.string(), processorFeeCents: v.number() },
    returns: v.null(),
    handler: async (ctx, { id, processorFeeCents }) => {
        const c = await loadCheckout(ctx, id);
        if (c.processorFeeCents !== processorFeeCents)
            await ctx.db.patch(c._id, { processorFeeCents });
        return null;
    },
});
/** How another checkout in a checkout's chain of presses stands when it was paid or is being paid by bank; null when none was. */
export const chainPaid = query({
    args: { id: v.string() },
    returns: v.union(v.literal('paid'), v.literal('processing'), v.null()),
    handler: async (ctx, { id }) => {
        const nid = ctx.db.normalizeId('checkouts', id);
        const c = nid ? await ctx.db.get(nid) : null;
        const paid = c ? (await chainOf(ctx, c)).find(counts) : undefined;
        return paid?.status === 'paid' || paid?.status === 'processing' ? paid.status : null;
    },
});
async function markDeclined(ctx, paymentMethodId, reason, now) {
    const row = await findSavedMethod(ctx, paymentMethodId);
    if (row && row.declinedAt === undefined)
        await ctx.db.patch(row._id, { declinedAt: now, declineReason: reason });
}
const nullable = v.union(checkoutView, v.null());
export const get = query({
    args: { id: v.string() },
    returns: nullable,
    handler: async (ctx, { id }) => {
        const nid = ctx.db.normalizeId('checkouts', id);
        const c = nid ? await ctx.db.get(nid) : null;
        return c ? view(c) : null;
    },
});
export const byProcessorId = query({
    args: { processorCheckoutId: v.string() },
    returns: nullable,
    handler: async (ctx, { processorCheckoutId }) => {
        const c = await ctx.db
            .query('checkouts')
            .withIndex('by_processorCheckoutId', (q) => q.eq('processorCheckoutId', processorCheckoutId))
            .first();
        return c ? view(c) : null;
    },
});
/** The checkout that had this PayPal order before it moved on to a new one (reorder), if any. */
export const byFormerOrder = query({
    args: { orderId: v.string() },
    returns: nullable,
    handler: async (ctx, { orderId }) => {
        const former = await ctx.db
            .query('formerOrders')
            .withIndex('by_orderId', (q) => q.eq('orderId', orderId))
            .first();
        const c = former ? await ctx.db.get(former.checkoutId) : null;
        return c ? view(c) : null;
    },
});
export const byPaymentRef = query({
    args: { paymentRef: v.string() },
    returns: nullable,
    handler: async (ctx, { paymentRef }) => {
        const c = await ctx.db
            .query('checkouts')
            .withIndex('by_paymentRef', (q) => q.eq('paymentRef', paymentRef))
            .first();
        return c ? view(c) : null;
    },
});
/** The checkouts for one thing in the app, newest first (at most 50). */
export const byRef = query({
    args: { ref },
    returns: v.array(checkoutView),
    handler: async (ctx, { ref }) => {
        const rows = await ctx.db
            .query('checkouts')
            .withIndex('by_ref', (q) => q.eq('ref.type', ref.type).eq('ref.id', ref.id))
            .order('desc')
            .take(50);
        return rows.map(view);
    },
});
/** Past every id that starts with a prefix: the highest one-unit character after it (an id with a rarer one there sorts past it). */
const AFTER_PREFIX = String.fromCharCode(0xffff);
/**
 * An app's checkouts whose ref is of `type` with an id starting with `prefix` (e.g. every test payment of one admin, each
 * under its own ref), a page at a time. An index range, not a scan: in ref id order (a ref's own checkouts together), not
 * by time, so sort a page by createdAt when the order matters.
 */
export const byRefPrefix = query({
    args: { app: v.string(), type: v.string(), prefix: v.string(), paginationOpts: paginationOptsValidator },
    returns: paginationResultValidator(checkoutView),
    handler: async (ctx, { app, type, prefix, paginationOpts }) => {
        const page = await ctx.db
            .query('checkouts')
            .withIndex('by_app_ref_purpose_status', (q) => q
            .eq('app', app)
            .eq('ref.type', type)
            .gte('ref.id', prefix)
            .lt('ref.id', prefix + AFTER_PREFIX))
            .paginate(paginationOpts);
        return { ...page, page: page.page.filter((c) => c.ref.id.startsWith(prefix)).map(view) };
    },
});
export const list = query({
    args: { paginationOpts: paginationOptsValidator },
    returns: paginationResultValidator(checkoutView),
    handler: async (ctx, { paginationOpts }) => {
        const page = await ctx.db.query('checkouts').withIndex('by_createdAt').order('desc').paginate(paginationOpts);
        return { ...page, page: page.page.map(view) };
    },
});
/** Checkouts in one status, newest first, a page at a time (the admin page's tabs). */
export const byStatus = query({
    args: { status: checkoutStatus, paginationOpts: paginationOptsValidator },
    returns: paginationResultValidator(checkoutView),
    handler: async (ctx, { status, paginationOpts }) => {
        const page = await ctx.db
            .query('checkouts')
            .withIndex('by_status_createdAt', (q) => q.eq('status', status))
            .order('desc')
            .paginate(paginationOpts);
        return { ...page, page: page.page.map(view) };
    },
});
/**
 * Paid checkouts with something left to refund, newest first, a page at a time (for a refund screen).
 * With `ref`, only that thing's. Fully refunded rows are left out of each page, so a page may be short.
 */
export const refundable = query({
    args: { ref: v.optional(ref), paginationOpts: paginationOptsValidator },
    returns: paginationResultValidator(checkoutView),
    handler: async (ctx, { ref, paginationOpts }) => {
        const page = ref
            ? await ctx.db
                .query('checkouts')
                .withIndex('by_ref', (q) => q.eq('ref.type', ref.type).eq('ref.id', ref.id))
                .order('desc')
                .paginate(paginationOpts)
            : await ctx.db
                .query('checkouts')
                .withIndex('by_status_createdAt', (q) => q.eq('status', 'paid'))
                .order('desc')
                .paginate(paginationOpts);
        return { ...page, page: page.page.filter((c) => c.status === 'paid' && (c.paidCents ?? 0) > c.refundedCents).map(view) };
    },
});
/** The off-session charge made under an app's idempotency key, if any. */
export const byChargeKey = query({
    args: { chargeKey: v.string() },
    returns: nullable,
    handler: async (ctx, { chargeKey }) => {
        const c = await ctx.db
            .query('checkouts')
            .withIndex('by_chargeKey', (q) => q.eq('chargeKey', chargeKey))
            .first();
        return c ? view(c) : null;
    },
});
/** Whether a schedule's period is paid (or on its way), so a retry for it is refused. */
export const schedulePeriodPaid = query({
    args: { scheduleId: v.string(), period: v.string() },
    returns: v.boolean(),
    handler: async (ctx, { scheduleId, period }) => {
        const nid = ctx.db.normalizeId('schedules', scheduleId);
        return !!nid && (await periodPaid(ctx, nid, period));
    },
});
/** The on-session retries of a checkout, newest first. */
export const retriesOf = query({
    args: { id: v.string() },
    returns: v.array(checkoutView),
    handler: async (ctx, { id }) => {
        const nid = ctx.db.normalizeId('checkouts', id);
        if (!nid)
            return [];
        const rows = await ctx.db
            .query('checkouts')
            .withIndex('by_retryOf', (q) => q.eq('retryOf', nid))
            .order('desc')
            .take(20);
        return rows.map(view);
    },
});
/** Checkouts created since a time, oldest first, a page at a time, for the nightly comparison. */
export const createdSince = query({
    args: { since: v.number(), paginationOpts: paginationOptsValidator },
    returns: paginationResultValidator(checkoutView),
    handler: async (ctx, { since, paginationOpts }) => {
        const page = await ctx.db
            .query('checkouts')
            .withIndex('by_createdAt', (q) => q.gte('createdAt', since))
            .paginate(paginationOpts);
        return { ...page, page: page.page.map(view) };
    },
});
/**
 * Waiting checkouts for sweep: every created or pending row not handed to a person, oldest expiry first. Off-session
 * charges (which never expire) are offSessionDue's, and processing ones processingDue's, so rows waiting for their
 * time can't crowd them out.
 */
export const due = query({
    args: { limit: v.number() },
    returns: v.array(checkoutView),
    handler: async (ctx, { limit }) => {
        const out = [];
        for (const status of ['created', 'pending']) {
            out.push(...(await ctx.db
                .query('checkouts')
                .withIndex('by_status_parked_expiresAt', (q) => q.eq('status', status).eq('parkedAt', undefined))
                .filter((q) => q.neq(q.field('kind'), 'offSession'))
                .take(limit)));
        }
        return out.map(view);
    },
});
/** Off-session charges still waiting, not handed to a person, last tried before `before` (never tried first, oldest first): the sweep tries those gone quiet again. */
export const offSessionDue = query({
    args: { before: v.number(), limit: v.number() },
    returns: v.array(checkoutView),
    handler: async (ctx, { before, limit }) => {
        const out = [];
        for (const status of ['created', 'pending']) {
            out.push(...(await ctx.db
                .query('checkouts')
                .withIndex('by_kind_status_parked_lastTriedAt', (q) => q.eq('kind', 'offSession').eq('status', status).eq('parkedAt', undefined).lt('lastTriedAt', before))
                .take(limit)));
        }
        return out.map(view);
    },
});
/**
 * One app's payments on their way (processing) or waiting on micro-deposits (verifying) not looked at since `before`,
 * longest first, for the sweep to read again: neither expires, and Stripe names no webhook for micro-deposits that ran out.
 */
export const processingDue = query({
    args: { app: v.string(), before: v.number(), limit: v.number() },
    returns: v.array(checkoutView),
    handler: async (ctx, { app, before, limit }) => {
        const out = [];
        for (const status of ['processing', 'verifying']) {
            out.push(...(await ctx.db
                .query('checkouts')
                .withIndex('by_app_status_lastCheckedAt', (q) => q.eq('app', app).eq('status', status).lt('lastCheckedAt', before))
                .take(limit)));
        }
        return out.map(view);
    },
});
/** The sweep is about to read a processing or verifying checkout again: noted first, so one whose read fails leaves processingDue's range too. */
export const noteChecked = mutation({
    args: { id: v.string(), now: v.number() },
    returns: v.null(),
    handler: async (ctx, { id, now }) => {
        const c = await loadCheckout(ctx, id);
        if (c.status === 'processing' || c.status === 'verifying')
            await ctx.db.patch(c._id, { lastCheckedAt: now });
        return null;
    },
});
//# sourceMappingURL=checkouts.js.map