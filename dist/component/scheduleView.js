// What a schedule looks like to the host: the view returned by queries, and the fields every schedule callback gets.
import { v } from 'convex/values';
import {} from './_generated/server.js';
import { method, payer, processor, ref, scheduleStatus } from './schema.js';
import { findSavedMethod } from './lib.js';
export const scheduleView = v.object({
    id: v.string(),
    app: v.string(),
    owner: ref,
    ref,
    purpose: v.string(),
    description: v.string(),
    payer,
    processor,
    method,
    paymentMethodId: v.union(v.string(), v.null()),
    /** The method's label as savedMethods gives it ("Visa •••• 4242"); null without a method. */
    methodLabel: v.union(v.string(), v.null()),
    amountCents: v.number(),
    interval: v.literal('month'),
    anchorDay: v.number(),
    hourUTC: v.number(),
    status: scheduleStatus,
    /** When the next charge (or retry, or the end of a pause) is due; null once lapsed or cancelled, or while starting. */
    nextChargeAt: v.union(v.number(), v.null()),
    period: v.string(),
    lastPaidPeriod: v.union(v.string(), v.null()),
    pausedUntil: v.union(v.number(), v.null()),
    failures: v.number(),
    lastCheckoutId: v.union(v.string(), v.null()),
    lastError: v.union(v.string(), v.null()),
    endReason: v.union(v.string(), v.null()),
    endedBy: v.union(v.string(), v.null()),
    endedAt: v.union(v.number(), v.null()),
    context: v.any(),
    createdAt: v.number(),
    updatedAt: v.number(),
});
export const LIVE = new Set(['active', 'paused', 'past_due']);
export const nextOf = (s) => (LIVE.has(s.status) ? s.nextChargeAt : null);
export async function viewSchedule(ctx, s) {
    const saved = s.paymentMethodId ? await findSavedMethod(ctx, s.paymentMethodId) : null;
    return {
        id: s._id,
        app: s.app,
        owner: s.owner,
        ref: s.ref,
        purpose: s.purpose,
        description: s.description,
        payer: s.payer,
        processor: s.processor,
        method: s.method,
        paymentMethodId: s.paymentMethodId ?? null,
        methodLabel: saved?.label ?? null,
        amountCents: s.amountCents,
        interval: s.interval,
        anchorDay: s.anchorDay,
        hourUTC: s.hourUTC,
        status: s.status,
        nextChargeAt: nextOf(s),
        period: s.period,
        lastPaidPeriod: s.lastPaidPeriod ?? null,
        pausedUntil: s.pausedUntil ?? null,
        failures: s.failures,
        lastCheckoutId: s.lastCheckoutId ?? null,
        lastError: s.lastError ?? null,
        endReason: s.endReason ?? null,
        endedBy: s.endedBy ?? null,
        endedAt: s.endedAt ?? null,
        context: s.context ?? null,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
    };
}
/** The fields every schedule callback gets. */
export function scheduleBase(s) {
    return {
        scheduleId: s._id,
        ref: s.ref,
        purpose: s.purpose,
        owner: s.owner,
        payer: s.payer,
        processor: s.processor,
        method: s.method,
        paymentMethodId: s.paymentMethodId ?? null,
        amountCents: s.amountCents,
        status: s.status,
        nextChargeAt: nextOf(s),
        context: s.context ?? null,
    };
}
//# sourceMappingURL=scheduleView.js.map