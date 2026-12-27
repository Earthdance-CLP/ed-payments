// What grows with use and when it goes. Paid and refund_needed checkouts and every refund are kept
// forever: they are the financial record. Abandoned and failed checkouts go after the retention
// (default 90 days) with their timelines, webhook events and the PayPal orders checkouts moved on from after 30 days, resolved issues after 180 days, rate-limit
// counters after a day. Customers and their saved-method rows are kept: one per payer, small, and
// the record of which methods were declined.
import { v } from 'convex/values';
import { mutation } from './_generated/server.js';
import { readSettings } from './settings.js';
import { deleteTimeline } from './timeline.js';
const DAY = 24 * 60 * 60 * 1000;
export const EVENT_DAYS = 30;
export const RESOLVED_ISSUE_DAYS = 180;
/** Timeline rows deleted a run at most, whatever the checkout batch: a checkout's timeline can be long. */
const TIMELINE_BATCH = 1000;
export const cleanup = mutation({
    args: { now: v.number(), batch: v.optional(v.number()), timelineBatch: v.optional(v.number()) },
    returns: v.object({ deleted: v.number(), more: v.boolean() }),
    handler: async (ctx, { now, batch = 200, timelineBatch = TIMELINE_BATCH }) => {
        const { retentionDays } = await readSettings(ctx);
        let deleted = 0;
        let more = false;
        let timelineLeft = timelineBatch;
        for (const status of ['abandoned', 'failed']) {
            // By when it ended (settledAt, set by everything that fails or abandons a checkout), not expiresAt: one that waited
            // on micro-deposits can fail days after it would have expired.
            const old = await ctx.db
                .query('checkouts')
                .withIndex('by_status_parked_settledAt', (q) => q
                .eq('status', status)
                .eq('parkedAt', undefined)
                .gt('settledAt', 0)
                .lt('settledAt', now - retentionDays * DAY))
                .take(batch);
            for (const c of old) {
                // A failed checkout with a refund row (a failure after money moved) stays with its refund,
                // parked out of this range so it never fills the batch again.
                const refund = await ctx.db
                    .query('refunds')
                    .withIndex('by_checkout', (q) => q.eq('checkoutId', c._id))
                    .first();
                if (refund) {
                    await ctx.db.patch(c._id, { parkedAt: now });
                    continue;
                }
                if (timelineLeft === 0) {
                    more = true;
                    break;
                }
                const timeline = await deleteTimeline(ctx, c._id, timelineLeft);
                timelineLeft -= timeline.deleted;
                if (!timeline.done) {
                    more = true;
                    continue;
                }
                await ctx.db.delete(c._id);
                deleted++;
            }
            more ||= old.length === batch;
        }
        const events = await ctx.db
            .query('events')
            .withIndex('by_creation_time', (q) => q.lt('_creationTime', now - EVENT_DAYS * DAY))
            .take(batch);
        for (const e of events)
            await ctx.db.delete(e._id);
        const formerOrders = await ctx.db
            .query('formerOrders')
            .withIndex('by_creation_time', (q) => q.lt('_creationTime', now - EVENT_DAYS * DAY))
            .take(batch);
        for (const f of formerOrders)
            await ctx.db.delete(f._id);
        const issues = await ctx.db
            .query('issues')
            .withIndex('by_resolvedAt', (q) => q.gt('resolvedAt', 0).lt('resolvedAt', now - RESOLVED_ISSUE_DAYS * DAY))
            .take(batch);
        for (const i of issues)
            await ctx.db.delete(i._id);
        const limits = await ctx.db
            .query('limits')
            .withIndex('by_windowStart', (q) => q.lt('windowStart', now - DAY))
            .take(batch);
        for (const l of limits)
            await ctx.db.delete(l._id);
        deleted += events.length + formerOrders.length + issues.length + limits.length;
        return { deleted, more: more || [events, formerOrders, issues, limits].some((rows) => rows.length === batch) };
    },
});
//# sourceMappingURL=maintenance.js.map