// The checkout timeline: what Stripe and PayPal said about each checkout, read through payments.timeline, fed by the fake
// processors' webhooks as src/client/payments.test.ts does. Only the facts that matter are kept, never the payloads.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { StripeEvent } from '../core/stripe.js'
import { app, defined } from '../testing/app.js'
import { fakePaypal, type FakePaypal } from '../testing/fakePaypal.js'
import { fakeStripe, type FakeStripe } from '../testing/fakeStripe.js'
import { stripeEvent } from '../testing/fixtures.js'

const { api, createTest } = defined
const DAY = 24 * 60 * 60_000

let stripe: FakeStripe
let pp: FakePaypal

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2030-01-01T12:00:00Z'))
  pp = fakePaypal()
  stripe = fakeStripe({ fallback: pp.fetch })
  vi.stubGlobal('fetch', stripe.fetch)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const ENTRY_FIELDS = ['eventId', 'type', 'at', 'kind', 'amountCents', 'feeCents', 'declineCode', 'declineReason', 'pendingReason', 'reason', 'refundId', 'dispute']

/** The same Stripe event, changed by `change` and signed again, as sent at `at`. */
async function restripe(init: RequestInit, change: (e: StripeEvent) => StripeEvent = (e) => e, at?: number) {
  return await stripe.webhook(change(JSON.parse(init.body as string) as StripeEvent), { at })
}

function setup() {
  const t = createTest()
  const status = async (id: string) => (await t.query(api.shop.status, { id }))!
  const post = async (path: string, init: RequestInit) => {
    const res = await t.fetch(path, init)
    return { status: res.status, text: await res.text() }
  }
  const read = (ref: { type: string; id: string } = { type: 'offering', id: 'o1' }) => t.query(api.shop.timeline, { ref })
  const timeline = async (ref?: { type: string; id: string }) => (await read(ref)).checkouts
  const stripeCheckout = async () => {
    const { checkoutId } = await t.action(api.shop.buy, { processor: 'stripe', method: 'card' })
    return { checkoutId, sessionId: (await status(checkoutId)).processorCheckoutId! }
  }
  const paypalCheckout = async () => {
    const { checkoutId } = await t.action(api.shop.buy, { processor: 'paypal', method: 'card' })
    return { checkoutId, orderId: (await status(checkoutId)).processorCheckoutId! }
  }
  return { t, status, post, read, timeline, stripeCheckout, paypalCheckout }
}

/** Nothing but the listed facts is kept: no payer names, emails, addresses or card details from the payloads. */
function expectNoPayload(lines: unknown) {
  const json = JSON.stringify(lines)
  for (const personal of ['Test Buyer', 'Sandbox Donor', '@example', 'customer_details', 'billing', 'address', 'fingerprint', 'payer', 'last4', 'brand']) expect(json).not.toContain(personal)
  for (const c of lines as { entries: Record<string, unknown>[] }[]) for (const e of c.entries) for (const k of Object.keys(e)) expect(ENTRY_FIELDS).toContain(k)
}

describe('Stripe', () => {
  test('paid: the session completed, with the amount and the fee Stripe kept, a link to the payment, and a repeat delivery kept once', async () => {
    const { post, status, timeline, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    expect(await timeline()).toMatchObject([{ checkoutId, processor: 'stripe', status: 'pending', entries: [] }])
    const hook = await stripe.pay(sessionId)
    await post('/stripe/webhook', hook)
    await post('/stripe/webhook', hook)
    const pi = (await status(checkoutId)).paymentRef!
    const lines = await timeline()
    expect(lines).toEqual([
      expect.objectContaining({
        checkoutId,
        processor: 'stripe',
        status: 'paid',
        paymentRef: pi,
        dashboardUrl: `https://dashboard.stripe.com/test/payments/${pi}`,
        entries: [{ eventId: expect.stringMatching(/^evt_/), type: 'checkout.session.completed', at: expect.any(Number), kind: 'paid', amountCents: 2500, feeCents: 103 }],
      }),
    ])
    expectNoPayload(lines)
  })

  test('failed: a declined card keeps its decline code and Stripe’s reason; the next try’s payment follows it', async () => {
    const { t, post, status, timeline } = setup()
    const started = await t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'card' })
    const pi = (await status(started.checkoutId)).processorCheckoutId!
    await post('/stripe/webhook', await stripe.confirm(pi, 'insufficient'))
    vi.setSystemTime(Date.now() + 60_000)
    await post('/stripe/webhook', await stripe.confirm(pi, 'ok'))
    const lines = await timeline()
    expect(lines).toHaveLength(1)
    expect(lines[0].entries).toEqual([
      expect.objectContaining({ type: 'payment_intent.payment_failed', kind: 'failed', amountCents: 2500, declineCode: 'insufficient_funds', declineReason: 'Your card has insufficient funds.' }),
      expect.objectContaining({ type: 'payment_intent.succeeded', kind: 'paid', amountCents: 2500 }),
    ])
    expect(lines[0].entries[0].at).toBeLessThan(lines[0].entries[1].at)
    expectNoPayload(lines)
  })

  test('refunded: each refund with its id and amount, once, though Stripe also sends charge.refunded', async () => {
    const { post, status, timeline, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(sessionId))
    const { refund, created, charge } = await stripe.refundInDashboard((await status(checkoutId)).paymentRef!, 700)
    await post('/stripe/webhook', charge)
    await post('/stripe/webhook', created)
    const lines = await timeline()
    expect(lines[0].entries.map((e) => e.kind)).toEqual(['paid', 'refunded'])
    expect(lines[0].entries[1]).toMatchObject({ type: 'refund.created', refundId: refund.id, amountCents: 700 })
    expectNoPayload(lines)
  })

  test('a refund made and updated with the same news (refund.created, then refund.updated) is shown once, so its amounts can be added up', async () => {
    const { post, status, timeline, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(sessionId))
    const pi = (await status(checkoutId)).paymentRef!
    const first = await stripe.refundInDashboard(pi, 700)
    await post('/stripe/webhook', first.created)
    vi.setSystemTime(Date.now() + 60_000)
    await post('/stripe/webhook', await stripe.refundBecomes(first.refund.id, 'succeeded'))
    const second = await stripe.refundInDashboard(pi, 700)
    await post('/stripe/webhook', second.created)
    vi.setSystemTime(Date.now() + 60_000)
    await post('/stripe/webhook', await stripe.refundBecomes(first.refund.id, 'failed'))
    expect((await timeline())[0].entries.slice(1).map((e) => [e.type, e.kind, e.refundId])).toEqual([
      ['refund.created', 'refunded', first.refund.id],
      ['refund.created', 'refunded', second.refund.id],
      ['refund.failed', 'refund_failed', first.refund.id],
    ])
  })

  test('a payment waiting on its payer says for what: two small deposits, or 3-D Secure; a hosted one too', async () => {
    const { t, post, status, timeline } = setup()
    const bank = await t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'ach', bankVerification: 'microdeposits' })
    await post('/stripe/webhook', await stripe.confirm((await status(bank.checkoutId)).processorCheckoutId!, 'microdeposits'))
    expect((await timeline())[0].entries).toMatchObject([{ type: 'payment_intent.requires_action', kind: 'pending', pendingReason: 'verify_with_microdeposits' }])
    const hosted = await t.action(api.shop.buy, { processor: 'stripe', method: 'card', refId: 'o3ds' })
    const secure = { id: 'pi_3ds', amount: 2500, metadata: { app: 'test', checkoutId: hosted.checkoutId }, next_action: { type: 'use_stripe_sdk', use_stripe_sdk: { directory_server: 'secret' } } }
    await post('/stripe/webhook', await stripe.event('payment_intent.requires_action', secure))
    const lines = await timeline({ type: 'offering', id: 'o3ds' })
    expect(lines[0].entries).toMatchObject([{ type: 'payment_intent.requires_action', kind: 'pending', pendingReason: 'use_stripe_sdk' }])
    expectNoPayload(lines)
    expect(JSON.stringify(lines)).not.toContain('secret')
  })

  test('disputed: opened and closed, with the dispute’s id, status, reason and outcome', async () => {
    const { post, status, timeline, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(sessionId))
    const pi = (await status(checkoutId)).paymentRef!
    await post('/stripe/webhook', await stripe.dispute(pi, 'created'))
    await post('/stripe/webhook', await stripe.dispute(pi, 'closed', 'lost'))
    const lines = await timeline()
    expect(lines[0].entries.slice(1)).toEqual([
      expect.objectContaining({ type: 'charge.dispute.created', kind: 'disputed', amountCents: 2500, dispute: expect.objectContaining({ id: `dp_${pi}`, status: 'needs_response' }) }),
      expect.objectContaining({ type: 'charge.dispute.closed', kind: 'dispute_closed', amountCents: 2500, dispute: expect.objectContaining({ id: `dp_${pi}`, status: 'lost' }) }),
    ])
    expectNoPayload(lines)
  })

  test('a bank payment that bounced, and a session that expired', async () => {
    const { t, post, timeline } = setup()
    const bank = await t.action(api.shop.buy, { processor: 'stripe', method: 'ach', refId: 'bank' })
    const sessionId = (await t.query(api.shop.status, { id: bank.checkoutId }))!.processorCheckoutId!
    await post('/stripe/webhook', await stripe.pay(sessionId))
    await post('/stripe/webhook', await stripe.settleBank(sessionId, false))
    expect((await timeline({ type: 'offering', id: 'bank' }))[0].entries.map((e) => [e.type, e.kind])).toEqual([
      ['checkout.session.completed', 'pending'],
      ['checkout.session.async_payment_failed', 'failed'],
    ])
    const gone = await t.action(api.shop.buy, { processor: 'stripe', method: 'card', refId: 'gone' })
    await post('/stripe/webhook', await stripe.expire((await t.query(api.shop.status, { id: gone.checkoutId }))!.processorCheckoutId!))
    expect((await timeline({ type: 'offering', id: 'gone' }))[0]).toMatchObject({ status: 'abandoned', dashboardUrl: null, entries: [{ kind: 'expired' }] })
  })

  test('a hosted session’s PaymentIntent events add nothing: Stripe sends both, the timeline says paid once, with one fee', async () => {
    const { post, timeline, stripeCheckout } = setup()
    const { sessionId } = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(sessionId))
    await post('/stripe/webhook', await stripe.sessionIntentEvent(sessionId))
    const lines = await timeline()
    expect(lines[0].entries.map((e) => [e.type, e.kind, e.feeCents])).toEqual([['checkout.session.completed', 'paid', 103]])
  })

  test('a hosted bank payment: on its way once and paid once, though the PaymentIntent says both too', async () => {
    const { t, post, timeline } = setup()
    const bank = await t.action(api.shop.buy, { processor: 'stripe', method: 'ach', refId: 'bank' })
    const sessionId = (await t.query(api.shop.status, { id: bank.checkoutId }))!.processorCheckoutId!
    await post('/stripe/webhook', await stripe.pay(sessionId))
    await post('/stripe/webhook', await stripe.sessionIntentEvent(sessionId))
    vi.setSystemTime(Date.now() + DAY)
    await post('/stripe/webhook', await stripe.settleBank(sessionId, true))
    await post('/stripe/webhook', await stripe.sessionIntentEvent(sessionId))
    expect((await timeline({ type: 'offering', id: 'bank' }))[0].entries.map((e) => [e.type, e.kind])).toEqual([
      ['checkout.session.completed', 'pending'],
      ['checkout.session.async_payment_succeeded', 'paid'],
    ])
  })

  test('an event tagged for another app is left out, though its session id is one of ours', async () => {
    const { post, timeline, stripeCheckout } = setup()
    const { sessionId } = await stripeCheckout()
    const hook = await stripe.pay(sessionId)
    const res = await post('/stripe/webhook', await restripe(hook, (e) => ({ ...e, id: 'evt_other', data: { object: { ...e.data.object, metadata: { app: 'other' } } } })))
    expect(res.status).toBe(200)
    expect((await timeline())[0].entries).toEqual([])
  })

  test('a refund on its way, then refused: each with the refund’s id, and the reason Stripe gave for the refusal', async () => {
    const { post, status, timeline, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(sessionId))
    const pi = (await status(checkoutId)).paymentRef!
    await post('/stripe/webhook', await stripe.webhook(stripeEvent('refund.updated', { id: 're_wait', payment_intent: pi, amount: 700, status: 'pending' }, 'evt_r1')))
    vi.setSystemTime(Date.now() + 60_000)
    await post(
      '/stripe/webhook',
      await stripe.webhook(stripeEvent('refund.failed', { id: 're_wait', payment_intent: pi, amount: 700, status: 'failed', failure_reason: 'lost_or_stolen_card' }, 'evt_r2')),
    )
    expect((await timeline())[0].entries.slice(1)).toEqual([
      expect.objectContaining({ type: 'refund.updated', kind: 'refund_pending', refundId: 're_wait', amountCents: 700 }),
      expect.objectContaining({ type: 'refund.failed', kind: 'refund_failed', refundId: 're_wait', amountCents: 700, declineReason: 'lost_or_stolen_card' }),
    ])
  })

  test('a payment that isn’t the checkout’s own gets no fee: the fee is the checkout’s payment’s', async () => {
    const { t, post, status, timeline } = setup()
    const started = await t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'card' })
    const pi = (await status(started.checkoutId)).processorCheckoutId!
    await post('/stripe/webhook', await stripe.confirm(pi, 'ok'))
    expect((await status(started.checkoutId)).paymentRef).toBe(pi)
    const own = await stripe.intentEvent(pi)
    const other = await restripe(own, (e) => ({ ...e, id: 'evt_second', data: { object: { ...e.data.object, id: 'pi_second' } } }))
    await post('/stripe/webhook', other)
    const entries = (await timeline())[0].entries
    expect(entries.map((e) => [e.kind, e.feeCents])).toEqual([
      ['paid', expect.any(Number)],
      ['paid', undefined],
    ])
  })

  test('events in the order the processor dated them, not the order they arrived', async () => {
    const { post, status, timeline, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(sessionId))
    const pi = (await status(checkoutId)).paymentRef!
    const now = Date.now()
    await post('/stripe/webhook', await restripe(await stripe.dispute(pi, 'closed', 'lost'), undefined, now + 2 * 60_000))
    await post('/stripe/webhook', await restripe(await stripe.dispute(pi, 'created'), undefined, now + 60_000))
    expect((await timeline())[0].entries.map((e) => e.kind)).toEqual(['paid', 'disputed', 'dispute_closed'])
  })

  test('a timeline that can’t be kept doesn’t undo or repeat the event’s handling', async () => {
    const { post, status, timeline, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(sessionId))
    const pi = (await status(checkoutId)).paymentRef!
    const bad = await restripe(await stripe.dispute(pi, 'created'), (e) => ({ ...e, data: { object: { ...e.data.object, status: 7 } } }))
    expect(await post('/stripe/webhook', bad)).toEqual({ status: 200, text: 'handled' })
    expect(await post('/stripe/webhook', bad)).toEqual({ status: 200, text: 'Already handled' })
    expect(await status(checkoutId)).toMatchObject({ status: 'paid' })
    expect((await timeline())[0].entries.map((e) => e.kind)).toEqual(['paid'])
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('timeline'))
  })
})

describe('PayPal', () => {
  test('paid: approved, then the capture completed with PayPal’s fee, and a link to the payment on PayPal', async () => {
    const { post, status, timeline, paypalCheckout } = setup()
    const { checkoutId, orderId } = await paypalCheckout()
    await post('/paypal/webhook', pp.approve(orderId))
    vi.setSystemTime(Date.now() + 60_000)
    await post('/paypal/webhook', pp.captureEvent(orderId))
    const capture = (await status(checkoutId)).paymentRef!
    const lines = await timeline()
    expect(lines).toEqual([
      expect.objectContaining({
        checkoutId,
        processor: 'paypal',
        paymentRef: capture,
        dashboardUrl: `https://www.sandbox.paypal.com/activity/payment/${capture}`,
        entries: [
          expect.objectContaining({ type: 'CHECKOUT.ORDER.APPROVED', kind: 'approved', amountCents: 2500 }),
          expect.objectContaining({ type: 'PAYMENT.CAPTURE.COMPLETED', kind: 'paid', amountCents: 2500, feeCents: 103 }),
        ],
      }),
    ])
    expectNoPayload(lines)
  })

  test('failed: a declined capture keeps the processor’s response code', async () => {
    const { post, timeline, paypalCheckout } = setup()
    const { checkoutId, orderId } = await paypalCheckout()
    await post(
      '/paypal/webhook',
      pp.event('PAYMENT.CAPTURE.DECLINED', {
        custom_id: `test:${checkoutId}`,
        processor_response: { response_code: '5120' },
        supplementary_data: { related_ids: { order_id: orderId } },
      }),
    )
    const lines = await timeline()
    expect(lines[0].entries).toEqual([expect.objectContaining({ type: 'PAYMENT.CAPTURE.DECLINED', kind: 'failed', amountCents: 5000, declineCode: '5120' })])
    expectNoPayload(lines)
  })

  test('refunded and disputed: the refund’s id and amount; the dispute opened and resolved', async () => {
    const { post, status, timeline, paypalCheckout } = setup()
    const { checkoutId, orderId } = await paypalCheckout()
    await post('/paypal/webhook', pp.approve(orderId))
    const capture = (await status(checkoutId)).paymentRef!
    const { refund, hook } = pp.refundInDashboard(capture, 700)
    await post('/paypal/webhook', hook)
    await post('/paypal/webhook', pp.dispute(capture, 'CREATED'))
    await post('/paypal/webhook', pp.dispute(capture, 'RESOLVED'))
    const lines = await timeline()
    expect(lines[0].entries.map((e) => e.kind)).toEqual(['approved', 'refunded', 'disputed', 'dispute_closed'])
    expect(lines[0].entries[1]).toMatchObject({ type: 'PAYMENT.CAPTURE.REFUNDED', refundId: refund.id, amountCents: 700 })
    expect(lines[0].entries[2]).toMatchObject({ type: 'CUSTOMER.DISPUTE.CREATED', amountCents: 1000, dispute: { id: `PP-D-${capture}`, status: 'OPEN' } })
    expect(lines[0].entries[3]).toMatchObject({ type: 'CUSTOMER.DISPUTE.RESOLVED', dispute: { id: `PP-D-${capture}`, status: 'RESOLVED' } })
    expectNoPayload(lines)
  })

  test('reversed: PayPal took the payment back, its own kind with the ledger’s reason', async () => {
    const { post, status, timeline, paypalCheckout } = setup()
    const { checkoutId, orderId } = await paypalCheckout()
    await post('/paypal/webhook', pp.approve(orderId))
    const capture = (await status(checkoutId)).paymentRef!
    const { refund, hook } = pp.refundInDashboard(capture, 2500, 'PAYMENT.CAPTURE.REVERSED')
    await post('/paypal/webhook', hook)
    expect((await timeline())[0].entries[1]).toMatchObject({ type: 'PAYMENT.CAPTURE.REVERSED', kind: 'reversed', refundId: refund.id, amountCents: 2500, reason: 'Reversed by PayPal' })
  })

  test('a capture tagged for another app is left out', async () => {
    const { post, timeline, paypalCheckout } = setup()
    const { orderId } = await paypalCheckout()
    await post('/paypal/webhook', pp.event('PAYMENT.CAPTURE.DECLINED', { custom_id: 'other:x1', supplementary_data: { related_ids: { order_id: orderId } } }))
    expect((await timeline())[0].entries).toEqual([])
  })
})

describe('reading and keeping', () => {
  test('at most so many checkouts, newest first, and so many entries each, each cut said so', async () => {
    const { t, post, status, read } = setup()
    const first = await t.action(api.shop.buy, { processor: 'stripe', method: 'card' })
    await post('/stripe/webhook', await stripe.expire((await status(first.checkoutId)).processorCheckoutId!))
    vi.setSystemTime(Date.now() + 60_000)
    const second = await t.action(api.shop.buy, { processor: 'stripe', method: 'card' })
    await post('/stripe/webhook', await stripe.pay((await status(second.checkoutId)).processorCheckoutId!))
    const pi = (await status(second.checkoutId)).paymentRef!
    await post('/stripe/webhook', await stripe.dispute(pi, 'created'))
    const capped = await t.run(async (ctx) => await ctx.runQuery(app.components.payments.timeline.forRef, { app: 'test', ref: { type: 'offering', id: 'o1' }, checkouts: 1, entries: 1 }))
    expect(capped.truncated).toBe(true)
    expect(capped.checkouts.map((c) => [c.checkoutId, c.entries.map((e) => e.kind), c.truncated])).toEqual([[second.checkoutId, ['paid'], true]])
    const whole = await read()
    expect(whole.truncated).toBe(false)
    expect(whole.checkouts.map((c) => [c.entries.length, c.truncated])).toEqual([
      [2, false],
      [1, false],
    ])
  })

  test('the nightly cleanup deletes so many timeline rows a run and says there is more', async () => {
    const { t, post, status, timeline } = setup()
    const gone = await t.action(api.shop.buy, { processor: 'stripe', method: 'card', refId: 'gone' })
    const sessionId = (await status(gone.checkoutId)).processorCheckoutId!
    await post('/stripe/webhook', await stripe.expire(sessionId))
    await post('/stripe/webhook', await restripe(await stripe.expire(sessionId), (e) => ({ ...e, id: 'evt_again' })))
    const run = () => t.run(async (ctx) => await ctx.runMutation(app.components.payments.maintenance.cleanup, { now: Date.now() + 365 * DAY, timelineBatch: 1 }))
    expect((await run()).more).toBe(true)
    expect((await timeline({ type: 'offering', id: 'gone' }))[0].entries).toHaveLength(1)
    await run()
    await run()
    expect(await timeline({ type: 'offering', id: 'gone' })).toEqual([])
  })
  test('one thing’s checkouts, newest first, each with its own entries; another thing’s are left out', async () => {
    const { t, post, status, timeline } = setup()
    const first = await t.action(api.shop.buy, { processor: 'stripe', method: 'card' })
    await post('/stripe/webhook', await stripe.expire((await status(first.checkoutId)).processorCheckoutId!))
    vi.setSystemTime(Date.now() + 60_000)
    const second = await t.action(api.shop.buy, { processor: 'stripe', method: 'card' })
    await post('/stripe/webhook', await stripe.pay((await status(second.checkoutId)).processorCheckoutId!))
    const other = await t.action(api.shop.buy, { processor: 'stripe', method: 'card', refId: 'o2' })
    await post('/stripe/webhook', await stripe.pay((await status(other.checkoutId)).processorCheckoutId!))
    const lines = await timeline()
    expect(lines.map((c) => [c.checkoutId, c.entries.map((e) => e.kind)])).toEqual([
      [second.checkoutId, ['paid']],
      [first.checkoutId, ['expired']],
    ])
  })

  test('a checkout given up on goes with its timeline at the nightly cleanup; a paid one keeps it', async () => {
    const { t, post, status, timeline } = setup()
    const gone = await t.action(api.shop.buy, { processor: 'stripe', method: 'card', refId: 'gone' })
    await post('/stripe/webhook', await stripe.expire((await status(gone.checkoutId)).processorCheckoutId!))
    const kept = await t.action(api.shop.buy, { processor: 'stripe', method: 'card', refId: 'kept' })
    await post('/stripe/webhook', await stripe.pay((await status(kept.checkoutId)).processorCheckoutId!))
    await t.run(async (ctx) => await ctx.runMutation(app.components.payments.maintenance.cleanup, { now: Date.now() + 365 * DAY }))
    expect(await timeline({ type: 'offering', id: 'gone' })).toEqual([])
    expect((await timeline({ type: 'offering', id: 'kept' }))[0].entries.map((e) => e.kind)).toEqual(['paid'])
  })
})
