// The refund ledger. A refund is requested (by a person, or because a sale was refused), approved,
// sent through the processor (begin, then finish), or recorded as done by hand, or dismissed.
// Refunds seen at the processor that match no row (made in a dashboard) are recorded as external.
// Rows are never deleted: they are the financial record.
import { ConvexError, v } from 'convex/values';
import { mutation, query } from './_generated/server.js';
import { COMMITTED_REFUND, loadCheckout, notifyHost, openIssue, refundViewOf, refundView, refundsOf } from './lib.js';
import { dollars } from '../core/money.js';
import { refundKey } from '../core/keys.js';
import { idMayBeFormer, retired, whichRefund } from './refundMatch.js';
import { hostData as hostDataValidator, processor } from './schema.js';
async function loadRefund(ctx, id) {
    const nid = ctx.db.normalizeId('refunds', id);
    const r = nid ? await ctx.db.get(nid) : null;
    if (!r)
        throw new ConvexError(`No refund ${id}.`);
    return r;
}
/**
 * What is left to refund once refunds done and in progress, and Stripe disputes lost, are taken off,
 * leaving out `except`. A PayPal dispute lost comes back as a refund or reversal event, recorded
 * as an external refund, so it is already in refundedCents.
 */
async function remaining(ctx, c, except) {
    const inFlight = (await refundsOf(ctx, c._id)).filter((r) => r._id !== except && COMMITTED_REFUND.has(r.status)).reduce((sum, r) => sum + r.amountCents, 0);
    const disputes = c.processor === 'stripe'
        ? await ctx.db
            .query('disputes')
            .withIndex('by_checkout', (q) => q.eq('checkoutId', c._id))
            .collect()
        : [];
    const lost = disputes.filter((d) => d.status === 'lost').reduce((sum, d) => sum + (d.amountCents ?? c.paidCents ?? 0), 0);
    return (c.paidCents ?? 0) - c.refundedCents - inFlight - lost;
}
/** While the buyer's bank or PayPal holds a dispute, refunding too would give the money back twice if it is lost. */
function notDisputed(c) {
    if (c.disputed)
        throw new ConvexError('This payment is disputed by the buyer; refund it once the dispute has ended.');
}
/** Where a checkout's refunds stand, for onRefunded. */
const refundState = (c, refundedCents) => ({
    refundedCents,
    paidCents: c.paidCents ?? 0,
    paymentRef: c.paymentRef ?? null,
    full: refundedCents >= (c.paidCents ?? 0),
});
/** Counts a refund as done: adds it to the checkout's refundedCents and tells the host. */
async function counted(ctx, r, now) {
    const c = await loadCheckout(ctx, r.checkoutId);
    const refundedCents = c.refundedCents + r.amountCents;
    await ctx.db.patch(c._id, { refundedCents });
    await notifyHost(ctx, { ...c, refundedCents }, 'onRefunded', { refundId: r._id, amountCents: r.amountCents, ...refundState(c, refundedCents), origin: r.origin, ...(r.hostData ? { hostData: r.hostData } : {}) }, now);
}
const HOST_DATA_ENTRIES = 10;
const HOST_DATA_CHARS = 200;
/** The host's notes are a few short strings, not a place to store records. */
function checkHostData(data) {
    if (!data)
        return;
    const entries = Object.entries(data);
    if (entries.length > HOST_DATA_ENTRIES)
        throw new ConvexError(`A refund keeps at most ${HOST_DATA_ENTRIES} notes from the app.`);
    if (entries.some(([k, val]) => k.length > HOST_DATA_CHARS || val.length > HOST_DATA_CHARS))
        throw new ConvexError(`A refund's notes from the app are at most ${HOST_DATA_CHARS} characters each.`);
}
/** Asks for a refund of a paid checkout; the whole remaining amount unless given. `hostData` is kept on it and passed to on.refunded. */
export const request = mutation({
    args: { checkoutId: v.string(), amountCents: v.optional(v.number()), reason: v.string(), by: v.optional(v.string()), hostData: v.optional(hostDataValidator), now: v.number() },
    returns: v.string(),
    handler: async (ctx, { checkoutId, amountCents, reason, by, hostData, now }) => {
        checkHostData(hostData);
        const c = await loadCheckout(ctx, checkoutId);
        if (c.status !== 'paid' && c.status !== 'refund_needed')
            throw new ConvexError('Only a paid checkout can be refunded.');
        notDisputed(c);
        const left = await remaining(ctx, c);
        const amount = amountCents ?? left;
        if (!Number.isInteger(amount) || amount < 1)
            throw new ConvexError(left < 1 ? 'Nothing is left to refund on this payment.' : 'A refund needs an amount of at least one cent.');
        if (amount > left)
            throw new ConvexError(`Only ${dollars(Math.max(left, 0))} is left to refund on this payment.`);
        return await ctx.db.insert('refunds', {
            checkoutId: c._id,
            amountCents: amount,
            reason: reason.trim() || 'Refund',
            origin: 'requested',
            status: 'requested',
            requestedBy: by,
            hostData,
            createdAt: now,
            updatedAt: now,
        });
    },
});
export const approve = mutation({
    args: { refundId: v.string(), by: v.optional(v.string()), now: v.number() },
    returns: v.null(),
    handler: async (ctx, { refundId, by, now }) => {
        const r = await loadRefund(ctx, refundId);
        if (r.status !== 'requested')
            throw new ConvexError(`This refund is ${r.status}, not waiting for approval.`);
        await ctx.db.patch(r._id, { status: 'approved', approvedBy: by, updatedAt: now });
        return null;
    },
});
const sendable = v.object({
    state: v.literal('send'),
    refundId: v.string(),
    /** The idempotency key for this send. */
    key: v.string(),
    checkoutId: v.string(),
    app: v.string(),
    processor,
    paymentRef: v.string(),
    amountCents: v.number(),
});
/**
 * Claims a refund for sending: approved (or requested, when the host skips approval) or failed
 * before. Checks the amount against what is left. Returns what the processor call needs.
 */
export const begin = mutation({
    args: { refundId: v.string(), skipApproval: v.boolean(), by: v.optional(v.string()), now: v.number() },
    returns: v.union(sendable, v.object({ state: v.literal('already'), status: v.string() })),
    handler: async (ctx, { refundId, skipApproval, by, now }) => {
        const r = await loadRefund(ctx, refundId);
        const ready = r.status === 'approved' || r.status === 'failed' || (skipApproval && r.status === 'requested');
        if (!ready) {
            if (r.status === 'requested')
                throw new ConvexError('This refund needs approving before it is sent.');
            return { state: 'already', status: r.status };
        }
        const c = await loadCheckout(ctx, r.checkoutId);
        if (!c.paymentRef)
            throw new ConvexError('This payment has no processor reference to refund.');
        notDisputed(c);
        const left = await remaining(ctx, c, r._id);
        if (r.amountCents > left)
            throw new ConvexError(`Only ${dollars(left)} is left to refund on this payment.`);
        // A refund the processor refused is a new attempt under a new key; otherwise the same key, so a
        // repeat can never refund twice. The refused attempt's refund, if it made one, isn't this attempt's.
        const again = r.status === 'failed';
        const attempts = (r.attempts ?? 0) + (again ? 1 : 0);
        await ctx.db.patch(r._id, {
            status: 'sending',
            ...(again ? retired(r) : {}),
            error: undefined,
            attempts,
            updatedAt: now,
            lastCheckedAt: now,
            approvedBy: r.approvedBy ?? (r.status === 'requested' ? by : undefined),
        });
        const key = refundKey(r._id, attempts);
        return { state: 'send', refundId: r._id, key, checkoutId: c._id, app: c.app, processor: c.processor, paymentRef: c.paymentRef, amountCents: r.amountCents };
    },
});
/**
 * After the processor call. ok + done: sent, counted, the host told. ok but the processor says it is
 * still pending: stays sending with its id (sweep or a webhook finishes it). Unknown (the call timed
 * out or the processor was down): stays sending, so sweep sends again under the same key. Not ok:
 * the processor refused; failed, and may be sent again as a new attempt. `key` is the one it was sent
 * under: an answer to an earlier attempt, coming after the refund was sent again, says nothing of this one.
 */
export const finish = mutation({
    args: {
        refundId: v.string(),
        key: v.optional(v.string()),
        ok: v.boolean(),
        done: v.boolean(),
        unknown: v.optional(v.boolean()),
        processorRefundId: v.optional(v.string()),
        error: v.optional(v.string()),
        now: v.number(),
    },
    returns: v.null(),
    handler: async (ctx, { refundId, key, ok, done, unknown, processorRefundId, error, now }) => {
        const r = await loadRefund(ctx, refundId);
        if (r.status !== 'sending' || (key !== undefined && key !== refundKey(r._id, r.attempts ?? 0)))
            return null;
        if (unknown) {
            await ctx.db.patch(r._id, { error: error ?? 'The processor didn’t answer; it will be asked again.', updatedAt: now });
            return null;
        }
        if (!ok) {
            await ctx.db.patch(r._id, { status: 'failed', error: error ?? 'The processor refused the refund.', processorRefundId: processorRefundId ?? r.processorRefundId, updatedAt: now });
            return null;
        }
        if (!done) {
            await ctx.db.patch(r._id, { processorRefundId: processorRefundId ?? r.processorRefundId, updatedAt: now });
            return null;
        }
        await ctx.db.patch(r._id, { status: 'sent', processorRefundId: processorRefundId ?? r.processorRefundId, sentAt: now, updatedAt: now });
        await counted(ctx, r, now);
        return null;
    },
});
/** Refunded outside the app (in a processor's dashboard, by cheque): counted, with a note. */
export const markManual = mutation({
    args: { refundId: v.string(), by: v.optional(v.string()), note: v.optional(v.string()), now: v.number() },
    returns: v.null(),
    handler: async (ctx, { refundId, by, note, now }) => {
        const r = await loadRefund(ctx, refundId);
        if (r.status !== 'requested' && r.status !== 'approved' && r.status !== 'failed')
            throw new ConvexError(`This refund is already ${r.status}.`);
        const c = await loadCheckout(ctx, r.checkoutId);
        // Refunded in the dashboard, the processor's webhook usually arrives before anyone clicks here,
        // as an external row: this request is that refund, so it is closed against it, not counted again.
        const external = (await refundsOf(ctx, c._id)).find((x) => x.origin === 'external' && x.status === 'sent' && x.amountCents === r.amountCents && !x.requestedBy);
        if (external) {
            // The host was already told without this request's notes; they are copied for the ledger.
            await ctx.db.patch(external._id, { reason: r.reason, requestedBy: r.requestedBy ?? by ?? 'unknown', note: note?.trim() || external.note, hostData: r.hostData ?? external.hostData });
            await ctx.db.patch(r._id, {
                status: 'dismissed',
                approvedBy: r.approvedBy ?? by,
                note: `Refunded at the processor as ${external.processorRefundId ?? 'an external refund'}.`,
                updatedAt: now,
            });
            return null;
        }
        notDisputed(c);
        const left = await remaining(ctx, c, r._id);
        if (r.amountCents > left)
            throw new ConvexError(`Only ${dollars(Math.max(left, 0))} is left unrefunded on this payment; check the processor before marking this one done.`);
        // A failed attempt's refund isn't this one: its id gives way to the one made by hand, if the processor has it.
        await ctx.db.patch(r._id, { status: 'manual', ...(r.status === 'failed' ? retired(r) : {}), approvedBy: r.approvedBy ?? by, note: note?.trim() || undefined, sentAt: now, updatedAt: now });
        await counted(ctx, r, now);
        return null;
    },
});
export const dismiss = mutation({
    args: { refundId: v.string(), by: v.optional(v.string()), note: v.optional(v.string()), now: v.number() },
    returns: v.null(),
    handler: async (ctx, { refundId, by, note, now }) => {
        const r = await loadRefund(ctx, refundId);
        if (r.status !== 'requested' && r.status !== 'approved' && r.status !== 'failed')
            throw new ConvexError(`This refund is already ${r.status}.`);
        await ctx.db.patch(r._id, { status: 'dismissed', approvedBy: r.approvedBy ?? by, note: note?.trim() || undefined, updatedAt: now });
        return null;
    },
});
/**
 * A refund seen at the processor (webhook, sweep or the nightly comparison), put on the row it is
 * (whichRefund; `refundId` is the row the library tagged it with, from Stripe metadata or PayPal
 * custom_id) or a new external one. Returns foreign when no checkout has this payment reference.
 */
export const recordExternal = mutation({
    args: {
        processor,
        paymentRef: v.string(),
        processorRefundId: v.string(),
        amountCents: v.number(),
        state: v.union(v.literal('done'), v.literal('pending'), v.literal('failed')),
        refundId: v.optional(v.string()),
        reason: v.optional(v.string()),
        now: v.number(),
    },
    returns: v.union(v.literal('foreign'), v.literal('recorded'), v.literal('updated'), v.literal('unchanged')),
    handler: async (ctx, a) => {
        const c = await ctx.db
            .query('checkouts')
            .withIndex('by_paymentRef', (q) => q.eq('paymentRef', a.paymentRef))
            .first();
        if (!c || c.processor !== a.processor)
            return 'foreign';
        const rows = await refundsOf(ctx, c._id);
        const match = whichRefund(rows, { processorRefundId: a.processorRefundId, amountCents: a.amountCents, state: a.state, tagged: a.refundId });
        if (match === 'none')
            return 'unchanged';
        if (match === 'new') {
            const done = a.state === 'done';
            const id = await ctx.db.insert('refunds', {
                checkoutId: c._id,
                amountCents: a.amountCents,
                reason: a.reason ?? 'Refunded at the processor',
                origin: 'external',
                status: done ? 'sent' : 'sending',
                processorRefundId: a.processorRefundId,
                createdAt: a.now,
                updatedAt: a.now,
                lastCheckedAt: a.now,
                sentAt: done ? a.now : undefined,
            });
            const row = await ctx.db.get(id);
            if (done && row)
                await counted(ctx, row, a.now);
            return 'recorded';
        }
        if (match.status === 'manual') {
            if (match.processorRefundId)
                return 'unchanged';
            await ctx.db.patch(match._id, { processorRefundId: a.processorRefundId });
            return 'updated';
        }
        if (match.status === 'sent' && a.state === 'failed') {
            // Stripe can fail a refund after reporting it succeeded (a closed card): undo the count and say so.
            await ctx.db.patch(match._id, { status: 'failed', error: 'The processor reports this refund failed after sending it.', updatedAt: a.now });
            const refundedCents = Math.max(0, c.refundedCents - match.amountCents);
            await ctx.db.patch(c._id, { refundedCents });
            // The host counted it when it was sent; `reversed` tells it to take it off again.
            await notifyHost(ctx, { ...c, refundedCents }, 'onRefunded', {
                refundId: match._id,
                amountCents: match.amountCents,
                ...refundState(c, refundedCents),
                origin: match.origin,
                reversed: true,
                ...(match.hostData ? { hostData: match.hostData } : {}),
            }, a.now);
            await openIssue(ctx, {
                kind: 'status_differs',
                key: a.processorRefundId,
                checkoutId: c._id,
                processor: c.processor,
                paymentRef: a.paymentRef,
                detail: `Refund ${a.processorRefundId} of ${dollars(match.amountCents)} failed after it was sent.`,
                now: a.now,
            });
            return 'updated';
        }
        if (match.status === 'sent' || match.status === 'dismissed')
            return 'unchanged';
        const former = match.processorRefundId === a.processorRefundId ? {} : retired(match);
        if (a.state === 'pending') {
            if (match.processorRefundId === a.processorRefundId && match.status === 'sending')
                return 'unchanged';
            // On its way after all: sending again, so sweep keeps asking until it is done or failed.
            await ctx.db.patch(match._id, { status: 'sending', ...former, processorRefundId: a.processorRefundId, error: undefined, updatedAt: a.now, lastCheckedAt: a.now });
            return 'updated';
        }
        if (a.state === 'failed') {
            if (idMayBeFormer(match)) {
                // It may be the attempt before the one being sent that failed: let go of its id, and the sweep looks for the current one.
                await ctx.db.patch(match._id, { ...retired(match), updatedAt: a.now });
                return 'updated';
            }
            await ctx.db.patch(match._id, { status: 'failed', processorRefundId: a.processorRefundId, error: 'The processor reports the refund failed.', updatedAt: a.now });
            return 'updated';
        }
        // Done: whatever state it was in (sending, requested, approved, failed), the money went back.
        await ctx.db.patch(match._id, { status: 'sent', ...former, processorRefundId: a.processorRefundId, sentAt: a.now, updatedAt: a.now, error: undefined });
        await counted(ctx, match, a.now);
        return 'updated';
    },
});
const OPEN = ['requested', 'approved', 'sending', 'failed'];
/** Refunds waiting on someone or something, oldest first. */
export const listOpen = query({
    args: { limit: v.optional(v.number()) },
    returns: v.array(refundView),
    handler: async (ctx, { limit = 200 }) => {
        const out = [];
        for (const status of OPEN) {
            out.push(...(await ctx.db
                .query('refunds')
                .withIndex('by_status', (q) => q.eq('status', status))
                .take(limit)));
        }
        return out.sort((a, b) => a.createdAt - b.createdAt).map(refundViewOf);
    },
});
/** Refunds left sending that the processor wasn't asked about since a time, longest first, for sweep to ask about. */
export const stuck = query({
    args: { before: v.number(), limit: v.number() },
    returns: v.array(refundView),
    handler: async (ctx, { before, limit }) => {
        const rows = await ctx.db
            .query('refunds')
            .withIndex('by_status_lastCheckedAt', (q) => q.eq('status', 'sending').lt('lastCheckedAt', before))
            .take(limit);
        return rows.map(refundViewOf);
    },
});
/** The sweep is about to ask about a refund: noted first, so one that can't be read leaves stuck's range too. */
export const noteChecked = mutation({
    args: { refundId: v.string(), now: v.number() },
    returns: v.null(),
    handler: async (ctx, { refundId, now }) => {
        const r = await loadRefund(ctx, refundId);
        if (r.status === 'sending')
            await ctx.db.patch(r._id, { lastCheckedAt: now });
        return null;
    },
});
export const forCheckout = query({
    args: { checkoutId: v.string() },
    returns: v.array(refundView),
    handler: async (ctx, { checkoutId }) => {
        const nid = ctx.db.normalizeId('checkouts', checkoutId);
        if (!nid)
            return [];
        const rows = await ctx.db
            .query('refunds')
            .withIndex('by_checkout', (q) => q.eq('checkoutId', nid))
            .collect();
        return rows.map(refundViewOf);
    },
});
export const get = query({
    args: { refundId: v.string() },
    returns: v.union(refundView, v.null()),
    handler: async (ctx, { refundId }) => {
        const nid = ctx.db.normalizeId('refunds', refundId);
        const r = nid ? await ctx.db.get(nid) : null;
        return r ? refundViewOf(r) : null;
    },
});
/** Refunds recorded since a time, for the nightly comparison. */
export const createdSince = query({
    args: { since: v.number(), limit: v.number() },
    returns: v.array(refundView),
    handler: async (ctx, { since, limit }) => {
        const rows = await ctx.db
            .query('refunds')
            .withIndex('by_creation_time', (q) => q.gte('_creationTime', since))
            .take(limit);
        return rows.map(refundViewOf);
    },
});
//# sourceMappingURL=refunds.js.map