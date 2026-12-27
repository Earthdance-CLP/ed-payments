// Each checkout's timeline: what Stripe and PayPal said about it, one row per webhook event, the facts only
// (core/timeline.ts reduces the event). Recorded by `record`, its own mutation after events.finish, so a failure here can
// never undo or repeat the event's handling; read a thing's at a time.
import { v } from 'convex/values';
import { mutation, query } from './_generated/server.js';
import { checkoutStatus, method, processor, ref, timelineFacts } from './schema.js';
/** More checkouts than one thing ever has (presses, retries), and more events than one checkout ever gets; a read cut short says truncated. */
const CHECKOUTS = 50;
const ENTRIES = 100;
export const timelineLookup = v.object({ checkoutId: v.optional(v.string()), processorCheckoutId: v.optional(v.string()), paymentRef: v.optional(v.string()) });
export const timelineNote = v.object({ app: v.string(), type: v.string(), lookup: timelineLookup, facts: v.object(timelineFacts) });
async function checkoutFor(ctx, app, processor, lookup) {
    const ours = (c) => (c && c.app === app && c.processor === processor ? c : null);
    const tagged = lookup.checkoutId ? ctx.db.normalizeId('checkouts', lookup.checkoutId) : null;
    const byTag = ours(tagged ? await ctx.db.get(tagged) : null);
    if (byTag)
        return byTag;
    const pcid = lookup.processorCheckoutId;
    if (pcid) {
        const c = await ctx.db
            .query('checkouts')
            .withIndex('by_processorCheckoutId', (q) => q.eq('processorCheckoutId', pcid))
            .first();
        if (ours(c))
            return c;
        const former = await ctx.db
            .query('formerOrders')
            .withIndex('by_orderId', (q) => q.eq('orderId', pcid))
            .first();
        const moved = ours(former ? await ctx.db.get(former.checkoutId) : null);
        if (moved)
            return moved;
    }
    const pref = lookup.paymentRef;
    if (!pref)
        return null;
    return ours(await ctx.db
        .query('checkouts')
        .withIndex('by_paymentRef', (q) => q.eq('paymentRef', pref))
        .first());
}
/**
 * Adds an event to its checkout's timeline, once per event; one about no checkout of this app is left out. A hosted Stripe
 * checkout's PaymentIntent says paid and on its way again after the session's own events have: only what the session never
 * says is kept, its failures and what it waits on the payer for.
 */
export const record = mutation({
    args: { processor, eventId: v.string(), note: timelineNote },
    returns: v.null(),
    handler: async (ctx, { processor, eventId, note }) => {
        await recordTimeline(ctx, processor, eventId, note);
        return null;
    },
});
async function recordTimeline(ctx, processor, eventId, note) {
    const seen = await ctx.db
        .query('timeline')
        .withIndex('by_processor_eventId', (q) => q.eq('processor', processor).eq('eventId', eventId))
        .first();
    if (seen)
        return;
    const c = await checkoutFor(ctx, note.app, processor, note.lookup);
    if (!c)
        return;
    if ((c.kind ?? 'hosted') === 'hosted' && note.type.startsWith('payment_intent.') && note.facts.kind !== 'failed' && !note.facts.pendingReason)
        return;
    const facts = { ...note.facts };
    // Stripe's events carry no fee; the checkout has the fee its balance transaction said, read when this payment settled it.
    const samePayment = (note.lookup.paymentRef ?? c.paymentRef) === c.paymentRef;
    if (facts.kind === 'paid' && facts.feeCents === undefined && c.processorFeeCents !== undefined && samePayment)
        facts.feeCents = c.processorFeeCents;
    await ctx.db.insert('timeline', { checkoutId: c._id, processor, eventId, type: note.type, ...facts });
}
/** Deletes up to `limit` of a checkout's timeline rows before the checkout goes: how many it deleted, and whether that was all. */
export async function deleteTimeline(ctx, checkoutId, limit) {
    const rows = await ctx.db
        .query('timeline')
        .withIndex('by_checkout_at', (q) => q.eq('checkoutId', checkoutId))
        .take(limit + 1);
    const doomed = rows.slice(0, limit);
    for (const r of doomed)
        await ctx.db.delete(r._id);
    return { deleted: doomed.length, done: rows.length <= limit };
}
/**
 * Stripe tells of one refund in several events (refund.created, then refund.updated) that may say the same: the first to say
 * it is shown, so a page adding up what was refunded counts each refund once. Left out here, not when recorded, so
 * timelines already kept read right too.
 */
function withoutRepeats(rows) {
    const said = new Set();
    return rows.filter((r) => {
        if (!r.refundId)
            return true;
        const news = `${r.refundId} ${r.kind}`;
        return said.has(news) ? false : !!said.add(news);
    });
}
const entry = v.object({ eventId: v.string(), type: v.string(), ...timelineFacts });
export const checkoutTimeline = v.object({
    checkoutId: v.string(),
    processor,
    method,
    status: checkoutStatus,
    amountCents: v.number(),
    createdAt: v.number(),
    processorCheckoutId: v.union(v.string(), v.null()),
    paymentRef: v.union(v.string(), v.null()),
    entries: v.array(entry),
    /** More entries than were read: the oldest are shown, the rest left out. */
    truncated: v.boolean(),
});
/**
 * One thing's checkouts of an app, newest first, each with its timeline oldest first; truncated when it has more checkouts
 * than were read (the oldest left out). `checkouts` and `entries` lower the caps (tests).
 */
export const forRef = query({
    args: { app: v.string(), ref, checkouts: v.optional(v.number()), entries: v.optional(v.number()) },
    returns: v.object({ checkouts: v.array(checkoutTimeline), truncated: v.boolean() }),
    handler: async (ctx, { app, ref, checkouts: checkoutCap = CHECKOUTS, entries: entryCap = ENTRIES }) => {
        const read = await ctx.db
            .query('checkouts')
            .withIndex('by_app_ref_createdAt', (q) => q.eq('app', app).eq('ref.type', ref.type).eq('ref.id', ref.id))
            .order('desc')
            .take(checkoutCap + 1);
        const checkouts = await Promise.all(read.slice(0, checkoutCap).map(async (c) => {
            const rows = await ctx.db
                .query('timeline')
                .withIndex('by_checkout_at', (q) => q.eq('checkoutId', c._id))
                .take(entryCap + 1);
            return {
                checkoutId: c._id,
                processor: c.processor,
                method: c.method,
                status: c.status,
                amountCents: c.amountCents,
                createdAt: c.createdAt,
                processorCheckoutId: c.processorCheckoutId ?? null,
                paymentRef: c.paymentRef ?? null,
                truncated: rows.length > entryCap,
                entries: withoutRepeats(rows.slice(0, entryCap)).map((r) => ({
                    eventId: r.eventId,
                    type: r.type,
                    kind: r.kind,
                    at: r.at,
                    amountCents: r.amountCents,
                    feeCents: r.feeCents,
                    declineCode: r.declineCode,
                    declineReason: r.declineReason,
                    pendingReason: r.pendingReason,
                    reason: r.reason,
                    refundId: r.refundId,
                    dispute: r.dispute,
                })),
            };
        }));
        return { checkouts, truncated: read.length > checkoutCap };
    },
});
//# sourceMappingURL=timeline.js.map