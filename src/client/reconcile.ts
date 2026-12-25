// The nightly comparison with the processors. Each payment is looked at from both sides; every
// difference opens an issue (one per payment and kind) and a difference that has gone away resolves
// it. Refunds found at the processor that the ledger lacks are recorded on the way (a missed webhook heals).
import { dollars as inDollars } from '../core/money.js'
import { getOrderOrNull, orderCapture, moneyCents, searchTransactions, type PaypalOrder } from '../core/paypal.js'
import { allPages, intentState, paymentIntentId, sessionState, stripe } from '../core/stripe.js'
import { ProcessorError, parseTag, type Processor } from '../core/types.js'
import type { CheckoutView, Payments, RunActionCtx } from './index.js'
import { serverErrorText, paypalRefundState, stripeRefundState } from './util.js'

const DAY = 24 * 60 * 60_000
const MAX_PAGES = 20

export interface ReconcileResult {
  /** Payments compared. */
  checked: number
  opened: number
  resolved: number
  /** Refunds found at a processor that the ledger was missing, now recorded. */
  refundsRecorded: number
  /** Whether PayPal's Transaction Search ran (false when PayPal refuses it or PayPal isn't set up). */
  searched: boolean
  /** Not everything was compared: a list stopped at its page cap before its end, or a read failed and its payment (or processor) was skipped. Logged, saying which. */
  truncated: boolean
  /** Reads that failed, each logged. */
  errors: number
}

type Checkout = NonNullable<CheckoutView>
type Finding = { kind: 'missing_here' | 'missing_there' | 'amount_differs' | 'status_differs'; detail: string }

const dollars = (cents: number | null | undefined) => inDollars(cents ?? 0)

/**
 * What the ledger says went back through the processor: refunds with a processor id that are done.
 * Refunds recorded by hand without one (a cheque, cash) aren't at the processor, so they don't count
 * when comparing with it.
 */
async function processorRefunded(p: Payments, ctx: RunActionCtx, c: Checkout): Promise<number> {
  const rows = await ctx.runQuery(p.component.refunds.forCheckout, { checkoutId: c.id })
  return rows.filter((r) => r.processorRefundId && (r.status === 'sent' || r.status === 'manual')).reduce((sum, r) => sum + r.amountCents, 0)
}
const isPaidHere = (c: Checkout) => c.status === 'paid' || c.status === 'refund_needed'

/**
 * A payment recorded here that its processor has no trace of. One still on its way holds what it pays for until it settles,
 * which it now can't by itself: whether money moved is for a person to find out, so the issue says how, and how to end it.
 */
export function goneThere(c: Checkout): Finding {
  const id = c.processorCheckoutId ?? c.paymentRef ?? c.id
  const there =
    c.processor === 'paypal'
      ? `PayPal has no ${c.processorCheckoutId ? 'order' : 'capture'} ${id}`
      : `Stripe has no such ${c.kind === 'hosted' && c.processorCheckoutId ? 'session' : 'PaymentIntent'} for this app`
  const at = c.processor === 'paypal' ? 'PayPal' : 'Stripe'
  const waiting = c.status === 'processing' || c.status === 'verifying'
  const todo = waiting
    ? ` The money may still have moved: check that the app still uses the same ${at} account, and look for ${id} there. If no money came, run the payments component’s checkouts:settleFailed for checkout ${c.id} (in the Convex dashboard), so it can be paid again; if it did, checkouts:settlePaid.`
    : ''
  return { kind: 'missing_there', detail: `${c.description} is ${c.status} here, but ${there}.${todo}` }
}

/** The issues key of a payment: one issue per payment and kind, whoever finds it. */
export const issueKey = (c: Checkout) => c.paymentRef ?? c.processorCheckoutId ?? c.id

export async function reconcile(p: Payments, ctx: RunActionCtx, days: number): Promise<ReconcileResult> {
  const now = Date.now()
  const since = now - Math.min(Math.max(days, 1), 31) * DAY
  const out: ReconcileResult = { checked: 0, opened: 0, resolved: 0, refundsRecorded: 0, searched: false, truncated: false, errors: 0 }
  const ours = await checkoutsSince(p, ctx, since, out)
  const sync: Sync = async (processor, key, c, found, only) => {
    const r = await ctx.runMutation(p.component.issues.sync, { key, processor, checkoutId: c?.id, paymentRef: c?.paymentRef ?? undefined, found, only, now: Date.now() })
    out.opened += r.opened
    out.resolved += r.resolved
  }
  const guard: Guard = async (what, fn) => {
    try {
      await fn()
    } catch (err) {
      out.errors++
      out.truncated = true
      console.error(`payments: reconcile ${what} failed: ${serverErrorText(err)}`)
    }
  }
  if (p.options.stripe?.()) await guard('Stripe', () => stripeSide(p, ctx, since, ours, out, sync, guard))
  if (p.options.paypal?.()) await guard('PayPal', () => paypalSide(p, ctx, { since, now, ours, out, sync, guard }))
  return out
}

const CHECKOUT_PAGES = 50

async function checkoutsSince(p: Payments, ctx: RunActionCtx, since: number, out: ReconcileResult): Promise<Checkout[]> {
  const all: Checkout[] = []
  let cursor: string | null = null
  for (let i = 0; i < CHECKOUT_PAGES; i++) {
    const res: { page: Checkout[]; isDone: boolean; continueCursor: string } = await ctx.runQuery(p.component.checkouts.createdSince, { since, paginationOpts: { numItems: 200, cursor } })
    all.push(...res.page)
    if (res.isDone) return all.filter((c) => c.app === p.app)
    cursor = res.continueCursor
  }
  stoppedShort(out, `the checkouts here (${CHECKOUT_PAGES} pages of 200)`)
  return all.filter((c) => c.app === p.app)
}

/** A list cut at its page cap: said in the result and the log, never taken as the whole. */
function stoppedShort(out: ReconcileResult, what: string) {
  out.truncated = true
  console.warn(`payments: reconcile read ${what} and stopped after them; anything past that wasn’t compared. Use a shorter window (days).`)
}

type Sync = (processor: Processor, key: string, c: Checkout | null, found: Finding[], only?: Finding['kind'][]) => Promise<void>
/** Runs one payment's comparison (or a whole processor's); a failure in it is logged and counted, and the rest go on. */
type Guard = (what: string, fn: () => Promise<void>) => Promise<void>

async function stripeSide(p: Payments, ctx: RunActionCtx, since: number, ours: Checkout[], out: ReconcileResult, sync: Sync, guard: Guard) {
  const keys = p.stripeKeys()
  const o = { fetch: p.fetch }
  const sinceSec = Math.floor(since / 1000)
  const sessions = (await allPages((after) => stripe.listSessions(keys, sinceSec, after, o), MAX_PAGES)).filter((s) => s.metadata?.app === p.app)
  const seen = new Set<string>()
  for (const s of sessions) {
    out.checked++
    const c = ours.find((x) => x.processorCheckoutId === s.id) ?? (s.client_reference_id ? await ctx.runQuery(p.component.checkouts.get, { id: s.client_reference_id }) : null)
    if (c) seen.add(c.id)
    await guard(`Stripe session ${s.id}`, async () => {
      const pi = paymentIntentId(s)
      // A complete, unpaid session is a bank payment on its way, or one that failed: only its PaymentIntent tells which.
      const state = sessionState(s) === 'processing' && pi ? bankOutcome(intentState(await stripe.retrievePaymentIntent(keys, pi, o))) : sessionState(s)
      const bank = c ? bankDiffers(c, state) : null
      const found: Finding[] = []
      if (!c) {
        if (state === 'paid' || state === 'processing')
          found.push({ kind: 'missing_here', detail: `Stripe has a ${state} payment of ${dollars(s.amount_total)} (session ${s.id}) that isn’t recorded here.` })
      } else if (state === 'paid' && !isPaidHere(c)) {
        found.push({ kind: 'status_differs', detail: `Stripe says ${c.description} was paid; here it is ${c.status}.` })
      } else if (bank) {
        found.push(bank)
      } else if (isPaidHere(c) && state !== 'paid') {
        found.push({ kind: 'status_differs', detail: `${c.description} is ${c.status} here, but Stripe’s session is ${state}.` })
      } else if (isPaidHere(c) && c.paidCents !== s.amount_total) {
        found.push({ kind: 'amount_differs', detail: `${c.description}: Stripe took ${dollars(s.amount_total)}, here ${dollars(c.paidCents)}.` })
      }
      await sync('stripe', c?.paymentRef ?? pi ?? s.id, c, found)
    })
  }
  await stripeIntents(p, ctx, sinceSec, out, sync, seen)
  for (const c of ours) {
    if (c.processor !== 'stripe' || seen.has(c.id) || !(isPaidHere(c) || c.status === 'processing')) continue
    out.checked++
    await sync('stripe', issueKey(c), c, [goneThere(c)])
  }
  await stripeRefunds(p, ctx, sinceSec, out, sync, guard)
}

/** A PaymentIntent behind a bank payment: paid, still on its way, or failed (a bounced debit goes back to waiting for a method). */
const bankOutcome = (state: ReturnType<typeof intentState>) => (state === 'paid' || state === 'processing' ? state : 'failed')

/** A bank payment on its way on one side and failed on the other. */
function bankDiffers(c: Checkout, there: string): Finding | null {
  if (c.status === 'processing' && there === 'failed') return { kind: 'status_differs', detail: `${c.description} is processing here, but Stripe’s bank payment failed.` }
  if (c.status === 'failed' && there === 'processing') return { kind: 'status_differs', detail: `Stripe has ${c.description}’s bank payment on its way; here it is failed.` }
  return null
}

/**
 * Saved-method charges and on-session payments: PaymentIntents tagged for this app that aren't a
 * hosted checkout's (those are compared through their sessions).
 */
async function stripeIntents(p: Payments, ctx: RunActionCtx, sinceSec: number, out: ReconcileResult, sync: Sync, seen: Set<string>) {
  const keys = p.stripeKeys()
  const intents = (await allPages((after) => stripe.listPaymentIntents(keys, sinceSec, after, { fetch: p.fetch }), MAX_PAGES)).filter((pi) => pi.metadata?.app === p.app && pi.metadata.checkoutId)
  for (const pi of intents) {
    const c = await ctx.runQuery(p.component.checkouts.get, { id: pi.metadata?.checkoutId ?? '' })
    if (c?.kind === 'hosted') continue
    const state = intentState(pi)
    // A refused or abandoned try that left nothing paid: nothing to compare.
    if (!c && state !== 'paid' && state !== 'processing') continue
    out.checked++
    if (c) seen.add(c.id)
    const bank = c ? bankDiffers(c, bankOutcome(state)) : null
    const found: Finding[] = []
    if (!c) found.push({ kind: 'missing_here', detail: `Stripe has a ${state} payment of ${dollars(pi.amount)} (PaymentIntent ${pi.id}) that isn’t recorded here.` })
    else if (state === 'paid' && !isPaidHere(c)) found.push({ kind: 'status_differs', detail: `Stripe says ${c.description} was paid; here it is ${c.status}.` })
    else if (bank) found.push(bank)
    else if (isPaidHere(c) && state !== 'paid') found.push({ kind: 'status_differs', detail: `${c.description} is ${c.status} here, but Stripe’s PaymentIntent is ${pi.status}.` })
    else if (isPaidHere(c) && c.paidCents !== pi.amount_received)
      found.push({ kind: 'amount_differs', detail: `${c.description}: Stripe took ${dollars(pi.amount_received)}, here ${dollars(c.paidCents)}.` })
    await sync('stripe', c?.paymentRef ?? pi.id, c, found)
  }
}

/** Records refunds the ledger missed, then compares each touched payment's refunded total with Stripe's. */
async function stripeRefunds(p: Payments, ctx: RunActionCtx, sinceSec: number, out: ReconcileResult, sync: Sync, guard: Guard) {
  const keys = p.stripeKeys()
  const o = { fetch: p.fetch }
  const refunds = await allPages((after) => stripe.listRefunds(keys, sinceSec, after, o), MAX_PAGES)
  const touched = new Set<string>()
  for (const r of refunds) {
    if (!r.payment_intent) continue
    const res = await ctx.runMutation(p.component.refunds.recordExternal, {
      processor: 'stripe',
      paymentRef: r.payment_intent,
      processorRefundId: r.id,
      amountCents: r.amount,
      state: stripeRefundState(r.status),
      refundId: r.metadata?.app === p.app ? r.metadata.refundId : undefined,
      now: Date.now(),
    })
    if (res === 'foreign') continue
    if (res === 'recorded') out.refundsRecorded++
    touched.add(r.payment_intent)
  }
  for (const pi of touched) {
    const c = await ctx.runQuery(p.component.checkouts.byPaymentRef, { paymentRef: pi })
    if (!c) continue
    await guard(`the refunds of Stripe payment ${pi}`, async () => {
      const all = await stripe.refundsOf(keys, pi, o)
      const there = all.data.filter((r) => r.status === 'succeeded').reduce((sum, r) => sum + r.amount, 0)
      const here = await processorRefunded(p, ctx, c)
      const found: Finding[] = there === here ? [] : [{ kind: 'amount_differs', detail: `${c.description}: Stripe has refunded ${dollars(there)}, here ${dollars(here)}.` }]
      await sync('stripe', `refunds:${pi}`, c, found)
    })
  }
}

async function paypalSide(p: Payments, ctx: RunActionCtx, { since, now, ours, out, sync, guard }: { since: number; now: number; ours: Checkout[]; out: ReconcileResult; sync: Sync; guard: Guard }) {
  for (const c of ours) {
    if (c.processor !== 'paypal' || !c.processorCheckoutId) continue
    // An abandoned or still pending checkout nobody approved is normal; sweep looks after pending ones.
    if (c.status === 'abandoned' || c.status === 'pending' || c.status === 'created') continue
    out.checked++
    await guard(`PayPal order ${c.processorCheckoutId}`, async () => {
      const order = await p.withPaypal(ctx, (call) => getOrderOrNull(call, c.processorCheckoutId ?? ''))
      // Refunds the order lists that the ledger lacks (a lost webhook) are recorded before comparing.
      out.refundsRecorded += order ? await recordPaypalRefunds(p, ctx, order) : 0
      await sync('paypal', issueKey(c), c, paypalFindings(c, order, await processorRefunded(p, ctx, c)))
    })
  }
  await guard('PayPal Transaction Search', () => paypalSearch(p, ctx, since, now, out, sync))
}

async function recordPaypalRefunds(p: Payments, ctx: RunActionCtx, order: PaypalOrder): Promise<number> {
  const capture = orderCapture(order)
  if (!capture) return 0
  let recorded = 0
  for (const r of order.purchase_units?.[0]?.payments?.refunds ?? []) {
    const amountCents = moneyCents(r.amount)
    if (amountCents === null) continue
    const tag = parseTag(r.custom_id)
    const res = await ctx.runMutation(p.component.refunds.recordExternal, {
      processor: 'paypal',
      paymentRef: capture.id,
      processorRefundId: r.id,
      amountCents,
      state: paypalRefundState(r.status),
      refundId: tag?.app === p.app ? tag.id : undefined,
      now: Date.now(),
    })
    if (res === 'recorded') recorded++
  }
  return recorded
}

function paypalFindings(c: Checkout, order: PaypalOrder | null, refunded: number): Finding[] {
  if (!order) return isPaidHere(c) || c.status === 'processing' ? [goneThere(c)] : []
  const capture = orderCapture(order)
  const paidThere = !!capture && ['COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(capture.status)
  if (paidThere && !isPaidHere(c)) return [{ kind: 'status_differs', detail: `PayPal says ${c.description} was paid; here it is ${c.status}.` }]
  // A pending capture (an eCheck, a review) is processing here: one PayPal declined since, or one pending that failed here, differs.
  if (c.status === 'processing' && capture?.status !== 'PENDING' && !paidThere)
    return [{ kind: 'status_differs', detail: `${c.description} is processing here, but PayPal’s capture is ${capture?.status ?? `missing (order ${order.status})`}.` }]
  if (c.status === 'failed' && capture?.status === 'PENDING') return [{ kind: 'status_differs', detail: `PayPal has ${c.description}’s payment on its way (capture PENDING); here it is failed.` }]
  if (!paidThere && isPaidHere(c)) return [{ kind: 'status_differs', detail: `${c.description} is ${c.status} here, but PayPal’s order is ${order.status}.` }]
  if (!capture || !paidThere) return []
  const amount = moneyCents(capture.amount)
  if (amount !== c.paidCents) return [{ kind: 'amount_differs', detail: `${c.description}: PayPal took ${dollars(amount)}, here ${dollars(c.paidCents)}.` }]
  if (capture.status === 'REFUNDED' && refunded < (c.paidCents ?? 0)) return [{ kind: 'status_differs', detail: `PayPal has refunded ${c.description} in full; here ${dollars(refunded)}.` }]
  if (capture.status === 'PARTIALLY_REFUNDED' && refunded === 0) return [{ kind: 'status_differs', detail: `PayPal has refunded part of ${c.description}; nothing is refunded here.` }]
  if (capture.status === 'COMPLETED' && refunded > 0) return [{ kind: 'status_differs', detail: `${c.description} has ${dollars(refunded)} refunded here, but PayPal shows no refund.` }]
  return []
}

/**
 * Captures tagged with this app that the component never heard of. Needs Transaction Search on the
 * PayPal REST app; when PayPal refuses (403), this is logged once a day and skipped.
 */
async function paypalSearch(p: Payments, ctx: RunActionCtx, since: number, now: number, out: ReconcileResult, sync: Sync) {
  const refusedAt = await ctx.runQuery(p.component.settings.searchRefusedAt, {})
  if (refusedAt !== null && now - refusedAt < DAY) return
  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await p.withPaypal(ctx, (call) => searchTransactions(call, { start: since, end: now - 60_000, page }))
      for (const t of res.transactions) {
        const tag = parseTag(t.customField)
        if (tag?.app !== p.app || t.amountCents <= 0) continue
        out.checked++
        const c = await ctx.runQuery(p.component.checkouts.byPaymentRef, { paymentRef: t.transactionId })
        // A denied transaction (D) took no money, so it is no payment to have recorded.
        const found: Finding[] =
          c || t.status === 'D'
            ? []
            : [
                {
                  kind: 'missing_here',
                  detail: `PayPal has a ${t.status === 'P' ? 'pending ' : ''}payment of ${dollars(t.amountCents)} (capture ${t.transactionId}) tagged for this app that isn’t recorded here.`,
                },
              ]
        // Only "missing here" is this check's to decide; the order comparison above owns the rest for this payment.
        await sync('paypal', t.transactionId, c, found, ['missing_here'])
      }
      if (page >= res.totalPages) break
      if (page === MAX_PAGES) stoppedShort(out, `PayPal’s Transaction Search, which stopped after ${MAX_PAGES} pages`)
    }
    out.searched = true
    if (refusedAt !== null) await ctx.runMutation(p.component.settings.setSearchRefused, { at: null })
  } catch (err) {
    // 403 is PayPal refusing the permission. A 401 is a bad token, which withPaypal already retried, so it is a real failure.
    if (err instanceof ProcessorError && err.status === 403) {
      console.info('payments: PayPal Transaction Search isn’t enabled for this REST app, so payments PayPal has but this app lacks can’t be looked for. Enable it in the PayPal developer dashboard.')
      await ctx.runMutation(p.component.settings.setSearchRefused, { at: now })
      return
    }
    throw err
  }
}
