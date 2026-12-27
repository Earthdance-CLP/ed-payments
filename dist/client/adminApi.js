// adminApi(): the public functions for an admin page, each behind the app's authorize.admin query (or authorize.request
// for seeing payments and asking for refunds), built by area and handed to the app as one object.
import { actionGeneric, mutationGeneric, paginationOptsValidator, queryGeneric } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import { stripe } from '../core/stripe.js';
import { giveUpPaypalCharge } from './paypalVault.js';
import { cancel } from './hosted.js';
import { findIntent, settleIntent } from './saved.js';
const ref = v.object({ type: v.string(), id: v.string() });
/** Passed to the app's authorize query as it came (ed-schedule: a session token). Apps on Convex auth leave it out. */
const auth = v.optional(v.any());
const listStatus = v.union(v.literal('created'), v.literal('pending'), v.literal('verifying'), v.literal('processing'), v.literal('paid'), v.literal('failed'), v.literal('abandoned'), v.literal('refund_needed'));
/** The admin as the app's authorize.admin query names them; throws when it says no. */
async function admin(p, ctx, a) {
    const who = await ctx.runQuery(p.wiring.authorize.admin, a === undefined ? {} : { auth: a });
    if (!who)
        throw new ConvexError('Only an admin may do this.');
    return who;
}
/** What the caller may do on the payments page: everything (admin), see and ask for refunds (request), or nothing (null). */
async function accessOf(p, ctx, a) {
    const args = a === undefined ? {} : { auth: a };
    const boss = await ctx.runQuery(p.wiring.authorize.admin, args);
    if (boss)
        return { level: 'admin', name: boss.name };
    const asker = p.wiring.authorize.request ? await ctx.runQuery(p.wiring.authorize.request, args) : null;
    return asker ? { level: 'request', name: asker.name } : null;
}
/** An admin, or someone the app's authorize.request lets see payments and ask for refunds; throws otherwise. */
async function requester(p, ctx, a) {
    const who = await accessOf(p, ctx, a);
    if (!who)
        throw new ConvexError('Only an admin may do this.');
    return { name: who.name };
}
/** The app's second step before money moves (authorize.stepUp): refuses with code 'step_up' and the app's sentence. */
async function stepUp(p, ctx, a, action, refundId) {
    const check = p.wiring.authorize.stepUp;
    if (!check)
        return;
    const refusal = await ctx.runQuery(check, { ...(a === undefined ? {} : { auth: a }), action, refundId });
    if (refusal !== null)
        throw new ConvexError({ code: 'step_up', message: refusal });
}
/** A checkout as the admin page shows it. */
const summary = (x) => ({
    id: x.id,
    ref: x.ref,
    purpose: x.purpose,
    kind: x.kind,
    description: x.description,
    processor: x.processor,
    method: x.method,
    payer: x.payer,
    status: x.status,
    paymentRef: x.paymentRef,
    amountCents: x.amountCents,
    paidCents: x.paidCents,
    refundedCents: x.refundedCents,
    /** failed: the processor's code for the refusal and why, in its words. */
    declineCode: x.declineCode,
    lastError: x.lastError,
    settledAt: x.settledAt,
    /** verifying: Stripe's page where the payer confirms the two small deposits, when they arrive and when Stripe gives up (ms). */
    verification: x.verification,
    /** What the app passed as context, for the page's refundQuestion (e.g. which item to put back on sale). */
    context: x.context,
    createdAt: x.createdAt,
});
export function adminApi(p, o) {
    return {
        /** What the caller may do: { level: 'admin' | 'request', name }, or null. For the page to show only what they may use. */
        access: queryGeneric({
            args: { auth },
            handler: async (ctx, a) => {
                const who = await accessOf(p, ctx, a.auth);
                return who && { ...who, skipApproval: o.skipApproval ?? false };
            },
        }),
        ...refundsAdmin(p, o),
        ...issuesAdmin(p),
        ...checkoutsAdmin(p),
        ...chargesAdmin(p),
    };
}
/** Refunds: the open ones, what is left to refund, and asking, approving, sending, recording and dismissing. */
function refundsAdmin(p, o) {
    const c = p.component;
    return {
        /** Refunds waiting on someone (requested, approved, sending, failed), oldest first, each with its payment. */
        openRefunds: queryGeneric({
            args: { auth },
            handler: async (ctx, a) => {
                await requester(p, ctx, a.auth);
                const refunds = await ctx.runQuery(c.refunds.listOpen, {});
                return await Promise.all(refunds.map(async (r) => {
                    const checkout = await ctx.runQuery(c.checkouts.get, { id: r.checkoutId });
                    return { ...r, checkout: checkout ? summary(checkout) : null };
                }));
            },
        }),
        /** Payments in one status (paid, failed, processing, abandoned...), newest first, a page at a time: the admin page's tabs. */
        byStatus: queryGeneric({
            args: { auth, status: listStatus, paginationOpts: paginationOptsValidator },
            handler: async (ctx, a) => {
                await requester(p, ctx, a.auth);
                const page = await ctx.runQuery(c.checkouts.byStatus, { status: a.status, paginationOpts: a.paginationOpts });
                return { ...page, page: page.page.map(summary) };
            },
        }),
        /** Paid checkouts with something left to refund, newest first, a page at a time; with `ref`, one thing's. */
        refundable: queryGeneric({
            args: { auth, ref: v.optional(ref), paginationOpts: paginationOptsValidator },
            handler: async (ctx, a) => {
                await requester(p, ctx, a.auth);
                const page = await ctx.runQuery(c.checkouts.refundable, { ref: a.ref, paginationOpts: a.paginationOpts });
                return { ...page, page: page.page.map(summary) };
            },
        }),
        /** Asks for a refund, the whole remaining amount unless given; `hostData` goes to on.refunded. Returns the refund's id. */
        requestRefund: mutationGeneric({
            args: { auth, checkoutId: v.string(), amountCents: v.optional(v.number()), reason: v.string(), hostData: v.optional(v.record(v.string(), v.string())) },
            handler: async (ctx, { auth: token, ...a }) => {
                const who = await requester(p, ctx, token);
                return await p.requestRefund(ctx, { ...a, by: who.name });
            },
        }),
        approveRefund: mutationGeneric({
            args: { auth, refundId: v.string() },
            handler: async (ctx, a) => {
                const who = await admin(p, ctx, a.auth);
                await stepUp(p, ctx, a.auth, 'approve', a.refundId);
                await p.approveRefund(ctx, { refundId: a.refundId, by: who.name });
                return null;
            },
        }),
        /**
         * Sends a refund through the processor that took the money, once however often it is pressed (Payments.sendRefund).
         * Needs approval first unless adminApi({ skipApproval }), and the app's authorize.stepUp when it has one.
         */
        sendRefund: actionGeneric({
            args: { auth, refundId: v.string() },
            handler: async (ctx, a) => {
                const who = await admin(p, ctx, a.auth);
                await stepUp(p, ctx, a.auth, 'send', a.refundId);
                const r = await p.sendRefund(ctx, a.refundId, { skipApproval: o.skipApproval ?? false, by: who.name });
                return r && { status: r.status, error: r.error };
            },
        }),
        /** For a refund made outside the app, e.g. in the processor's own dashboard. */
        markRefundedManually: mutationGeneric({
            args: { auth, refundId: v.string(), note: v.optional(v.string()) },
            handler: async (ctx, a) => {
                const who = await admin(p, ctx, a.auth);
                await p.markRefundedManually(ctx, { refundId: a.refundId, note: a.note, by: who.name });
                return null;
            },
        }),
        /** Decided not to refund. */
        dismissRefund: mutationGeneric({
            args: { auth, refundId: v.string(), note: v.optional(v.string()) },
            handler: async (ctx, a) => {
                const who = await admin(p, ctx, a.auth);
                await p.dismissRefund(ctx, { refundId: a.refundId, note: a.note, by: who.name });
                return null;
            },
        }),
    };
}
/** Issues and the badge count. */
function issuesAdmin(p) {
    const c = p.component;
    return {
        /** Issues (differences from the processors, disputes, failed callbacks, charges with an unknown outcome), open ones by default. */
        issues: queryGeneric({
            args: { auth, open: v.optional(v.boolean()), paginationOpts: paginationOptsValidator },
            handler: async (ctx, a) => {
                await requester(p, ctx, a.auth);
                return await ctx.runQuery(c.issues.list, { open: a.open ?? true, paginationOpts: a.paginationOpts });
            },
        }),
        /** Open refunds plus open issues, for a badge. */
        openCount: queryGeneric({
            args: { auth },
            handler: async (ctx, a) => {
                await requester(p, ctx, a.auth);
                return (await ctx.runQuery(c.refunds.listOpen, {})).length + (await ctx.runQuery(c.issues.openCount, {}));
            },
        }),
        resolveIssue: mutationGeneric({
            args: { auth, issueId: v.string() },
            handler: async (ctx, a) => {
                await admin(p, ctx, a.auth);
                await p.resolveIssue(ctx, a.issueId);
                return null;
            },
        }),
    };
}
/** One checkout, giving up one that waits on micro-deposits, and the PayPal account's history for an email. */
function checkoutsAdmin(p) {
    const c = p.component;
    return {
        /** One checkout with its refunds. */
        checkout: queryGeneric({
            args: { auth, checkoutId: v.string() },
            handler: async (ctx, a) => {
                await requester(p, ctx, a.auth);
                const x = await ctx.runQuery(c.checkouts.get, { id: a.checkoutId });
                return x && x.app === p.app ? { checkout: summary(x), lastError: x.lastError, refunds: await ctx.runQuery(c.refunds.forCheckout, { checkoutId: x.id }) } : null;
            },
        }),
        /**
         * Gives up a payment waiting on micro-deposits (verifying), so its thing can be paid another way: canceled at Stripe,
         * then closed (abandoned, on.abandoned told `cancelled`, lastError naming the admin). See Payments.cancel's `verifying`:
         * one whose money has started to move is settled as that instead, and a Stripe that can't be reached refuses. Only one paid
         * on the app's own page can be: Stripe won't cancel a Checkout Session's (refused, code 'not_cancelable'). Returns how it stands.
         */
        cancelVerifying: actionGeneric({
            args: { auth, checkoutId: v.string() },
            handler: async (ctx, a) => {
                const who = await admin(p, ctx, a.auth);
                const x = await ctx.runQuery(c.checkouts.get, { id: a.checkoutId });
                if (!x || x.app !== p.app)
                    throw new ConvexError('There is no such payment.');
                if (x.status !== 'verifying')
                    throw new ConvexError(`This payment isn’t waiting on small deposits (it is ${x.status}).`);
                return (await cancel(p, ctx, x.id, { verifying: true, by: who.name })) ?? { status: x.status };
            },
        }),
        /**
         * The PayPal account's history for one email between `start` and `end` (ms): see
         * Payments.paypalHistory. Slow for long ranges (one PayPal call per 31 days).
         */
        paypalHistory: actionGeneric({
            args: { auth, email: v.string(), start: v.number(), end: v.number() },
            handler: async (ctx, { auth: token, ...a }) => {
                await admin(p, ctx, token);
                return await p.paypalHistory(ctx, a);
            },
        }),
    };
}
/** Off-session charges with an unknown outcome: tried again or given up. */
function chargesAdmin(p) {
    const c = p.component;
    return {
        /**
         * Tries an off-session charge with an unknown outcome once more. Safe if the first try went
         * through: the library looks for its PaymentIntent before charging again.
         */
        retryCharge: mutationGeneric({
            args: { auth, checkoutId: v.string() },
            handler: async (ctx, a) => {
                await admin(p, ctx, a.auth);
                await ctx.runMutation(c.checkouts.reopenCharge, { id: a.checkoutId, now: Date.now() });
                await ctx.scheduler.runAfter(0, p.wiring.worker.charge, { checkoutId: a.checkoutId, manual: true });
                return null;
            },
        }),
        /**
         * Gives up on an off-session charge with an unknown outcome: it fails, and the app's on.failed
         * decides what next (e.g. ask the buyer to pay). Stripe is asked first: a charge it shows paid or
         * on its way is settled instead, and one still open there is canceled, so giving up can never
         * leave a charge behind that pays later. PayPal's Transaction Search is asked for a charge whose order id never came
         * back; when it can't be complete the call refuses with code 'search_incomplete', and `force` (the admin looked in
         * PayPal) gives up anyway, the reason naming them.
         */
        giveUpCharge: actionGeneric({
            args: { auth, checkoutId: v.string(), force: v.optional(v.boolean()) },
            handler: async (ctx, a) => {
                const who = await admin(p, ctx, a.auth);
                const x = await ctx.runQuery(c.checkouts.get, { id: a.checkoutId });
                if (!x || x.app !== p.app || x.kind !== 'offSession')
                    throw new ConvexError('There is no such charge.');
                if (x.status !== 'created' && x.status !== 'pending')
                    throw new ConvexError(x.status === 'processing' ? 'A bank payment for this is on its way; wait for it.' : `This charge is already ${x.status}.`);
                if (x.processor === 'paypal')
                    return await giveUpPaypalCharge(p, ctx, x, who.name, { force: a.force });
                const pi = await findIntent(p, x);
                if (pi && (await settleIntent(p, ctx, x, pi)))
                    return { status: (await ctx.runQuery(c.checkouts.get, { id: x.id }))?.status ?? x.status };
                if (pi && pi.status !== 'canceled')
                    await stripe.cancelPaymentIntent(p.stripeKeys(), pi.id, { fetch: p.fetch });
                const r = await ctx.runMutation(c.checkouts.settleFailed, {
                    id: x.id,
                    reason: `Given up by ${who.name}: ${x.lastError ?? 'the charge didn’t complete'}`,
                    processorCheckoutId: pi?.id,
                    now: Date.now(),
                });
                // Its webhook may have settled it while Stripe was being asked.
                return { status: r.outcome === 'already_handled' ? r.status : 'failed' };
            },
        }),
    };
}
//# sourceMappingURL=adminApi.js.map