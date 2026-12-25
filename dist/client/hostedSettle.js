// Settling a hosted checkout from what the processor says (webhook, return page, sweep): a Stripe session, a PayPal order,
// the schedule's saved method, capturing an approved order. Split from hosted.ts, which starts checkouts.
import { RECURRING_USAGE_PATTERN, orderMethod, captureFee, getOrderOrNull, moneyCents, orderCapture, orderVault, orderVaultWaiting, paypal } from '../core/paypal.js';
import { intentState, microdepositsOf, paymentIntentId, savedMethodKind, savedMethodLabel, sessionState, stripe, stripeFee } from '../core/stripe.js';
import { stripeDecline } from '../core/declines.js';
import { ProcessorError } from '../core/types.js';
import { closeAtProcessor } from './saved.js';
import { reorder } from './hostedReuse.js';
import { PAYPAL_DECLINED, serverErrorText } from './util.js';
const PAID_OR_PENDING = new Set(['COMPLETED', 'PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED']);
/** Whether an order's capture took money (or is taking it); a declined or failed capture, or none, did not. */
export const orderPaid = (order) => PAID_OR_PENDING.has(orderCapture(order)?.status ?? '');
/** Paid with PayPal's buttons or fields on the app's page, whose every press asks the server for the order: it can go on under a new one. An embedded checkout's page keeps the order it was given. */
const onAppPage = (c) => c.kind === 'onPage' || c.kind === 'onSession';
/** PayPal's issues when an order can't be paid again (too many tries on it, or it ran out); a new order can be. */
const ORDER_SPENT = new Set(['MAX_NUMBER_OF_PAYMENT_ATTEMPTS_EXCEEDED', 'ORDER_EXPIRED']);
/** A settlement passed on after what it closed in its chain is closed at the processor too. */
async function closedAtProcessor(p, ctx, res) {
    await closeAtProcessor(p, ctx, res);
    return res;
}
/** @internal Records a paid Stripe session, then (best effort) the fee Stripe kept. */
export async function settleStripeSession(p, ctx, checkoutId, s) {
    const state = sessionState(s);
    const pi = paymentIntentId(s);
    if (pi && (state === 'paid' || state === 'processing'))
        await saveForSchedule(p, ctx, checkoutId, { stripePaymentIntent: pi });
    if (state === 'processing' && pi) {
        // A session says complete and unpaid both while a bank payment is on its way and after it failed, and a webhook can
        // arrive late: the PaymentIntent, read now, tells them apart.
        const fresh = await stripe.retrievePaymentIntent(p.stripeKeys(), pi, { fetch: p.fetch });
        const now = intentState(fresh);
        // Complete and unpaid also while a bank account typed in at Checkout waits for its payer to confirm two small deposits.
        const deposits = microdepositsOf(fresh);
        if (deposits)
            return await ctx.runMutation(p.component.checkouts.markVerifying, { id: checkoutId, paymentRef: pi, url: deposits.url, arrivesAt: deposits.arrivesAt, now: Date.now() });
        if (now === 'paid') {
            const settled = await stripe.retrieveSession(p.stripeKeys(), s.id, { fetch: p.fetch });
            if (sessionState(settled) === 'paid')
                return await settleStripeSession(p, ctx, checkoutId, settled);
        }
        if (now === 'open' || now === 'canceled') {
            const reason = fresh.last_payment_error?.message ?? 'The bank payment failed.';
            // Back to needing a method, or canceled, after its payer was asked to confirm deposits: Stripe gave up on them (a
            // checkout the library closed was abandoned first, so it isn't failed here).
            const verificationExpired = (await ctx.runQuery(p.component.checkouts.get, { id: checkoutId }))?.status === 'verifying';
            return await ctx.runMutation(p.component.checkouts.settleFailed, {
                id: checkoutId,
                reason,
                processorCheckoutId: s.id,
                ...stripeDecline(fresh.last_payment_error),
                verificationExpired,
                now: Date.now(),
            });
        }
    }
    if (state === 'processing')
        return await closedAtProcessor(p, ctx, await ctx.runMutation(p.component.checkouts.markProcessing, { id: checkoutId, paymentRef: pi ?? undefined, now: Date.now() }));
    if (state !== 'paid')
        return null;
    // Without an amount there is nothing safe to record; throwing makes the webhook answer 500 and Stripe retry.
    if (s.amount_total === null)
        throw new Error(`Stripe session ${s.id} is paid but has no amount.`);
    const fee = stripeFee(s);
    const res = await ctx.runMutation(p.component.checkouts.settlePaid, {
        id: checkoutId,
        paymentRef: pi ?? s.id,
        paidCents: s.amount_total,
        processorFeeCents: fee ?? undefined,
        processorCheckoutId: s.id,
        now: Date.now(),
    });
    await closeAtProcessor(p, ctx, res);
    if (fee === null && pi && res.outcome !== 'already_handled') {
        try {
            const full = await stripe.retrievePaymentIntent(p.stripeKeys(), pi, { fetch: p.fetch });
            const kept = stripeFee(full);
            if (kept !== null)
                await ctx.runMutation(p.component.checkouts.recordFee, { id: checkoutId, processorFeeCents: kept });
        }
        catch (err) {
            console.warn(`payments: couldn’t read Stripe’s fee for ${pi}: ${serverErrorText(err)}`);
        }
    }
    return res;
}
/**
 * How a PayPal order was paid, so the checkout records and reports the button the buyer pressed (PayPal's own, or a
 * card) rather than the method it was started for (a saved method's charge keeps its method). A webhook's capture carries no payment_source: the order is read
 * again then, unless the checkout is already settled. Unknown (undefined) keeps the checkout's method.
 */
async function paidWith(p, ctx, checkoutId, order) {
    const c = await ctx.runQuery(p.component.checkouts.get, { id: checkoutId });
    // A saved method's charge is paid by that method, whatever the order shows.
    if (!c || c.kind === 'offSession')
        return undefined;
    const said = orderMethod(order);
    if (said)
        return said;
    const orderId = order.id || c.processorCheckoutId;
    if (!orderId || (c.status !== 'created' && c.status !== 'pending' && c.status !== 'abandoned' && c.status !== 'failed'))
        return undefined;
    const read = await p
        .withPaypal(ctx, (call) => getOrderOrNull(call, orderId))
        .catch((err) => {
        console.warn(`payments: couldn’t read PayPal order ${orderId} for how it was paid: ${serverErrorText(err)}`);
        return null;
    });
    return (read && orderMethod(read)) ?? undefined;
}
/** @internal Settles from a PayPal order that has a capture (COMPLETED, PENDING or DECLINED). */
export async function settlePaypalOrder(p, ctx, checkoutId, order) {
    const capture = orderCapture(order);
    if (!capture)
        return null;
    if (capture.status !== 'DECLINED' && capture.status !== 'FAILED')
        await saveForSchedule(p, ctx, checkoutId, { paypalOrder: order });
    if (capture.status === 'COMPLETED' || capture.status === 'PARTIALLY_REFUNDED' || capture.status === 'REFUNDED') {
        const method = await paidWith(p, ctx, checkoutId, order);
        const paidCents = moneyCents(capture.amount);
        if (paidCents === null)
            throw new Error(`PayPal capture ${capture.id} has no USD amount.`);
        return await closedAtProcessor(p, ctx, await ctx.runMutation(p.component.checkouts.settlePaid, {
            id: checkoutId,
            paymentRef: capture.id,
            paidCents,
            processorFeeCents: captureFee(capture) ?? undefined,
            processorCheckoutId: order.id || undefined,
            method,
            now: Date.now(),
        }));
    }
    if (capture.status === 'PENDING') {
        const method = await paidWith(p, ctx, checkoutId, order);
        return await closedAtProcessor(p, ctx, await ctx.runMutation(p.component.checkouts.markProcessing, { id: checkoutId, paymentRef: capture.id, method, now: Date.now() }));
    }
    // A saved method's charge declined later (a pending capture, then PAYMENT.CAPTURE.DECLINED) marks the method too.
    const c = await ctx.runQuery(p.component.checkouts.get, { id: checkoutId });
    // Word of a declined capture can come late. One of an order the checkout has moved on from, or of an earlier capture than
    // the one on its way, changes nothing.
    if (c && order.id && c.processorCheckoutId && order.id !== c.processorCheckoutId)
        return null;
    if (c?.status === 'processing' && c.paymentRef && capture.id !== c.paymentRef)
        return null;
    // On the app's page, in time, a declined capture goes on under a new order (a webhook after a capture that never answered).
    if (c && onAppPage(c) && (c.status === 'pending' || c.status === 'created') && c.expiresAt > Date.now()) {
        await orderSpent(p, ctx, c);
        return null;
    }
    return await ctx.runMutation(p.component.checkouts.settleFailed, {
        id: checkoutId,
        reason: `PayPal ${capture.status.toLowerCase()} the payment.`,
        declined: c?.kind === 'offSession' || undefined,
        now: Date.now(),
    });
}
/** How soon after a first payment whose PayPal save isn't finished its order is read again. */
const FIRST_VAULT_CHECK_MS = 5 * 60_000;
/** @internal A method an order saved (orderVault), as the component's schedule mutations take it. */
export function paypalSavedArgs(saved) {
    return {
        paypalCustomerId: saved.customerId,
        paymentTokenId: saved.paymentTokenId,
        kind: saved.kind,
        label: saved.label,
        usagePattern: saved.kind === 'paypal' ? RECURRING_USAGE_PATTERN : undefined,
        networkRef: saved.networkRef,
    };
}
/**
 * @internal Before a schedule's first payment is settled: the method it saved (Stripe's
 * setup_future_usage, PayPal's vault with purchase) becomes the schedule's, so settling starts it
 * with something to charge. A webhook's PayPal capture carries no payment_source, so the order is
 * read again. When PayPal says the save isn't finished (vault APPROVED, no token), the schedule is
 * marked as waiting for the token: VAULT.PAYMENT-TOKEN.CREATED, or the order read again by the
 * schedules worker (checkPaypalVault). Best effort: a schedule left without a method
 * fails its next charge, and the app's scheduleFailed asks the payer for another.
 */
export async function saveForSchedule(p, ctx, checkoutId, from) {
    const c = await ctx.runQuery(p.component.checkouts.get, { id: checkoutId });
    if (!c?.scheduleId || (c.kind !== 'hosted' && c.kind !== 'onPage'))
        return;
    const s = await ctx.runQuery(p.component.schedules.get, { id: c.scheduleId });
    // A cancelled one may be a schedule that never started, which this payment starts after all (the component decides).
    if (!s || (s.status !== 'starting' && s.status !== 'cancelled') || s.paymentMethodId)
        return;
    try {
        if (c.processor === 'stripe' && from.stripePaymentIntent) {
            const pi = await stripe.paymentIntentWithMethod(p.stripeKeys(), from.stripePaymentIntent, { fetch: p.fetch });
            const pm = typeof pi.payment_method === 'object' ? pi.payment_method : null;
            const kind = pm ? savedMethodKind(pm.type) : null;
            const label = pm ? savedMethodLabel(pm) : null;
            if (!pm || !kind || !label || !c.stripeCustomerId)
                throw new Error(`Stripe's PaymentIntent ${pi.id} has no saved card or bank account.`);
            await ctx.runMutation(p.component.schedules.attachMethod, {
                id: s.id,
                stripe: { stripeCustomerId: c.stripeCustomerId, stripePaymentMethodId: pm.id, kind, label },
                now: Date.now(),
            });
        }
        else if (c.processor === 'paypal' && from.paypalOrder) {
            const orderId = from.paypalOrder.id || c.processorCheckoutId;
            const order = from.paypalOrder.payment_source || !orderId ? from.paypalOrder : await p.withPaypal(ctx, (call) => paypal.getOrder(call, orderId));
            const saved = orderVault(order);
            if (!saved) {
                const waiting = orderVaultWaiting(order);
                await ctx.runMutation(p.component.schedules.awaitPaypalVault, {
                    id: s.id,
                    orderId: order.id || orderId || '',
                    paypalCustomerId: waiting.customerId,
                    networkRef: waiting.networkRef,
                    now: Date.now(),
                });
                // PayPal usually finishes saving within minutes: the order is read again then, rather than
                // at the next hourly run (claim's check_vault; the hourly run keeps checking after that).
                if (ctx.scheduler && p.wiring.worker.schedules)
                    await ctx.scheduler.runAfter(FIRST_VAULT_CHECK_MS, p.wiring.worker.schedules, { scheduleId: s.id });
                return;
            }
            await ctx.runMutation(p.component.schedules.attachMethod, { id: s.id, paypal: paypalSavedArgs(saved), now: Date.now() });
        }
    }
    catch (err) {
        console.warn(`payments: schedule ${s.id} starts without a saved method: ${serverErrorText(err)}`);
    }
}
/**
 * @internal Captures an approved PayPal order and settles it. A second capture (a reloaded
 * return page, the webhook and the sweep racing) gets ORDER_ALREADY_CAPTURED from PayPal: the
 * order is then fetched and settled from what it says, instead of failing (fix b). A checkout
 * that is no longer waiting (abandoned, failed, settled) is never captured: with PayPal no money
 * moves until the capture, so taking it now would only mean refunding it.
 *
 * 'declined': PayPal refused the card or account the buyer chose (INSTRUMENT_DECLINED). The order
 * stays open, so on the app's page PayPal's buttons let the buyer choose another way to pay and
 * approve again; the decline is noted on the checkout. From then on only the buyer captures it
 * (`by: 'buyer'`: completeReturn, which the buttons and the return page call): the webhook and the
 * sweep leave it alone, and the sweep abandons it when it expires. Otherwise a card that went
 * through later (funds arrived, a fraud check cleared) would be charged after the buyer gave up or
 * paid another way. The buyer's captures each have their own request id (PayPal answers a repeated
 * id with its first answer, which would repeat the decline); the background's keep one per
 * checkout. An order can't be captured twice whatever the id.
 */
export async function capturePaypal(p, ctx, checkoutId, orderId, by) {
    const c = await ctx.runQuery(p.component.checkouts.get, { id: checkoutId });
    if (c?.status !== 'pending' && c?.status !== 'created')
        return undefined;
    // An order a checkout replaced (reorder) is never captured: only the checkout's own order pays it.
    if (c.processorCheckoutId && c.processorCheckoutId !== orderId)
        return undefined;
    if (by === 'background' && c.paypalDeclinedAt !== null)
        return 'declined';
    // Taken before PayPal is asked, so the buyer's cancel can't close it while the money is being
    // taken; another capture under way (or a closed checkout) means there is nothing to do here.
    // The claim also checks the order is still the checkout's, as a re-order may have replaced it since the read above.
    if (!(await ctx.runMutation(p.component.checkouts.claimCapture, { id: checkoutId, orderId, now: Date.now() })).claimed)
        return undefined;
    // Per order, as a re-ordered checkout's new order must not get the old one's answer replayed.
    const requestId = by === 'buyer' ? `capture-${orderId}-${Date.now().toString(36)}` : `capture-${orderId}`;
    // A new order only for a checkout on the app's page still in time; an expired one is left for the sweep to close.
    const spent = onAppPage(c) && c.expiresAt > Date.now() ? 'spent' : 'declined';
    const captured = await p.withPaypal(ctx, async (call) => {
        try {
            return await paypal.captureOrder(call, orderId, requestId);
        }
        catch (err) {
            if (err instanceof ProcessorError && err.code === 'ORDER_ALREADY_CAPTURED')
                return await paypal.getOrder(call, orderId);
            if (err instanceof ProcessorError && err.code === 'ORDER_NOT_APPROVED')
                return null;
            if (err instanceof ProcessorError && err.code === 'INSTRUMENT_DECLINED')
                return 'declined';
            // Completed or voided: completed means paid after all; voided can't be paid again.
            if (err instanceof ProcessorError && err.code === 'ORDER_COMPLETED_OR_VOIDED') {
                const now = await paypal.getOrder(call, orderId);
                if (now.status === 'COMPLETED')
                    return now;
            }
            else if (!(err instanceof ProcessorError && err.code && ORDER_SPENT.has(err.code)))
                throw err;
            return spent;
        }
    });
    // A card declined by Card Fields' capture comes back 201 with the order COMPLETED and its capture
    // DECLINED, and PayPal then takes no other card on that order (order-card-capture-declined.json); a
    // capture refused as already made, with nothing paid, is the same order. On the app's page the
    // payment goes on under a new order, as for a spent one.
    const order = onAppPage(c) && captured && typeof captured === 'object' && !orderPaid(captured) ? spent : captured;
    if (order === 'spent')
        return await orderSpent(p, ctx, c);
    // No money moved: the claim goes. A capture that threw keeps it, as its outcome is unknown; once
    // stale, cancel asks PayPal before closing the checkout.
    if (order === 'declined' || !order)
        await ctx.runMutation(p.component.checkouts.releaseCapture, { id: checkoutId });
    if (order === 'declined') {
        await ctx.runMutation(p.component.checkouts.noteError, { id: checkoutId, error: PAYPAL_DECLINED, paypalDeclinedAt: Date.now() });
        return order;
    }
    if (order)
        await settlePaypalOrder(p, ctx, checkoutId, order);
    return undefined;
}
/**
 * A PayPal order paid on the app's page took no money and won't take another card (spent, or a declined
 * capture): no money moved, so the claim goes, and the payer's next press pays a new order under the
 * same checkout (no start counted).
 */
async function orderSpent(p, ctx, c) {
    await ctx.runMutation(p.component.checkouts.releaseCapture, { id: c.id });
    const fresh = await reorder(p, ctx, c).catch((err) => {
        console.error(`payments: a new PayPal order for checkout ${c.id} failed: ${serverErrorText(err)}`);
        return null;
    });
    await ctx.runMutation(p.component.checkouts.noteError, { id: c.id, error: PAYPAL_DECLINED });
    return fresh ? 'reordered' : 'declined';
}
//# sourceMappingURL=hostedSettle.js.map