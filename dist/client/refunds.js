// The refund engine's network half: sending a refund the ledger claimed (component refunds.begin) to
// the processor that took the money, and asking about one left sending. The ledger itself is the
// component's refunds.ts.
import { ConvexError } from 'convex/values';
import { getOrderOrNull, paypal } from '../core/paypal.js';
import { stripe } from '../core/stripe.js';
import { ProcessorError, tagFor } from '../core/types.js';
import { serverErrorText, paypalRefundState, stripeRefundState } from './util.js';
import { refundKey } from '../core/keys.js';
/** See Payments.sendRefund; pushRefund is the processor call. */
export async function sendRefund(p, ctx, refundId, o = {}) {
    const go = await ctx.runMutation(p.component.refunds.begin, { refundId, skipApproval: o.skipApproval ?? false, by: o.by, now: Date.now() });
    if (go.state === 'send')
        await pushRefund(p, ctx, { ...go, first: go.key === refundKey(refundId, 0) });
    return await ctx.runQuery(p.component.refunds.get, { refundId });
}
/**
 * The processor call for a refund already marked sending, and its outcome recorded.
 * The key is the refund's (a new one per attempt the processor refused), so sending again after a
 * timeout or crash returns the same refund instead of making a second. When the outcome is unknown
 * (no answer, a 5xx) the refund stays sending and sweep sends it again under the same key.
 * Processors forget keys (Stripe may after a day), so unless this is the refund's `first` send, one already made
 * for it is looked for at the processor before another is asked for. And a key they remember may bring back the answer
 * as it was then (Stripe saves it), though the refund has failed since: what a later send returns is read again.
 */
async function pushRefund(p, ctx, r) {
    const finish = (x) => ctx.runMutation(p.component.refunds.finish, { refundId: r.refundId, key: r.key, ...x, now: Date.now() });
    if (r.processor === 'stripe' && !r.paymentRef.startsWith('pi_')) {
        await finish({ ok: false, done: false, error: 'This Stripe payment has no PaymentIntent to refund; refund it in the Stripe dashboard.' });
        return;
    }
    // Only the processor calls are guarded: a failure recording their answer must not be taken for a refusal
    // (which would send it again under a new key); it throws, and the refund stays sending for the sweep.
    let made;
    // Only the refund call's own refusal says the refund wasn't made; a refused look before or after it says nothing.
    let asking = false;
    try {
        const at = r.processor === 'stripe' ? atStripe(p, r) : atPaypal(p, ctx, r);
        if (!r.first)
            made = await at.find();
        if (!made) {
            asking = true;
            made = await at.send();
            asking = false;
            if (!r.first)
                made = await at.read(made.id);
        }
    }
    catch (err) {
        const refused = asking && (err instanceof ConvexError || (err instanceof ProcessorError && !err.retryable));
        await finish({ ok: false, done: false, unknown: !refused, error: serverErrorText(err) });
        return;
    }
    if (made.state === 'failed')
        await finish({ ok: false, done: false, processorRefundId: made.id, error: made.error });
    else
        await finish({ ok: true, done: made.state === 'done', processorRefundId: made.id });
}
/** A refund at Stripe: `find` the one already made for this row and not failed (by its tag), `send` it, `read` it. */
function atStripe(p, r) {
    const keys = p.stripeKeys();
    const o = { fetch: p.fetch };
    const made = (s) => ({ id: s.id, state: stripeRefundState(s.status), error: `Stripe: the refund ${s.status}${s.failure_reason ? ` (${s.failure_reason})` : ''}.` });
    return {
        find: async () => {
            const { data } = await stripe.refundsOf(keys, r.paymentRef, o);
            const hit = data.find((x) => x.metadata?.app === p.app && x.metadata.refundId === r.refundId && stripeRefundState(x.status) !== 'failed');
            return hit && made(hit);
        },
        send: async () => made(await stripe.createRefund(keys, { paymentIntent: r.paymentRef, amountCents: r.amountCents, app: p.app, refundId: r.refundId }, { ...o, idempotencyKey: r.key })),
        read: async (id) => made(await stripe.retrieveRefund(keys, id, o)),
    };
}
/** The same at PayPal, which lists a capture's refunds on its order. */
function atPaypal(p, ctx, r) {
    const made = (x) => ({ id: x.id, state: paypalRefundState(x.status), error: `PayPal: the refund ${x.status.toLowerCase()}.` });
    const customId = tagFor(p.app, r.refundId);
    return {
        find: async () => {
            const orderId = (await ctx.runQuery(p.component.checkouts.get, { id: r.checkoutId }))?.processorCheckoutId;
            const order = orderId ? await p.withPaypal(ctx, (call) => getOrderOrNull(call, orderId)) : null;
            const hit = order?.purchase_units?.[0]?.payments?.refunds?.find((x) => x.custom_id === customId && paypalRefundState(x.status) !== 'failed');
            return hit && made(hit);
        },
        send: async () => made(await p.withPaypal(ctx, (call) => paypal.refundCapture(call, r.paymentRef, { amountCents: r.amountCents, customId }, r.key))),
        read: async (id) => made(await p.withPaypal(ctx, (call) => paypal.getRefund(call, id))),
    };
}
export async function recheckRefund(p, ctx, r) {
    const c = await ctx.runQuery(p.component.checkouts.get, { id: r.checkoutId });
    if (!c?.paymentRef)
        return;
    if (!r.processorRefundId) {
        // No answer, or a crash, between claiming and recording: send again under the same key.
        return await pushRefund(p, ctx, { refundId: r.id, checkoutId: c.id, first: false, key: refundKey(r.id, r.attempts), processor: c.processor, paymentRef: c.paymentRef, amountCents: r.amountCents });
    }
    const refundId = r.processorRefundId;
    const state = c.processor === 'stripe'
        ? stripeRefundState((await stripe.retrieveRefund(p.stripeKeys(), refundId, { fetch: p.fetch })).status)
        : paypalRefundState((await p.withPaypal(ctx, (call) => paypal.getRefund(call, refundId))).status);
    await ctx.runMutation(p.component.refunds.recordExternal, {
        processor: c.processor,
        paymentRef: c.paymentRef,
        processorRefundId: r.processorRefundId,
        amountCents: r.amountCents,
        state,
        refundId: r.id,
        now: Date.now(),
    });
}
//# sourceMappingURL=refunds.js.map