// Off-session charges (chargeSaved and a schedule's charge): the checkout recorded and the charge queued for the worker,
// and which processor charges a saved method. The charge itself is saved.ts's chargeNow.
import { ConvexError } from 'convex/values';
import { METHOD_NOT_SAVED, METHOD_REMOVED } from '../core/declines.js';
import { paypalTokenOf } from '../core/paypal.js';
import { cleanPayer } from './util.js';
/** chargeSaved, and a schedule's charge (tagged with the schedule and the period it pays). */
export async function chargeOffSession(p, ctx, a, schedule) {
    if (!Number.isInteger(a.amountCents) || a.amountCents < 1)
        throw new ConvexError('A charge needs an amount of at least one cent.');
    if (!a.idempotencyKey || a.idempotencyKey.length > 200)
        throw new ConvexError('A charge needs an idempotency key of at most 200 characters.');
    p.checkContext(a.context);
    const existing = await ctx.runQuery(p.component.checkouts.byChargeKey, { chargeKey: `${p.app}:${a.idempotencyKey}` });
    if (existing) {
        if (existing.amountCents !== a.amountCents || existing.paymentMethodId !== a.paymentMethodId || existing.ref.type !== a.ref.type || existing.ref.id !== a.ref.id)
            throw new ConvexError('That idempotency key was already used for a different charge (another amount, payment method or thing paid for).');
        return existing.id;
    }
    const target = await savedTarget(p, ctx, a);
    // A schedule checks its method when it starts or changes; there a method not saved stays a refusal.
    if ('notSaved' in target && schedule)
        throw new ConvexError(target.notSaved);
    // Recorded as a failed charge rather than thrown, so the app's failed path runs and the payer can pay on its page (retryOnSession / retryWithPaypal).
    const failed = 'notSaved' in target ? { reason: target.notSaved, declineCode: target.code } : undefined;
    const now = Date.now();
    const site = p.url('/');
    const made = await ctx.runMutation(p.component.checkouts.createCharge, {
        app: p.app,
        ref: a.ref,
        purpose: a.purpose,
        description: a.description,
        amountCents: a.amountCents,
        processor: target.processor,
        method: target.method,
        kind: 'offSession',
        payer: cleanPayer(a.payer),
        returnUrl: site,
        cancelUrl: site,
        // Never given up by time: an off-session charge ends paid, failed or by a person's decision.
        expiresAt: now + 3650 * 24 * 60 * 60_000,
        context: a.context,
        callbacks: await p.handles(),
        stripeCustomerId: target.stripeCustomerId,
        paymentMethodId: a.paymentMethodId,
        chargeKey: `${p.app}:${a.idempotencyKey}`,
        ...(schedule ?? {}),
        failed,
        now,
    });
    // Made by a call racing this one: that call queued the charge.
    if (made.created && !failed)
        await ctx.scheduler.runAfter(0, p.wiring.worker.charge, { checkoutId: made.id });
    return made.id;
}
/** Which processor charges a saved method: PayPal's must be the owner's, recorded here; Stripe's need the owner's Customer. */
export async function chargeTarget(p, ctx, a) {
    const target = await savedTarget(p, ctx, a);
    if ('notSaved' in target)
        throw new ConvexError(target.notSaved);
    return target;
}
/** chargeTarget, saying why when the method isn't saved for the owner (with the processor it would have been). */
async function savedTarget(p, ctx, a) {
    const notTheirs = 'That payment method isn’t saved for this payer.';
    const removed = 'The payer removed this payment method.';
    const tokenId = paypalTokenOf(a.paymentMethodId);
    if (tokenId) {
        const found = await ctx.runQuery(p.component.customers.paypalMethod, { paymentTokenId: tokenId });
        if (!found || found.app !== p.app || found.owner.type !== a.owner.type || found.owner.id !== a.owner.id)
            return { processor: 'paypal', method: 'card', notSaved: notTheirs, code: METHOD_NOT_SAVED };
        if (found.method.removed)
            return { processor: 'paypal', method: found.method.kind, notSaved: removed, code: METHOD_REMOVED };
        return { processor: 'paypal', method: found.method.kind };
    }
    const customer = await ctx.runQuery(p.component.customers.byOwner, { app: p.app, owner: a.owner });
    const stripeCustomerId = customer?.stripeCustomerId ?? a.stripeCustomerId;
    if (!stripeCustomerId)
        return { processor: 'stripe', method: 'card', notSaved: 'This payer has no saved payment method here.', code: METHOD_NOT_SAVED };
    const owned = await ctx.runQuery(p.component.customers.ownedMethod, { app: p.app, owner: a.owner, stripePaymentMethodId: a.paymentMethodId });
    if (owned.state !== 'owned') {
        const gone = owned.state === 'removed';
        return { processor: 'stripe', method: 'card', stripeCustomerId, notSaved: gone ? removed : notTheirs, code: gone ? METHOD_REMOVED : METHOD_NOT_SAVED };
    }
    return { processor: 'stripe', method: owned.kind, stripeCustomerId };
}
//# sourceMappingURL=offSession.js.map