// Cards and PayPal accounts saved in PayPal's vault (Payment Method Tokens v3) and charged later with
// nobody present: the PayPal half of saved methods, beside saved.ts's Stripe half. Saving is two
// steps around PayPal's browser components: setupPaypalMethod makes a setup token (the card is typed
// into PayPal's Card Fields, or the buyer approves on PayPal's page), then savePaypalMethod turns the
// approved token into a saved method. A card is checked when it is saved ($0 authorization, 3-D Secure
// only when the bank asks). Charges are orders naming the saved method, captured at once.
import type { Scheduler } from 'convex/server'
import { ConvexError } from 'convex/values'
import {
  orderCapture,
  paymentTokenLabel,
  PAYPAL_DECLINE_ISSUES,
  paypal,
  paypalMethodId,
  paypalTokenOf,
  RECURRING_USAGE_PATTERN,
  searchTransactions,
  type FoundTransaction,
  type PaypalOrder,
  type PaypalPaymentToken,
} from '../core/paypal.js'
import { METHOD_REMOVED } from '../core/declines.js'
import { ProcessorError, parseTag, tagFor, type Payer, type Ref } from '../core/types.js'
import type { Checkout, Payments, RunActionCtx } from './index.js'
import type { SavedMethod } from './saved.js'
import { declineOf } from '../core/declines.js'
import { refusesRequest, serverErrorText } from './util.js'
import { settlePaypalOrder } from './hostedSettle.js'

const UNUSABLE = 'That payment method couldn’t be used. Please enter your details again.'
const NOT_VERIFIED = 'That card couldn’t be verified. Please check the details, or use another card.'

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * The owner as PayPal's merchant_customer_id: `<app>.<type>.<id>`, or the app and a hash of that when
 * it is too long or has characters PayPal refuses (1–64 of [0-9a-zA-Z-_.^*$@#]).
 */
async function paypalOwnerTag(app: string, owner: Ref): Promise<string> {
  const plain = `${app}.${owner.type}.${owner.id}`
  if (plain.length <= 64 && /^[0-9a-zA-Z\-_.^*$@#]+$/.test(plain)) return plain
  return `${app.replace(/[^0-9a-zA-Z\-_]/g, '').slice(0, 20)}.${(await sha256Hex(plain)).slice(0, 40)}`
}

/** PayPal-Request-Id allows 108 characters; longer charge keys are hashed (the same key, the same id). */
async function chargeRequestId(chargeKey: string): Promise<string> {
  return chargeKey.length <= 100 ? `charge-${chargeKey}` : `charge-${(await sha256Hex(chargeKey)).slice(0, 64)}`
}

const viewOf = (m: { paymentTokenId: string; kind: 'card' | 'paypal'; label: string; declined: boolean; createdAt: number }): SavedMethod => ({
  paymentMethodId: paypalMethodId(m.paymentTokenId),
  processor: 'paypal',
  kind: m.kind,
  label: m.label,
  declined: m.declined,
  createdAt: m.createdAt,
})

export async function setupPaypalMethod(
  p: Payments,
  ctx: RunActionCtx,
  a: { owner: Ref; payer: Payer; kind: 'card' | 'paypal'; description?: string; recurring?: boolean; limitKey?: string },
): Promise<{ setupTokenId: string; clientId: string }> {
  if (a.kind === 'card' && !p.takesCards('paypal')) throw new ConvexError('PayPal doesn’t take cards here.')
  const keys = p.paypalKeys()
  await p.takeLimits(ctx, 'setup', a.payer.email, 1, a.limitKey)
  const customerId = (await ctx.runQuery(p.component.customers.paypalCustomer, { app: p.app, owner: a.owner })) ?? undefined
  const site = p.url('/')
  try {
    const token = await p.withPaypal(ctx, async (call) =>
      paypal.createSetupToken(
        call,
        {
          kind: a.kind,
          customerId,
          merchantCustomerId: await paypalOwnerTag(p.app, a.owner),
          description: a.description ?? `Payments to ${p.options.brandName ?? 'us'}, charged when you owe them`,
          returnUrl: site,
          cancelUrl: site,
          brandName: p.options.brandName,
          payerName: a.payer.name,
          ...(a.recurring ? { usagePattern: RECURRING_USAGE_PATTERN } : {}),
        },
        `setup-${crypto.randomUUID()}`,
      ),
    )
    return { setupTokenId: token.id, clientId: keys.clientId }
  } catch (err) {
    console.error(`payments: making a PayPal setup token failed: ${serverErrorText(err)}`)
    throw new ConvexError('PayPal couldn’t start saving a payment method just now. Please try again in a moment.')
  }
}

/**
 * Saves the method a setup token was approved with, for `owner`. The setup token must carry this
 * owner's tag (it came from the browser, and anyone could send someone else's). A card whose $0
 * check failed is deleted from PayPal's vault again and refused.
 */
export async function savePaypalMethod(p: Payments, ctx: RunActionCtx, a: { owner: Ref; setupTokenId: string; payerEmail?: string; recurring?: boolean; limitKey?: string }): Promise<SavedMethod> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(a.setupTokenId)) throw new ConvexError(UNUSABLE)
  await p.takeLimits(ctx, 'save', a.payerEmail, 1, a.limitKey)
  const tag = await paypalOwnerTag(p.app, a.owner)
  let approved: string | undefined
  const token = await p.withPaypal(ctx, async (call): Promise<PaypalPaymentToken> => {
    let setup
    try {
      setup = await paypal.getSetupToken(call, a.setupTokenId)
    } catch (err) {
      // A refused token (401) goes on to withPaypal, which fetches another and asks again.
      if (refusesRequest(err)) throw new ConvexError(UNUSABLE)
      throw err
    }
    if (setup.customer?.merchant_customer_id !== tag) throw new ConvexError(UNUSABLE)
    // Still with the buyer (PayPal's page, or 3-D Secure). Anything else is PayPal's to accept or refuse below.
    if (setup.status === 'PAYER_ACTION_REQUIRED') throw new ConvexError('PayPal hasn’t approved that payment method yet. Please try again.')
    approved = setup.payment_source?.paypal?.usage_pattern
    try {
      return await paypal.createPaymentToken(call, a.setupTokenId, `save-${a.setupTokenId}`)
    } catch (err) {
      // A card that failed its check is refused here (seen in the sandbox: 422 INVALID_PAYMENT_SOURCE).
      if (err instanceof ProcessorError && err.status === 422) throw new ConvexError(NOT_VERIFIED)
      throw err
    }
  })
  const checked = token.payment_source?.card?.verification_status
  if (token.payment_source?.card && checked !== 'VERIFIED') console.warn(`payments: PayPal saved card ${token.id} with verification ${checked ?? 'not reported'}`)
  if (checked === 'FAILED') {
    await p
      .withPaypal(ctx, (call) => paypal.deletePaymentToken(call, token.id))
      .catch((err: unknown) => console.warn(`payments: couldn’t delete unverified PayPal token ${token.id}: ${serverErrorText(err)}`))
    throw new ConvexError(NOT_VERIFIED)
  }
  const what = paymentTokenLabel(token)
  const paypalCustomerId = token.customer?.id
  if (!what || !paypalCustomerId) throw new Error(`PayPal saved ${token.id} without saying what it is or whose.`)
  const saved = await ctx.runMutation(p.component.customers.savePaypalMethod, {
    app: p.app,
    owner: a.owner,
    paypalCustomerId,
    paymentTokenId: token.id,
    kind: what.kind,
    label: what.label,
    // A PayPal account's agreement, said again with each recurring charge.
    // The one the payer approved, as the setup token says; `recurring` only when PayPal leaves it out.
    usagePattern: what.kind === 'paypal' ? (approved ?? (a.recurring ? RECURRING_USAGE_PATTERN : 'UNSCHEDULED_POSTPAID')) : undefined,
    now: Date.now(),
  })
  // The same setup token saved again after the method was removed: PayPal has deleted it.
  if (saved.removed) throw new ConvexError(UNUSABLE)
  return viewOf(saved)
}

/** The owner's PayPal methods, newest first, from the library's own record (PayPal's list lags). */
export async function paypalMethods(p: Payments, ctx: RunActionCtx, owner: Ref): Promise<SavedMethod[]> {
  return (await ctx.runQuery(p.component.customers.paypalMethods, { app: p.app, owner })).map(viewOf)
}

/** A PayPal method id, checked to be this owner's; throws otherwise. */
export async function verifyPaypalOwner(p: Payments, ctx: RunActionCtx, owner: Ref, paymentMethodId: string): Promise<SavedMethod & { customerId: string }> {
  const tokenId = paypalTokenOf(paymentMethodId)
  const found = tokenId ? await ctx.runQuery(p.component.customers.paypalMethod, { paymentTokenId: tokenId }) : null
  if (!found || found.method.removed || found.app !== p.app || found.owner.type !== owner.type || found.owner.id !== owner.id) throw new ConvexError(UNUSABLE)
  return { ...viewOf(found.method), customerId: found.paypalCustomerId }
}

export async function removePaypalMethod(p: Payments, ctx: RunActionCtx, paymentMethodId: string): Promise<void> {
  const tokenId = paypalTokenOf(paymentMethodId)
  if (!tokenId) throw new ConvexError(UNUSABLE)
  await p.withPaypal(ctx, async (call) => {
    try {
      await paypal.deletePaymentToken(call, tokenId)
    } catch (err) {
      if (!(err instanceof ProcessorError && err.status === 404)) throw err
    }
  })
  await ctx.runMutation(p.component.customers.removePaypalMethod, { paymentTokenId: tokenId, now: Date.now() })
}

const declinedIssue = (err: unknown): err is ProcessorError => err instanceof ProcessorError && err.processor === 'paypal' && err.status === 422 && !!err.code && PAYPAL_DECLINE_ISSUES.has(err.code)

/**
 * Settles an off-session checkout from PayPal's order: a completed capture is paid, a pending one
 * processing (PAYMENT.CAPTURE.COMPLETED settles it later), a declined one failed (the method marked).
 * Returns false when the order has no capture to go by.
 */
async function settleCharge(p: Payments, ctx: RunActionCtx, c: Checkout, order: PaypalOrder): Promise<boolean> {
  const capture = orderCapture(order)
  if (!capture) return false
  if (capture.status === 'DECLINED' || capture.status === 'FAILED') {
    await ctx.runMutation(p.component.checkouts.settleFailed, {
      id: c.id,
      reason: `PayPal ${capture.status.toLowerCase()} the charge.`,
      declined: true,
      declineCode: capture.status,
      declineKind: 'soft',
      processorCheckoutId: order.id,
      now: Date.now(),
    })
    return true
  }
  await settlePaypalOrder(p, ctx, c.id, order)
  return true
}

/**
 * Charges an off-session checkout on a PayPal method (saved.ts's chargeNow hands it over). Every try
 * uses the same PayPal-Request-Id, so PayPal makes one order however many times it is asked; a try
 * with no answer is asked again after a minute, two..., then left to a person.
 */
export async function chargePaypalNow(p: Payments, ctx: RunActionCtx & { scheduler: Scheduler }, c: Checkout, note: (error: string, retry: boolean, orderId?: string) => Promise<void>): Promise<void> {
  const tokenId = c.paymentMethodId ? paypalTokenOf(c.paymentMethodId) : null
  if (!tokenId || !c.chargeKey) return await note('The charge is missing its PayPal payment method.', false)
  const saved = await ctx.runQuery(p.component.customers.paypalMethod, { paymentTokenId: tokenId })
  if (saved?.method.removed) {
    await ctx.runMutation(p.component.checkouts.settleFailed, {
      id: c.id,
      reason: 'The payer removed this payment method.',
      declined: true,
      declineCode: METHOD_REMOVED,
      declineKind: 'hard',
      now: Date.now(),
    })
    return
  }
  let order: PaypalOrder
  try {
    const requestId = await chargeRequestId(c.chargeKey)
    order = await p.withPaypal(ctx, (call) =>
      paypal.chargeVaulted(
        call,
        {
          customId: tagFor(p.app, c.id),
          description: c.description,
          amountCents: c.amountCents,
          kind: c.method === 'paypal' ? 'paypal' : 'card',
          vaultId: tokenId,
          // A schedule's charge is a recurring one, said so with the agreement or the card's first payment.
          ...(c.scheduleId ? { recurring: { usagePattern: saved?.method.usagePattern ?? undefined, networkRef: saved?.method.networkRef ?? undefined } } : {}),
        },
        requestId,
      ),
    )
  } catch (err) {
    // The same charge paid before, under a request id PayPal has since forgotten: a person looks in PayPal.
    if (err instanceof ProcessorError && err.code === 'DUPLICATE_INVOICE_ID')
      return await note('PayPal already has a payment for this charge (duplicate invoice id); look it up in PayPal before doing anything.', false)
    if (declinedIssue(err)) {
      await ctx.runMutation(p.component.checkouts.settleFailed, { id: c.id, reason: err.message, declined: true, ...declineOf({ processor: 'paypal', code: err.code }), now: Date.now() })
      return
    }
    const retry = err instanceof ProcessorError && err.retryable
    console.warn(`payments: PayPal charge of ${c.id} (try ${c.chargeAttempts + 1}) ${retry ? 'will be retried' : 'needs a person'}: ${serverErrorText(err)}`)
    return await note(serverErrorText(err), retry)
  }
  if (await settleCharge(p, ctx, c, order)) return
  await note(`PayPal left the charge ${order.status}.`, false, order.id)
}

/** PayPal's Transaction Search shows a payment up to three hours after it was made. */
const SEARCH_LAG_MS = 3 * 60 * 60_000
const DAY = 24 * 60 * 60_000
const SEARCH_PAGES = 20

const timeInNewYork = (ms: number) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms)

const LOOK_IN_PAYPAL = 'Look for it in PayPal before giving it up.'

/**
 * The capture PayPal made for this charge, found by its tag in Transaction Search (for a charge whose order id never
 * came back), searching only from just before the charge was made to an hour after its last try. Null only when the
 * whole window was searched and nothing is there; a search PayPal refuses (403), one with more pages than are read, or
 * a charge older than the search reaches is `incomplete` (why), as nothing paid can't be known.
 */
async function taggedCapture(p: Payments, ctx: RunActionCtx, c: Checkout, now: number): Promise<FoundTransaction | { incomplete: string } | null> {
  const start = c.createdAt - 5 * 60_000
  const end = Math.min((c.lastTriedAt ?? c.createdAt) + 60 * 60_000, now)
  if (start < now - 31 * DAY + 60_000) return { incomplete: "This charge is older than PayPal's Transaction Search reaches (31 days)." }
  try {
    for (let page = 1; page <= SEARCH_PAGES; page++) {
      const res = await p.withPaypal(ctx, (call) => searchTransactions(call, { start, end, page }))
      const hit = res.transactions.find((t) => {
        const tag = parseTag(t.customField)
        return tag?.app === p.app && tag.id === c.id && t.amountCents > 0 && (t.status === 'S' || t.status === 'P')
      })
      if (hit) return hit
      if (page >= res.totalPages) return null
    }
  } catch (err) {
    if (err instanceof ProcessorError && err.status === 403) return { incomplete: "PayPal's Transaction Search isn't enabled for this app, so this charge can't be looked for there." }
    throw err
  }
  return { incomplete: 'PayPal has too many payments around this charge to be sure none of them is it.' }
}

/**
 * A person gives up on a PayPal charge whose outcome was unknown. An order PayPal made for it is
 * looked at first: captured means paid (settled instead). Without an order id, Transaction Search is
 * asked for a capture tagged with the charge; none there is only certain three hours after the last
 * try (PayPal's search lags that much), so until then giving up is refused, saying when to try again. A search that
 * can't be complete (not enabled, too many payments, older than it reaches) refuses with code 'search_incomplete', unless
 * `force`: the admin looked in PayPal themselves, and the reason recorded says so and names them.
 */
export async function giveUpPaypalCharge(p: Payments, ctx: RunActionCtx, c: Checkout, who: string, o: { force?: boolean } = {}): Promise<{ status: string }> {
  let reason = `Given up by ${who}: ${c.lastError ?? 'the charge didn’t complete'}`
  const now = Date.now()
  const statusNow = async () => ({ status: (await ctx.runQuery(p.component.checkouts.get, { id: c.id }))?.status ?? c.status })
  if (c.processorCheckoutId) {
    const id = c.processorCheckoutId
    const order = await p.withPaypal(ctx, (call) => paypal.getOrder(call, id))
    if (await settleCharge(p, ctx, c, order)) return await statusNow()
  } else {
    const found = await taggedCapture(p, ctx, c, now)
    if (found && 'incomplete' in found) {
      if (!o.force) throw new ConvexError({ code: 'search_incomplete', message: `${found.incomplete} ${LOOK_IN_PAYPAL}` })
      reason = `Given up by ${who}, without a complete PayPal search (${found.incomplete}): ${c.lastError ?? 'the charge didn’t complete'}`
    } else if (found?.status === 'S') {
      await ctx.runMutation(p.component.checkouts.settlePaid, { id: c.id, paymentRef: found.transactionId, paidCents: found.amountCents, now })
      return await statusNow()
    } else if (found) {
      await ctx.runMutation(p.component.checkouts.markProcessing, { id: c.id, paymentRef: found.transactionId, now })
      return await statusNow()
    }
    const sure = (c.lastTriedAt ?? c.createdAt) + SEARCH_LAG_MS
    if (now < sure)
      throw new ConvexError(`PayPal can take up to three hours to show a payment, and none shows for this charge yet. Give up on it after ${timeInNewYork(sure)} (New York time), or retry it.`)
  }
  const r = await ctx.runMutation(p.component.checkouts.settleFailed, { id: c.id, reason, now: Date.now() })
  // Its webhook may have settled it while PayPal was being asked.
  return { status: r.outcome === 'already_handled' ? r.status : 'failed' }
}
