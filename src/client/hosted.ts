// Hosted checkouts (Stripe Checkout and PayPal orders, on the processor's page or embedded in the app's): starting one.
// Settling is in hostedSettle.ts, the return page and cancel in hostedReturn.ts, reuse and replacing in hostedReuse.ts;
// this file re-exports them so callers keep one import. Payments (index.ts) is the facade; these take it as `p`.
import { ConvexError } from 'convex/values'
import { approveUrl, paypal } from '../core/paypal.js'
import { stripeMethodType } from '../core/savedMethods.js'
import { stripe } from '../core/stripe.js'
import { isMethodFor, tagFor, type Method, type Ref } from '../core/types.js'
import type { EmbeddedPayment, OnPagePayment, Payments, RunActionCtx, StartArgs, StartedEmbedded, StartedOnPage, StartedRedirect } from './index.js'
import { attachStarted, refusePaid, resolveRef, reuseOrClose } from './hostedReuse.js'
import { cleanPayer, ownLimit, serverErrorText, refuseChangedQuote, withParam } from './util.js'

const DEFAULT_EXPIRY_MS = 3 * 60 * 60_000

/** @internal Another press already replaced the checkout named in replaces: the one that did, to decide from again. */
export interface Replaced {
  replacedBy: string
}

/**
 * How many times a start starts over when createForRef hands it another checkout instead of making one: the checkout a
 * press racing this one made in its place, or the thing's open checkout (one payment per ref and purpose). A bound on
 * races lost, not on a chain's length: latest() follows the chain to its end (MAX_CHAIN in the component) before each try.
 */
export const MAX_START_OVERS = 4

/** @internal What a press says when it can't catch up with the presses after it. */
export const STALE_PRESS = 'This payment was changed in another tab or press. Please reload the page and try again.'

/** @internal start for a one-off: a checkout another press already replaced is followed to the one that replaced it. */
export async function start(p: Payments, ctx: RunActionCtx, args: StartArgs<unknown>): Promise<StartedRedirect | StartedEmbedded | StartedOnPage> {
  refuseChangedQuote(args)
  let a = await resolveRef(p, ctx, args)
  for (let hop = 0; hop < MAX_START_OVERS; hop++) {
    const r = await begin(p, ctx, a)
    if (!('replacedBy' in r)) return r
    a = { ...a, replaces: r.replacedBy }
  }
  throw new ConvexError(STALE_PRESS)
}

/** What a schedule's first payment adds to a start: the schedule and period it pays, and the payer's customer at the processor, so the method that pays is saved with it. */
export interface ScheduleFirst {
  scheduleId: string
  schedulePeriod: string
  stripeCustomerId?: string
  paypalCustomerId?: string
}

/** @internal One try of a schedule's first payment (startScheduleCheckout): begin with the schedule it starts. */
export async function beginScheduleFirst(
  p: Payments,
  ctx: RunActionCtx,
  a: StartArgs<unknown> & { ref: Ref },
  save: ScheduleFirst,
): Promise<StartedRedirect | StartedEmbedded | StartedOnPage | Replaced> {
  return await begin(p, ctx, a, save)
}

/** One try of start, or with `save` of a schedule's first payment (beginScheduleFirst). */
async function begin(p: Payments, ctx: RunActionCtx, a: StartArgs<unknown> & { ref: Ref }, save?: ScheduleFirst): Promise<StartedRedirect | StartedEmbedded | StartedOnPage | Replaced> {
  if (!isMethodFor(a.processor, a.method)) throw new ConvexError(`${a.processor === 'stripe' ? 'Stripe' : 'PayPal'} doesn’t take ${a.method} payments here.`)
  if (a.method === 'card' && !p.takesCards(a.processor)) throw new ConvexError(`${a.processor === 'stripe' ? 'Stripe' : 'PayPal'} doesn’t take cards here.`)
  if (!Number.isInteger(a.amountCents) || a.amountCents < 1) throw new ConvexError('A checkout needs an amount of at least one cent.')
  p.checkContext(a.context)
  if (a.processor === 'stripe') p.stripeKeys()
  else p.paypalKeys()
  // A schedule's first payment decides reuse before its schedule is made (startScheduleCheckout).
  if (a.replaces && !save) {
    const replaces = await ctx.runQuery(p.component.checkouts.latest, { id: a.replaces })
    a = { ...a, replaces }
    const reused = await reuseOrClose(p, ctx, replaces, { ...a, schedule: null })
    if (reused) return { checkoutId: reused.checkoutId, onPage: reused.onPage, reused: true }
  }
  const now = Date.now()
  const expiresAt = a.expiresAt ?? now + DEFAULT_EXPIRY_MS
  const returnUrl = p.url(a.returnPath)
  const cancelUrl = p.url(a.cancelPath)
  const limits = await p.limits(ctx, 'start', a.payer.email, 1, a.limitKey)
  const row = {
    app: p.app,
    ref: a.ref,
    purpose: a.purpose,
    description: a.description,
    amountCents: a.amountCents,
    processor: a.processor,
    method: a.method,
    kind: a.ui === 'onPage' ? ('onPage' as const) : ('hosted' as const),
    payer: cleanPayer(a.payer),
    returnUrl,
    cancelUrl,
    expiresAt,
    context: a.context,
    callbacks: await p.handles(),
    limits,
    startLimit: ownLimit(limits),
    ...(save ? { scheduleId: save.scheduleId, schedulePeriod: save.schedulePeriod, stripeCustomerId: save.stripeCustomerId } : {}),
    ...(microdeposits(a, !!save) ? { bankVerification: 'microdeposits' as const } : {}),
    now,
  }
  const made = await ctx.runMutation(p.component.checkouts.createForRef, { ...row, replaces: a.replaces })
  if ('paid' in made) refusePaid(made.paid)
  if (!made.created) return { replacedBy: made.id }
  const checkoutId = made.id
  try {
    const asked = { checkoutId, args: a, returnUrl, cancelUrl, expiresAt, now, save }
    const made = a.processor === 'stripe' ? await startStripe(p, asked) : await startPaypal(p, ctx, asked)
    await attachStarted(p, ctx, checkoutId, made.id)
    if (made.onPage) return { checkoutId, onPage: made.onPage, reused: false }
    return made.embedded ? { checkoutId, embedded: made.embedded } : { checkoutId, redirectUrl: made.url }
  } catch (err) {
    await ctx.runMutation(p.component.checkouts.failStart, { id: checkoutId, error: serverErrorText(err), now: Date.now() })
    console.error(`payments: starting ${a.processor} checkout ${checkoutId} failed: ${serverErrorText(err)}`)
    throw new ConvexError(`${a.processor === 'stripe' ? 'Stripe' : 'PayPal'} couldn’t start the payment just now. Please try again in a moment.`)
  }
}

/** A Stripe bank payment the app let fall back to micro-deposits; one that saves its method for a schedule stays instant. */
export const microdeposits = (a: Pick<StartArgs<unknown>, 'processor' | 'method' | 'bankVerification'>, saves: boolean) =>
  a.bankVerification === 'microdeposits' && a.processor === 'stripe' && a.method === 'ach' && !saves

/** What the processor is asked for a checkout's row, by the press that made it and by one that finds it still starting (resume). */
interface Asked {
  checkoutId: string
  args: StartArgs<unknown>
  returnUrl: string
  cancelUrl: string
  expiresAt: number
  now: number
  /** Only for a schedule's first payment: given at all, the method that pays is saved for it. */
  save?: { stripeCustomerId?: string; paypalCustomerId?: string }
}

export async function startStripe(p: Payments, { checkoutId, args: a, returnUrl, cancelUrl, expiresAt, now, save }: Asked) {
  if (a.ui === 'onPage') {
    // Only the method the payer chose, so the checkout's method is what pays and a press on another tab starts afresh.
    const pi = await stripe.createPaymentIntent(
      p.stripeKeys(),
      {
        app: p.app,
        checkoutId,
        amountCents: a.amountCents,
        customer: save?.stripeCustomerId,
        description: a.description,
        offSession: false,
        types: [stripeMethodType(a.method === 'ach' ? 'ach' : 'card')],
        saveForLater: !!save?.stripeCustomerId,
        bankVerification: microdeposits(a, !!save) ? 'microdeposits' : 'instant',
      },
      { fetch: p.fetch, idempotencyKey: `checkout-${checkoutId}` },
    )
    if (!pi.client_secret) throw new Error('Stripe returned no client secret for the on-page payment.')
    return { id: pi.id, onPage: { processor: 'stripe', clientSecret: pi.client_secret, returnUrl } satisfies OnPagePayment }
  }
  const successUrl = withParam(returnUrl, 'session_id', '{CHECKOUT_SESSION_ID}')
  const embedded = a.ui === 'embedded'
  const s = await stripe.createSession(
    p.stripeKeys(),
    {
      app: p.app,
      checkoutId,
      description: a.description,
      amountCents: a.amountCents,
      method: a.method === 'ach' ? 'ach' : 'card',
      email: a.payer.email,
      successUrl,
      cancelUrl,
      expiresAt,
      now,
      embedded,
      bankVerification: microdeposits(a, !!save) ? 'microdeposits' : 'instant',
      ...(save?.stripeCustomerId ? { customer: save.stripeCustomerId, saveForLater: true } : {}),
    },
    { fetch: p.fetch },
  )
  if (embedded) {
    if (!s.client_secret) throw new Error('Stripe returned no client secret for the embedded checkout.')
    return { id: s.id, embedded: { processor: 'stripe', clientSecret: s.client_secret } satisfies EmbeddedPayment }
  }
  if (!s.url) throw new Error('Stripe returned no checkout address.')
  return { id: s.id, url: s.url }
}

/** The PayPal order for a checkout: on the app's page (embedded, onPage) or PayPal's, saving its method for a schedule. */
export async function createPaypalOrder(
  p: Payments,
  ctx: RunActionCtx,
  o: { checkoutId: string; description: string; amountCents: number; method: Method; returnUrl: string; cancelUrl: string; onAppPage: boolean; requestId: string; payerName?: string },
  save?: { paypalCustomerId?: string },
) {
  return await p.withPaypal(ctx, (call) =>
    paypal.createOrder(
      call,
      {
        customId: tagFor(p.app, o.checkoutId),
        description: o.description,
        amountCents: o.amountCents,
        returnUrl: o.returnUrl,
        cancelUrl: o.cancelUrl,
        brandName: p.options.brandName,
        embedded: o.onAppPage,
        payerName: o.method === 'card' ? o.payerName : undefined,
        ...(save ? { save: { kind: paypalKind(o.method), customerId: save.paypalCustomerId, description: o.description } } : {}),
      },
      o.requestId,
    ),
  )
}

const paypalKind = (method: Method) => (method === 'card' ? ('card' as const) : ('paypal' as const))

/** What PayPal's buttons or Card Fields need for an order. An order that saves its method names it, so only that kind of button can pay it. */
export function paypalPayment(p: Payments, orderId: string, returnUrl: string, saves: { method: Method } | null) {
  const payment = { processor: 'paypal', orderId, clientId: p.paypalKeys().clientId, returnUrl: withParam(returnUrl, 'token', orderId) } satisfies EmbeddedPayment
  return saves ? { ...payment, only: paypalKind(saves.method) } : payment
}

export async function startPaypal(p: Payments, ctx: RunActionCtx, { checkoutId, args: a, returnUrl, cancelUrl, save }: Asked) {
  const onAppPage = a.ui === 'embedded' || a.ui === 'onPage'
  const order = await createPaypalOrder(
    p,
    ctx,
    { checkoutId, description: a.description, amountCents: a.amountCents, method: a.method, returnUrl, cancelUrl, onAppPage, requestId: `checkout-${checkoutId}`, payerName: a.payer.name },
    save,
  )
  const saves = save ? { method: a.method } : null
  if (a.ui === 'onPage') return { id: order.id, onPage: paypalPayment(p, order.id, returnUrl, saves) satisfies OnPagePayment }
  if (onAppPage) return { id: order.id, embedded: paypalPayment(p, order.id, returnUrl, saves) satisfies EmbeddedPayment }
  const url = approveUrl(order)
  if (!url) throw new Error('PayPal returned no approval address.')
  return { id: order.id, url }
}

export { paypalSavedArgs } from './hostedSettle.js'
export { completeReturn, cancel } from './hostedReturn.js'
export { reuseOrClose } from './hostedReuse.js'
