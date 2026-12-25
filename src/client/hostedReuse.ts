// One payment per thing: the payer pressed again, so the last press's checkout is reused, replaced or closed, and a PayPal
// order PayPal has closed is re-ordered. Split from hosted.ts, which starts checkouts.
import { ConvexError } from 'convex/values'
import { getOrderOrNull, orderCapture } from '../core/paypal.js'
import { VERIFYING_SENTENCE, stripe } from '../core/stripe.js'
import { ProcessorError, type Method, type Payer, type Processor, type Ref } from '../core/types.js'
import type { Checkout, CheckoutStatus, NewRef, OnPagePayment, Payments, RunActionCtx, StartArgs } from './index.js'
import { REUSABLE_INTENT, settleIntent, startRetry } from './saved.js'
import { createPaypalOrder, microdeposits, paypalPayment, startPaypal, startStripe } from './hosted.js'
import { cancel } from './hostedReturn.js'
import { orderPaid, settlePaypalOrder } from './hostedSettle.js'
import { anchorDayOf } from '../core/schedule.js'
import { cleanPayer, refuse, serverErrorText } from './util.js'
import { sameValue } from '../core/values.js'

/** Whether paying a checkout saves its method for a schedule: only a first payment's does (a retry of a schedule's charge names the schedule too, and saves nothing). */
const savesMethod = (c: Checkout) => c.kind === 'onPage' && !!c.scheduleId

/** A new PayPal order for a checkout paid on the app's page (onPage, or onSession's retry), under the same checkout: no new start is counted. Returns its id, or null when the checkout has moved on. */
export async function reorder(p: Payments, ctx: RunActionCtx, c: Checkout): Promise<string | null> {
  const paypalCustomerId = await schedulePaypalCustomer(p, ctx, c)
  const order = await createPaypalOrder(
    p,
    ctx,
    {
      checkoutId: c.id,
      description: c.description,
      amountCents: c.amountCents,
      method: c.method,
      returnUrl: c.returnUrl,
      cancelUrl: c.cancelUrl,
      onAppPage: true,
      requestId: `checkout-${c.id}-${Date.now().toString(36)}`,
      payerName: c.payer.name,
    },
    savesMethod(c) ? { paypalCustomerId } : undefined,
  )
  const r = await ctx.runMutation(p.component.checkouts.reorder, { id: c.id, processorCheckoutId: order.id, now: Date.now() })
  return r.outcome === 'reordered' ? order.id : null
}

/**
 * @internal The ref a start pays under (see NewRef). A replaced checkout that isn't the same attempt (another payer's
 * id, another thing, a changed email) gets a new ref rather than a refusal: the payer can still pay, and that checkout,
 * whoever's it is, is left alone (`replaces` is dropped), so a guessed id can neither close nor share another's attempt.
 */
export async function resolveRef<A extends { ref: Ref | NewRef; purpose: string; payer: Payer; replaces?: string }>(p: Payments, ctx: RunActionCtx, a: A): Promise<A & { ref: Ref }> {
  if (!('prefix' in a.ref)) return { ...a, ref: a.ref }
  const { type, prefix } = a.ref
  if (!type || !prefix || prefix.length > 200) throw new Error('A NewRef needs a type and a prefix of at most 200 characters.')
  const c = a.replaces && a.replaces.length <= 255 ? await ctx.runQuery(p.component.checkouts.get, { id: a.replaces }) : null
  const email = (x: string) => x.trim().toLowerCase()
  const same = c && c.app === p.app && c.ref.type === type && c.ref.id.startsWith(prefix) && c.purpose === a.purpose && email(c.payer.email) === email(a.payer.email)
  return same ? { ...a, ref: c.ref } : { ...a, ref: { type, id: prefix + crypto.randomUUID() }, replaces: undefined }
}

const PAID_SENTENCE = { paid: 'This is already paid.', processing: 'A payment for this is already on its way.', verifying: VERIFYING_SENTENCE } as const

/**
 * @internal Refuses a start for a thing paid, on its way, or waiting for its payer to confirm micro-deposits. The last
 * carries code 'verifying' beside its sentence, so an app can word it its own way.
 */
export function refusePaid(status: keyof typeof PAID_SENTENCE): never {
  if (status === 'verifying') refuse(PAID_SENTENCE.verifying, { code: 'verifying' })
  throw new ConvexError(PAID_SENTENCE[status])
}

/**
 * @internal The payer pressed again (start or startScheduleCheckout with replaces). Counted against
 * the replace limit first, so the processors aren't asked for nothing. The last press's checkout is
 * reused while it is this app's on-page checkout for the same thing, still open and in time, with the
 * same amount, processor, method, payer, description, context and return page, and the same schedule
 * (a starting schedule of the same owner, anchor day and context) or none: its client secret or order
 * goes back and no start is counted. A PayPal order PayPal has closed is replaced by a new one under
 * the same checkout. Anything else open for the same thing is closed (cancel: its start given back, a
 * starting schedule ended as never started) and null returned, for a fresh start; one for another
 * thing is left alone. A payment for the same thing that is paid or on its way is refused.
 */
export async function reuseOrClose(
  p: Payments,
  ctx: RunActionCtx,
  replaces: string,
  want: {
    ref: Ref
    purpose: string
    description: string
    amountCents: number
    processor: Processor
    method: Method
    payer: Payer
    context: unknown
    returnPath: string
    ui?: StartArgs<unknown>['ui']
    limitKey?: string
    schedule: { owner: Ref; anchorDay?: number } | null
    bankVerification?: StartArgs<unknown>['bankVerification']
  },
): Promise<{ checkoutId: string; onPage: OnPagePayment; scheduleId: string | null } | null> {
  if (replaces.length > 255) return null
  const c = await ctx.runQuery(p.component.checkouts.get, { id: replaces })
  if (!c || c.app !== p.app || (c.kind !== 'hosted' && c.kind !== 'onPage')) return null
  if (c.ref.type !== want.ref.type || c.ref.id !== want.ref.id || c.purpose !== want.purpose) return null
  // Keyed by the checkout replaced (unless the app gives a key or the payer is signed in), so presses naming another payer's email can't use up theirs.
  await p.takeLimits(ctx, 'replace', `checkout:${c.id}`, 2, want.limitKey)
  try {
    return await reuseOrCloseChecked(p, ctx, c, want)
  } catch (err) {
    if (err instanceof ConvexError) throw err
    console.error(`payments: replacing checkout ${replaces} failed: ${serverErrorText(err)}`)
    throw new ConvexError(`${want.processor === 'stripe' ? 'Stripe' : 'PayPal'} couldn’t start the payment just now. Please try again in a moment.`)
  }
}

async function reuseOrCloseChecked(p: Payments, ctx: RunActionCtx, c: Checkout, want: Parameters<typeof reuseOrClose>[3]) {
  const refuse = (status: CheckoutStatus) => {
    if (status === 'paid' || status === 'refund_needed') refusePaid('paid')
    if (status === 'processing' || status === 'verifying') refusePaid(status)
  }
  // Refunded in full it no longer pays for the thing: a start of its own, which createForRef decides (and doesn't link to this one).
  if (c.status === 'paid' && c.refundedCents >= (c.paidCents ?? c.amountCents)) return null
  refuse(c.status)
  // Another payment of the attempt came first (closing this one): the next press is told so, not given a payment to be owed back.
  const chain = await ctx.runQuery(p.component.checkouts.chainPaid, { id: c.id })
  if (chain) refuse(chain)
  if (c.status !== 'created' && c.status !== 'pending') return null
  const schedule = c.scheduleId ? await ctx.runQuery(p.component.schedules.get, { id: c.scheduleId }) : null
  const sameSchedule = want.schedule
    ? schedule?.status === 'starting' &&
      schedule.owner.type === want.schedule.owner.type &&
      schedule.owner.id === want.schedule.owner.id &&
      schedule.anchorDay === (want.schedule.anchorDay ?? anchorDayOf(Date.now())) &&
      sameValue(schedule.context, want.context ?? null)
    : !c.scheduleId
  const payer = cleanPayer(want.payer)
  const same =
    sameSchedule &&
    want.ui === 'onPage' &&
    c.kind === 'onPage' &&
    c.processor === want.processor &&
    c.method === want.method &&
    c.amountCents === want.amountCents &&
    c.description === want.description &&
    c.payer.email === payer.email &&
    c.payer.name === payer.name &&
    c.returnUrl === p.url(want.returnPath) &&
    c.bankVerification === (microdeposits(want, !!want.schedule) ? 'microdeposits' : 'instant') &&
    sameValue(c.context, want.context ?? null) &&
    c.expiresAt > Date.now() + REUSE_MARGIN_MS
  if (same) {
    const onPage = await reopen(p, ctx, c)
    if (onPage) return { checkoutId: c.id, onPage, scheduleId: c.scheduleId }
    const now = await ctx.runQuery(p.component.checkouts.get, { id: c.id })
    if (now) refuse(now.status)
  }
  // Another press is still starting it: closing it now would hand that press a closed checkout.
  if (c.status === 'created' && !c.processorCheckoutId && c.createdAt > Date.now() - STARTING_MS) throw new ConvexError(STILL_STARTING)
  const closed = await cancel(p, ctx, c.id, { limitKey: want.limitKey, replaced: true })
  if (closed) refuse(closed.status)
  return null
}

export const STILL_STARTING = 'This payment is still starting. Please try again in a moment.'

/** How long a checkout with nothing at the processor yet counts as being started by another press, rather than left behind by one that died. */
export const STARTING_MS = 60_000

/** A reused checkout must have this long left, so the payer isn't handed one the sweep is about to close. */
const REUSE_MARGIN_MS = 10 * 60_000

/** Records the processor's object on a checkout; throws when the checkout was closed meanwhile (another press replaced it), so no one is handed a payment for a closed checkout. */
export async function attachStarted(p: Payments, ctx: RunActionCtx, checkoutId: string, processorCheckoutId: string) {
  const r = await ctx.runMutation(p.component.checkouts.attach, { id: checkoutId, processorCheckoutId })
  if (r.outcome === 'already_handled' && (r.status === 'abandoned' || r.status === 'failed')) throw new Error(`Checkout ${checkoutId} was closed while it started.`)
}

/**
 * A checkout for the app's page another press made and is still starting (two presses at once), or whose press died: its
 * PaymentIntent or order is asked for again under the same idempotency key, so the processor answers
 * with the same one (or refuses while the first request is under way, and the payer presses again).
 */
async function resume(p: Payments, ctx: RunActionCtx, c: Checkout): Promise<OnPagePayment> {
  const again = async () => {
    if (c.kind === 'onSession') return await startRetry(p, ctx, c)
    const save = savesMethod(c) ? { stripeCustomerId: c.stripeCustomerId ?? undefined, paypalCustomerId: await schedulePaypalCustomer(p, ctx, c) } : undefined
    const args = { ...c, returnPath: '', cancelPath: '', ui: 'onPage' as const }
    const asked = { checkoutId: c.id, args, returnUrl: c.returnUrl, cancelUrl: c.cancelUrl, expiresAt: c.expiresAt, now: Date.now(), save }
    return c.processor === 'stripe' ? await startStripe(p, asked) : await startPaypal(p, ctx, asked)
  }
  const made = await again().catch((err: unknown) => {
    // Stripe refuses a key whose first request is still under way (409).
    if (err instanceof ProcessorError && err.status === 409) throw new ConvexError(STILL_STARTING)
    throw err
  })
  if (!made.onPage) throw new Error(`Checkout ${c.id} started without an on-page payment.`)
  await attachStarted(p, ctx, c.id, made.id)
  return made.onPage
}

/** The PayPal customer a schedule's owner has, so a schedule's order saves its method under it. */
async function schedulePaypalCustomer(p: Payments, ctx: RunActionCtx, c: Checkout) {
  const owner = c.scheduleId && savesMethod(c) ? (await ctx.runQuery(p.component.schedules.get, { id: c.scheduleId }))?.owner : undefined
  return owner ? ((await ctx.runQuery(p.component.customers.paypalCustomer, { app: p.app, owner })) ?? undefined) : undefined
}

/** What the browser needs to pay an open checkout on the app's page (onPage, onSession) again, or null when it can't be (canceled at Stripe; settled here if it was paid meanwhile). */
export async function reopen(p: Payments, ctx: RunActionCtx, c: Checkout): Promise<OnPagePayment | null> {
  const id = c.processorCheckoutId
  if (!id) return c.status === 'created' ? await resume(p, ctx, c) : null
  if (c.processor === 'stripe') {
    const pi = await stripe.paymentIntent(p.stripeKeys(), id, { fetch: p.fetch })
    if (await settleIntent(p, ctx, c, pi)) return null
    return REUSABLE_INTENT.has(pi.status) && pi.client_secret ? { processor: 'stripe', clientSecret: pi.client_secret, returnUrl: c.returnUrl } : null
  }
  const order = await p.withPaypal(ctx, (call) => getOrderOrNull(call, id))
  if (order && orderPaid(order)) {
    await settlePaypalOrder(p, ctx, c.id, order)
    return null
  }
  const saves = savesMethod(c) ? { method: c.method } : null
  // An order with a declined capture takes no other card, though PayPal reads it back as CREATED.
  if (order && order.status !== 'VOIDED' && order.status !== 'COMPLETED' && !orderCapture(order)) return paypalPayment(p, id, c.returnUrl, saves)
  const fresh = await reorder(p, ctx, c)
  return fresh ? paypalPayment(p, fresh, c.returnUrl, saves) : null
}
