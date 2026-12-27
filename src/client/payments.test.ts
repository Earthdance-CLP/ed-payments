// The client against fake processors: starting checkouts, both webhook routes, the return page,
// refunds, sweep and the nightly comparison, through the host app in src/testing/app.ts.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { app, defined } from '../testing/app.js'
import { fakePaypal, malformedWebhookId, type FakePaypal } from '../testing/fakePaypal.js'
import { fakeStripe, type FakeStripe } from '../testing/fakeStripe.js'
import { stripeEvent } from '../testing/fixtures.js'
import { checkoutReturnToken } from '../react/useCheckoutReturn.js'
import { withParam } from './util.js'

const { api, internal, createTest } = defined
const MIN = 60_000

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

function setup() {
  const t = createTest()
  const pay = app.components.payments
  const status = async (id: string) => (await t.query(api.shop.status, { id }))!
  const calls = (name?: string) => t.query(api.host.calls, {}).then((cs) => cs.filter((c) => !name || c.name === name))
  const post = async (path: string, init: RequestInit) => {
    const res = await t.fetch(path, init)
    return { status: res.status, text: await res.text() }
  }
  const buy = (a: {
    processor: 'stripe' | 'paypal'
    method: 'card' | 'ach' | 'paypal'
    amountCents?: number
    email?: string
    context?: unknown
    expiresAt?: number
    refId?: string
    bankVerification?: 'instant' | 'microdeposits'
  }) => t.action(api.shop.buy, a)
  const issues = () => t.query(api.shop.issues, {})
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms)
  const stripeCheckout = async (o: { method?: 'card' | 'ach'; amountCents?: number; context?: unknown; refId?: string } = {}) => {
    const { checkoutId } = await buy({ processor: 'stripe', method: o.method ?? 'card', amountCents: o.amountCents, context: o.context, refId: o.refId })
    const c = await status(checkoutId)
    return { checkoutId, sessionId: c.processorCheckoutId! }
  }
  const paypalCheckout = async (o: { amountCents?: number; context?: unknown; refId?: string } = {}) => {
    const { checkoutId } = await buy({ processor: 'paypal', method: 'card', amountCents: o.amountCents, context: o.context, refId: o.refId })
    return { checkoutId, orderId: (await status(checkoutId)).processorCheckoutId! }
  }
  return { t, pay, status, calls, post, buy, issues, later, stripeCheckout, paypalCheckout }
}

describe('Stripe checkouts', () => {
  test('start makes a tagged Checkout Session and sends the buyer there', async () => {
    const { buy, status } = setup()
    const { checkoutId, redirectUrl } = await buy({ processor: 'stripe', method: 'card' })
    const c = await status(checkoutId)
    expect(c).toMatchObject({
      status: 'pending',
      app: 'test',
      processor: 'stripe',
      amountCents: 2500,
      returnUrl: 'https://app.example.org/checkout/o1/return',
      cancelUrl: 'https://app.example.org/checkout/o1',
    })
    expect(redirectUrl).toBe(`https://checkout.stripe.com/c/pay/${c.processorCheckoutId}`)
    const call = stripe.calls.find((x) => x.path === '/v1/checkout/sessions')!
    expect(Object.fromEntries(call.params)).toMatchObject({
      'allowed_payment_method_types[0]': 'card',
      client_reference_id: checkoutId,
      'metadata[app]': 'test',
      'payment_intent_data[metadata][checkoutId]': checkoutId,
      success_url: 'https://app.example.org/checkout/o1/return?session_id={CHECKOUT_SESSION_ID}',
      customer_email: 'ana@example.org',
    })
    expect(Number(call.params.get('expires_at'))).toBe(Date.now() / 1000 + 3 * 60 * 60)
  })

  test('the paid webhook records the sale through onPaid, with Stripe’s fee; a duplicate delivery is answered at once', async () => {
    const { t, post, status, calls, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    const hook = await stripe.pay(sessionId, { eventId: 'evt_dup' })
    expect(await post('/stripe/webhook', hook)).toEqual({ status: 200, text: 'handled' })
    expect(await status(checkoutId)).toMatchObject({ status: 'paid', paidCents: 2500, processorFeeCents: 103, paymentRef: expect.stringMatching(/^pi_/) })
    expect(await post('/stripe/webhook', hook)).toEqual({ status: 200, text: 'Already handled' })
    expect(await calls('onPaid')).toHaveLength(1)
    expect(await t.query(api.host.orders, {})).toHaveLength(1)
  })

  test('a bad or stale signature is refused with 400', async () => {
    const { post, stripeCheckout, status } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    const hook = await stripe.pay(sessionId)
    expect((await post('/stripe/webhook', { ...hook, headers: { 'stripe-signature': 't=1,v1=00' } })).status).toBe(400)
    const stale = await stripe.webhook(JSON.parse(hook.body as string), { at: Date.now() - 10 * MIN })
    expect((await post('/stripe/webhook', stale)).status).toBe(400)
    expect((await status(checkoutId)).status).toBe('pending')
  })

  test('a refused delivery is logged and opens one webhook_refused issue, at most one an hour, so a wrong secret never fails silently', async () => {
    const { t, post, stripeCheckout, issues, later } = setup()
    const { sessionId } = await stripeCheckout()
    const forged = { ...(await stripe.pay(sessionId)), headers: { 'stripe-signature': 't=1,v1=00' } }
    expect((await post('/stripe/webhook', forged)).status).toBe(400)
    expect((await post('/stripe/webhook', forged)).status).toBe(400)
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/Stripe webhook refused: bad signature/))
    const refused = (await issues()).filter((i) => i.kind === 'webhook_refused')
    expect(refused).toMatchObject([{ processor: 'stripe', key: 'webhook:stripe', detail: expect.stringMatching(/STRIPE_WEBHOOK_SECRET/) }])
    await t.run(async (ctx) => await ctx.runMutation(app.components.payments.issues.resolve, { id: refused[0].id, now: Date.now() }))
    later(30 * MIN)
    await post('/stripe/webhook', forged)
    expect((await issues()).filter((i) => i.kind === 'webhook_refused')).toHaveLength(1)
    later(31 * MIN)
    await post('/stripe/webhook', forged)
    expect((await issues()).filter((i) => i.kind === 'webhook_refused')).toHaveLength(2)
  })

  test('an event in another API version than the library reads is handled, and noted once at run time', async () => {
    const { post, stripeCheckout } = setup()
    const { sessionId } = await stripeCheckout()
    const event = JSON.parse((await stripe.pay(sessionId)).body as string) as { api_version: string; id: string }
    const old = await stripe.webhook({ ...event, api_version: '2020-08-27' } as unknown as Parameters<typeof stripe.webhook>[0])
    expect(await post('/stripe/webhook', old)).toEqual({ status: 200, text: 'handled' })
    await post('/stripe/webhook', await stripe.webhook({ ...event, id: 'evt_again', api_version: '2020-08-27' } as unknown as Parameters<typeof stripe.webhook>[0]))
    expect(vi.mocked(console.warn).mock.calls.filter(([m]) => typeof m === 'string' && m.includes('API version 2020-08-27'))).toHaveLength(1)
  })

  test('fix c: a session not tagged for this app, or one it doesn’t know, is answered 200 and passed on, never retried', async () => {
    const { post, calls } = setup()
    expect(await post('/stripe/webhook', await stripe.event('checkout.session.completed-foreign'))).toEqual({ status: 200, text: 'foreign' })
    const unknown = await stripe.event('checkout.session.completed', { metadata: { app: 'test', checkoutId: 'gone' }, client_reference_id: 'gone' })
    expect(await post('/stripe/webhook', unknown)).toEqual({ status: 200, text: 'foreign' })
    expect((await calls('unhandledStripe')).map((c) => c.args.type)).toEqual(['checkout.session.completed', 'checkout.session.completed'])
  })

  test('events for objects that aren’t this app’s (an untagged PaymentIntent), or of kinds the library doesn’t know, go to the host’s handler', async () => {
    const { post, calls } = setup()
    expect(await post('/stripe/webhook', await stripe.event('payment_intent.succeeded', { metadata: { bidId: 'b1' } }))).toEqual({ status: 200, text: 'foreign' })
    const other = stripeEvent('payment_intent.succeeded', { metadata: { app: 'test' } })
    other.type = 'customer.created'
    expect(await post('/stripe/webhook', await stripe.webhook(other))).toEqual({ status: 200, text: 'ignored' })
    expect((await calls('unhandledStripe')).map((c) => c.args.type)).toEqual(['payment_intent.succeeded', 'customer.created'])
  })

  test('bank transfer: accepted (processing), then paid; or bounced (failed, onFailed)', async () => {
    const { post, status, calls, stripeCheckout } = setup()
    const a = await stripeCheckout({ method: 'ach' })
    await post('/stripe/webhook', await stripe.pay(a.sessionId))
    expect((await status(a.checkoutId)).status).toBe('processing')
    await post('/stripe/webhook', await stripe.settleBank(a.sessionId, true))
    expect((await status(a.checkoutId)).status).toBe('paid')
    const b = await stripeCheckout({ method: 'ach', refId: 'o2' })
    await post('/stripe/webhook', await stripe.pay(b.sessionId))
    await post('/stripe/webhook', await stripe.settleBank(b.sessionId, false))
    expect(await status(b.checkoutId)).toMatchObject({ status: 'failed', lastError: 'The bank payment failed.' })
    expect((await calls('onFailed'))[0].args).toMatchObject({ checkoutId: b.checkoutId })
  })

  test('callbacks carry what an app would otherwise read back: the amount on processing, the payment and whether it is all refunded on refunded', async () => {
    const { t, post, calls, stripeCheckout } = setup()
    const a = await stripeCheckout({ method: 'ach' })
    await post('/stripe/webhook', await stripe.pay(a.sessionId))
    expect((await calls('onProcessing'))[0].args).toMatchObject({ checkoutId: a.checkoutId, amountCents: 2500 })
    await post('/stripe/webhook', await stripe.settleBank(a.sessionId, true))
    const paymentRef = (await calls('onPaid'))[0].args.paymentRef
    await t.action(api.shop.sendRefund, { refundId: await t.mutation(api.shop.requestRefund, { checkoutId: a.checkoutId, amountCents: 1000, reason: 'Part' }), skipApproval: true })
    await t.action(api.shop.sendRefund, { refundId: await t.mutation(api.shop.requestRefund, { checkoutId: a.checkoutId, reason: 'The rest' }), skipApproval: true })
    expect((await calls('onRefunded')).map((c) => c.args)).toMatchObject([
      { paymentRef, full: false, refundedCents: 1000 },
      { paymentRef, full: true, refundedCents: 2500 },
    ])
  })

  test('an expired session abandons the checkout', async () => {
    const { post, status, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    await post('/stripe/webhook', await stripe.expire(sessionId))
    expect((await status(checkoutId)).status).toBe('abandoned')
  })

  test('the return page settles a paid session before the webhook comes, and again harmlessly', async () => {
    const { t, status, stripeCheckout, post, calls } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    const hook = await stripe.pay(sessionId)
    expect(await t.action(api.shop.back, { processor: 'stripe', token: sessionId })).toEqual({ checkoutId, status: 'paid' })
    expect(await t.action(api.shop.back, { processor: 'stripe', token: sessionId })).toEqual({ checkoutId, status: 'paid' })
    expect(await post('/stripe/webhook', hook)).toEqual({ status: 200, text: 'handled' })
    expect(await calls('onPaid')).toHaveLength(1)
    expect((await status(checkoutId)).status).toBe('paid')
    expect(await t.action(api.shop.back, { processor: 'stripe', token: 'cs_unknown' })).toBeNull()
  })

  test('a thrown error after the signature check answers 500, and the retry is acted on', async () => {
    const { post, status, stripeCheckout, t } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(sessionId))
    const pi = (await status(checkoutId)).paymentRef!
    const { charge } = await stripe.refundInDashboard(pi, 500)
    stripe.refuse((c) => (c.path === '/v1/refunds' ? Response.json({ error: { message: 'down' } }, { status: 500 }) : undefined))
    expect((await post('/stripe/webhook', charge)).status).toBe(500)
    stripe.refuse()
    expect(await post('/stripe/webhook', charge)).toEqual({ status: 200, text: 'handled' })
    expect((await status(checkoutId)).refundedCents).toBe(500)
    expect(await t.query(api.shop.refundsFor, { checkoutId })).toMatchObject([{ origin: 'external', amountCents: 500, status: 'sent' }])
  })

  test('a processor failure at start closes the row and tells the buyer plainly', async () => {
    const { buy, t } = setup()
    stripe.refuse(() => Response.json({ error: { message: 'Invalid API key' } }, { status: 401 }))
    await expect(buy({ processor: 'stripe', method: 'card' })).rejects.toThrow(/Stripe couldn’t start the payment/)
    const rows = await t.run(async (ctx) => await ctx.runQuery(app.components.payments.checkouts.list, { paginationOpts: { numItems: 10, cursor: null } }))
    expect(rows.page).toMatchObject([{ status: 'failed', lastError: 'Invalid API key' }])
  })

  test('refused combinations and the rate limit', async () => {
    const { buy } = setup()
    await expect(buy({ processor: 'stripe', method: 'paypal' })).rejects.toThrow(/doesn’t take paypal/)
    await expect(buy({ processor: 'paypal', method: 'ach' })).rejects.toThrow(/doesn’t take ach/)
    for (let i = 0; i < 3; i++) await buy({ processor: 'stripe', method: 'card', email: 'eve@example.org', refId: `o${i}` })
    await expect(buy({ processor: 'stripe', method: 'card', email: 'eve@example.org', refId: 'o3' })).rejects.toThrow(/Too many tries/)
  })
})

describe('Stripe refunds and disputes', () => {
  test('partial refunds up to the remaining amount; the refund webhook doesn’t count it twice; approval unless skipped', async () => {
    const { t, post, status, calls, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(sessionId))
    const r1 = await t.mutation(api.shop.requestRefund, { checkoutId, amountCents: 1000, reason: 'Chipped' })
    await expect(t.action(api.shop.sendRefund, { refundId: r1 })).rejects.toThrow(/needs approving/)
    await t.mutation(api.shop.approveRefund, { refundId: r1 })
    expect(await t.action(api.shop.sendRefund, { refundId: r1 })).toBe('sent')
    const sent = stripe.refunds()[0]
    expect(sent).toMatchObject({ amount: 1000, metadata: { app: 'test', refundId: r1 } })
    expect(stripe.calls.find((c) => c.method === 'POST' && c.path === '/v1/refunds')).toBeTruthy()
    expect(await post('/stripe/webhook', await stripe.event('refund.created', { ...sent }))).toEqual({ status: 200, text: 'handled' })
    expect((await status(checkoutId)).refundedCents).toBe(1000)
    await expect(t.mutation(api.shop.requestRefund, { checkoutId, amountCents: 1501, reason: 'x' })).rejects.toThrow(/Only \$15.00 is left/)
    const r2 = await t.mutation(api.shop.requestRefund, { checkoutId, reason: 'The rest' })
    expect(await t.action(api.shop.sendRefund, { refundId: r2, skipApproval: true })).toBe('sent')
    expect(await t.action(api.shop.sendRefund, { refundId: r2, skipApproval: true })).toBe('sent')
    expect(stripe.refunds()).toHaveLength(2)
    expect((await status(checkoutId)).refundedCents).toBe(2500)
    expect((await calls('onRefunded')).map((c) => c.args.refundedCents)).toEqual([1000, 2500])
  })

  test('a refund made in the dashboard arrives by webhook and is recorded once, whichever event comes', async () => {
    const { t, post, status, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(sessionId))
    const { created, charge } = await stripe.refundInDashboard((await status(checkoutId)).paymentRef!, 700)
    await post('/stripe/webhook', charge)
    await post('/stripe/webhook', created)
    expect((await status(checkoutId)).refundedCents).toBe(700)
    expect(await t.query(api.shop.refundsFor, { checkoutId })).toMatchObject([{ origin: 'external', amountCents: 700 }])
  })

  test('a refund that comes back pending is finished by sweep', async () => {
    const { t, post, status, later, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(sessionId))
    stripe.refundsCome('pending')
    const r = await t.mutation(api.shop.requestRefund, { checkoutId, reason: 'x' })
    expect(await t.action(api.shop.sendRefund, { refundId: r, skipApproval: true })).toBe('sending')
    stripe.refunds()[0].status = 'succeeded'
    later(11 * MIN)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await status(checkoutId)).refundedCents).toBe(2500)
  })

  test('a refund Stripe refused is sent again as a new attempt with a new key, and only that one counts', async () => {
    const { t, post, status, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(sessionId))
    stripe.refundsCome('failed')
    const r = await t.mutation(api.shop.requestRefund, { checkoutId, reason: 'x' })
    expect(await t.action(api.shop.sendRefund, { refundId: r, skipApproval: true })).toBe('failed')
    stripe.refundsCome('succeeded')
    expect(await t.action(api.shop.sendRefund, { refundId: r, skipApproval: true })).toBe('sent')
    expect(stripe.refunds().map((x) => x.status)).toEqual(['failed', 'succeeded'])
    const keys = stripe.calls.filter((c) => c.method === 'POST' && c.path === '/v1/refunds').length
    expect(keys).toBe(2)
    expect((await status(checkoutId)).refundedCents).toBe(2500)
  })

  test('a refund whose send got no answer stays sending; sweep sends it again under the same key, so it is made once', async () => {
    const { t, post, status, later, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(sessionId))
    const r = await t.mutation(api.shop.requestRefund, { checkoutId, reason: 'x' })
    // Stripe makes the refund, but the answer is lost on the way back.
    stripe.refuse((c) => (c.method === 'POST' && c.path === '/v1/refunds' ? Response.json({ error: { message: 'Gateway timeout' } }, { status: 504 }) : undefined))
    expect(await t.action(api.shop.sendRefund, { refundId: r, skipApproval: true })).toBe('sending')
    stripe.refuse()
    later(11 * MIN)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await t.query(api.shop.refundsFor, { checkoutId }))[0]).toMatchObject({ status: 'sent' })
    expect(stripe.refunds()).toHaveLength(1)
    expect((await status(checkoutId)).refundedCents).toBe(2500)
  })

  test('a dispute is recorded, the host told, and closed', async () => {
    const { post, status, issues, calls, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(sessionId))
    const pi = (await status(checkoutId)).paymentRef!
    await post('/stripe/webhook', await stripe.dispute(pi, 'created'))
    expect((await status(checkoutId)).disputed).toBe(true)
    expect((await issues()).map((i) => i.kind)).toEqual(['dispute'])
    await post('/stripe/webhook', await stripe.dispute(pi, 'closed', 'won'))
    expect((await calls('onDispute')).map((c) => [c.args.status, c.args.outcome])).toEqual([
      ['opened', null],
      ['closed', 'won'],
    ])
  })
})

describe('PayPal checkouts', () => {
  test('start makes an order with experience_context, tagged <app>:<id>, and sends the buyer to the payer-action link', async () => {
    const { buy, status } = setup()
    const { checkoutId, redirectUrl } = await buy({ processor: 'paypal', method: 'card', amountCents: 2529 })
    const c = await status(checkoutId)
    expect(redirectUrl).toBe(`https://www.sandbox.paypal.com/checkoutnow?token=${c.processorCheckoutId}`)
    const created = pp.calls.find((x) => x.path === '/v2/checkout/orders')!.body as Record<string, unknown>
    expect(created).toMatchObject({
      intent: 'CAPTURE',
      purchase_units: [{ custom_id: `test:${checkoutId}`, amount: { currency_code: 'USD', value: '25.29' } }],
      payment_source: { paypal: { experience_context: { return_url: 'https://app.example.org/checkout/o1/return', cancel_url: 'https://app.example.org/checkout/o1', brand_name: 'Test shop' } } },
    })
  })

  test('fix a: the buyer approves and closes the tab; the approval webhook captures and records the sale', async () => {
    const { post, status, calls, paypalCheckout } = setup()
    const { checkoutId, orderId } = await paypalCheckout()
    expect(await post('/paypal/webhook', pp.approve(orderId))).toEqual({ status: 200, text: 'handled' })
    expect(await status(checkoutId)).toMatchObject({ status: 'paid', paidCents: 2500, processorFeeCents: 103, paymentRef: expect.stringMatching(/^FAKECAP/) })
    expect(await calls('onPaid')).toHaveLength(1)
    expect(await post('/paypal/webhook', pp.captureEvent(orderId))).toEqual({ status: 200, text: 'handled' })
    expect(await calls('onPaid')).toHaveLength(1)
  })

  test('fix a, second half: no webhook at all; sweep captures an approved order after five minutes', async () => {
    const { t, status, later, paypalCheckout } = setup()
    const { checkoutId, orderId } = await paypalCheckout()
    pp.approve(orderId)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await status(checkoutId)).status).toBe('pending')
    later(6 * MIN)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await status(checkoutId)).status).toBe('paid')
  })

  test('fix b: reloading the return page, or a capture that already happened, settles instead of failing', async () => {
    const { t, post, status, calls, paypalCheckout } = setup()
    const a = await paypalCheckout()
    pp.approve(a.orderId)
    expect(await t.action(api.shop.back, { processor: 'paypal', token: a.orderId })).toEqual({ checkoutId: a.checkoutId, status: 'paid' })
    expect(await t.action(api.shop.back, { processor: 'paypal', token: a.orderId })).toEqual({ checkoutId: a.checkoutId, status: 'paid' })
    // Captured at PayPal (by an earlier attempt that died before recording it); the late approval webhook gets ORDER_ALREADY_CAPTURED.
    const b = await paypalCheckout({ refId: 'o2' })
    const stale = pp.approve(b.orderId)
    await pp.fetch(`https://api-m.sandbox.paypal.com/v2/checkout/orders/${b.orderId}/capture`, { method: 'POST' })
    expect(await post('/paypal/webhook', stale)).toEqual({ status: 200, text: 'handled' })
    expect((await status(b.checkoutId)).status).toBe('paid')
    expect(await calls('onPaid')).toHaveLength(2)
  })

  test('fix c: a capture tagged for another app, or with no tag for an order nobody knows, is answered 200', async () => {
    const { post } = setup()
    expect(await post('/paypal/webhook', pp.event('PAYMENT.CAPTURE.COMPLETED-foreign'))).toEqual({ status: 200, text: 'foreign' })
    expect(await post('/paypal/webhook', pp.event('PAYMENT.CAPTURE.COMPLETED', { custom_id: undefined }))).toEqual({ status: 200, text: 'foreign' })
    expect(await post('/paypal/webhook', pp.event('CUSTOMER.DISPUTE.CREATED'))).toEqual({ status: 200, text: 'foreign' })
  })

  test('a forged webhook is refused; a duplicate is answered at once', async () => {
    const { post, paypalCheckout } = setup()
    const { orderId } = await paypalCheckout()
    expect((await post('/paypal/webhook', pp.event('CHECKOUT.ORDER.APPROVED', {}, 'WH-X', { valid: false }))).status).toBe(400)
    const hook = pp.approve(orderId, { eventId: 'WH-ONCE' })
    expect((await post('/paypal/webhook', hook)).text).toBe('handled')
    expect((await post('/paypal/webhook', hook)).text).toBe('Already handled')
  })

  test('PayPal verifies the event as delivered: a body changed after signing, or another webhook id, is refused and raises a webhook_refused issue', async () => {
    const { post, paypalCheckout, issues, status } = setup()
    const { checkoutId, orderId } = await paypalCheckout()
    const hook = pp.approve(orderId)
    const changed = { ...hook, body: (hook.body as string).replace(orderId, 'FAKEORDER-OTHER') }
    expect((await post('/paypal/webhook', changed)).status).toBe(400)
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/PayPal webhook refused: bad signature/))
    expect((await issues()).filter((i) => i.kind === 'webhook_refused')).toMatchObject([{ processor: 'paypal', key: 'webhook:paypal', detail: expect.stringMatching(/PAYPAL_WEBHOOK_ID/) }])
    const other = fakePaypal({ webhookId: 'WHANOTHER' })
    vi.stubGlobal('fetch', fakeStripe({ fallback: other.fetch }).fetch)
    const elsewhere = await paypalCheckout({ refId: 'other' })
    expect((await post('/paypal/webhook', other.approve(elsewhere.orderId))).status).toBe(400)
    vi.stubGlobal('fetch', stripe.fetch)
    expect(await post('/paypal/webhook', hook)).toEqual({ status: 200, text: 'handled' })
    expect((await status(checkoutId)).status).toBe('paid')
  })

  test('PayPal’s transmission time may be up to 3 days old (its retries), not older', async () => {
    const { post, paypalCheckout, issues } = setup()
    const a = await paypalCheckout({ refId: 'a' })
    const b = await paypalCheckout({ refId: 'b' })
    expect(await post('/paypal/webhook', pp.approve(a.orderId, { at: Date.now() - 2 * 24 * 60 * MIN }))).toEqual({ status: 200, text: 'handled' })
    expect(await post('/paypal/webhook', pp.approve(b.orderId, { at: Date.now() - 4 * 24 * 60 * MIN }))).toEqual({ status: 400, text: 'Stale or missing transmission time' })
    expect((await issues()).filter((i) => i.kind === 'webhook_refused')).toMatchObject([{ processor: 'paypal', detail: expect.stringMatching(/transmission time/) }])
  })

  test('a PAYPAL_WEBHOOK_ID PayPal won’t even check (its 400, a typo) refuses the delivery and raises a webhook_refused issue; PayPal down answers 500', async () => {
    const { post, paypalCheckout, issues } = setup()
    const { orderId } = await paypalCheckout()
    const hook = pp.approve(orderId)
    const verify = '/v1/notifications/verify-webhook-signature'
    pp.refuse((c) => (c.path === verify ? Response.json({ name: 'INTERNAL_SERVICE_ERROR', message: 'An internal service error occurred.' }, { status: 503 }) : undefined))
    expect((await post('/paypal/webhook', hook)).status).toBe(500)
    expect((await issues()).filter((i) => i.kind === 'webhook_refused')).toEqual([])
    pp.refuse((c) => (c.path === verify ? malformedWebhookId('WH-TYPO') : undefined))
    expect(await post('/paypal/webhook', hook)).toEqual({ status: 400, text: 'PayPal won’t check the signature' })
    expect((await issues()).filter((i) => i.kind === 'webhook_refused')).toMatchObject([{ processor: 'paypal', detail: expect.stringMatching(/webhook_id.*PAYPAL_WEBHOOK_ID/s) }])
    pp.refuse()
    expect(await post('/paypal/webhook', hook)).toEqual({ status: 200, text: 'handled' })
  })

  test('an order approved after its checkout was given up is not captured', async () => {
    const { post, status, later, t, paypalCheckout, calls } = setup()
    const { checkoutId, orderId } = await paypalCheckout()
    later(3 * 60 * MIN + MIN)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await status(checkoutId)).status).toBe('abandoned')
    expect(await post('/paypal/webhook', pp.approve(orderId))).toEqual({ status: 200, text: 'handled' })
    expect(await t.action(api.shop.back, { processor: 'paypal', token: orderId })).toEqual({ checkoutId, status: 'abandoned' })
    expect(pp.order(orderId).status).toBe('APPROVED')
    expect(await calls('onPaid')).toEqual([])
  })

  test('a PayPal token that stopped working is replaced once and the call retried', async () => {
    const { buy, t } = setup()
    await buy({ processor: 'paypal', method: 'card' })
    let refused = false
    pp.refuse((c) => {
      if (refused || c.path !== '/v2/checkout/orders') return undefined
      refused = true
      return Response.json({ error: 'invalid_token' }, { status: 401 })
    })
    await buy({ processor: 'paypal', method: 'card', email: 'ben@example.org' })
    expect(pp.tokens).toBe(2)
    expect(await t.query(api.shop.openRefunds, {})).toEqual([])
  })

  test('a declined capture fails the checkout and tells the host', async () => {
    const { post, status, calls, paypalCheckout } = setup()
    pp.capturesCome('DECLINED')
    const { checkoutId, orderId } = await paypalCheckout()
    await post('/paypal/webhook', pp.approve(orderId))
    expect((await status(checkoutId)).status).toBe('failed')
    expect(await calls('onFailed')).toHaveLength(1)
  })

  test('onPaid refusing (sold out mid-checkout): refund_needed, refund waiting, buyer told on the return page', async () => {
    const { t, post, status, calls, paypalCheckout } = setup()
    const { checkoutId, orderId } = await paypalCheckout({ context: { paid: { refuse: 'Sold out' } } })
    await post('/paypal/webhook', pp.approve(orderId))
    expect(await t.action(api.shop.back, { processor: 'paypal', token: orderId })).toEqual({ checkoutId, status: 'refund_needed' })
    expect(await t.query(api.shop.openRefunds, {})).toMatchObject([{ checkoutId, origin: 'needed', amountCents: 2500 }])
    expect((await calls('onRefundNeeded'))[0].args).toMatchObject({ reason: 'Sold out' })
    const [refund] = await t.query(api.shop.openRefunds, {})
    expect(await t.action(api.shop.sendRefund, { refundId: refund.id, skipApproval: true })).toBe('sent')
    expect(pp.refunds()[0]).toMatchObject({ custom_id: `test:${refund.id}`, amount: { value: '25.00' } })
    expect((await status(checkoutId)).refundedCents).toBe(2500)
  })

  test('refunds: partial through the app, one in the dashboard; each counted once', async () => {
    const { t, post, status, paypalCheckout } = setup()
    const { checkoutId, orderId } = await paypalCheckout()
    await post('/paypal/webhook', pp.approve(orderId))
    const r = await t.mutation(api.shop.requestRefund, { checkoutId, amountCents: 1000, reason: 'x' })
    await t.action(api.shop.sendRefund, { refundId: r, skipApproval: true })
    const mine = pp.refunds()[0]
    const { captureId: _c, ...resource } = mine
    await post('/paypal/webhook', pp.event('PAYMENT.CAPTURE.REFUNDED', { ...resource }))
    expect((await status(checkoutId)).refundedCents).toBe(1000)
    const { hook } = pp.refundInDashboard((await status(checkoutId)).paymentRef!, 500)
    await post('/paypal/webhook', hook)
    await post('/paypal/webhook', hook)
    expect((await status(checkoutId)).refundedCents).toBe(1500)
    expect((await t.query(api.shop.refundsFor, { checkoutId })).map((x) => x.origin).sort()).toEqual(['external', 'requested'])
  })

  test('a dispute through PayPal', async () => {
    const { post, status, issues, paypalCheckout } = setup()
    const { checkoutId, orderId } = await paypalCheckout()
    await post('/paypal/webhook', pp.approve(orderId))
    const capture = (await status(checkoutId)).paymentRef!
    expect((await post('/paypal/webhook', pp.dispute(capture, 'CREATED'))).text).toBe('handled')
    expect((await status(checkoutId)).disputed).toBe(true)
    expect((await issues()).find((i) => i.kind === 'dispute')?.detail).toMatch(/^The buyer disputed A bowl for \$10.00 \(MERCHANDISE_OR_SERVICE_NOT_RECEIVED\)\.$/)
  })

  test('the PayPal token is fetched once, cached encrypted, and reused', async () => {
    const { t, paypalCheckout } = setup()
    await paypalCheckout()
    await paypalCheckout()
    expect(pp.tokens).toBe(1)
    const saved = await t.run(async (ctx) => await ctx.runQuery(app.components.payments.settings.paypalToken, {}))
    expect(saved?.sealed).not.toContain('A21-fake')
  })
})

describe('embedded checkouts (shown on the app’s own page)', () => {
  test('Stripe: an embedded_page session with a return_url; the browser gets its client secret, and it settles like any other', async () => {
    const { t, post, status, calls } = setup()
    const started = await t.action(api.shop.buyEmbedded, { processor: 'stripe', method: 'card' })
    const c = await status(started.checkoutId)
    expect(started.embedded).toEqual({ processor: 'stripe', clientSecret: `${c.processorCheckoutId}_secret_fake` })
    expect(started).not.toHaveProperty('redirectUrl')
    const params = Object.fromEntries(stripe.calls.find((x) => x.path === '/v1/checkout/sessions')!.params)
    expect(params).toMatchObject({ ui_mode: 'embedded_page', return_url: 'https://app.example.org/checkout/o1/return?session_id={CHECKOUT_SESSION_ID}', client_reference_id: started.checkoutId })
    expect(params).not.toHaveProperty('success_url')
    expect(params).not.toHaveProperty('cancel_url')
    const hook = await stripe.pay(c.processorCheckoutId!)
    expect(await t.action(api.shop.back, { processor: 'stripe', token: c.processorCheckoutId! })).toEqual({ checkoutId: started.checkoutId, status: 'paid' })
    expect(await post('/stripe/webhook', hook)).toEqual({ status: 200, text: 'handled' })
    expect(await calls('onPaid')).toHaveLength(1)
  })

  test('PayPal: an order with no payment_source; the buttons get its id, the client id and where to go once paid', async () => {
    const { t, status } = setup()
    const started = await t.action(api.shop.buyEmbedded, { processor: 'paypal', method: 'card' })
    const created = pp.calls.find((x) => x.path === '/v2/checkout/orders')!.body as Record<string, unknown>
    expect(created).not.toHaveProperty('payment_source')
    expect(created).toMatchObject({ purchase_units: [{ custom_id: `test:${started.checkoutId}` }], application_context: { shipping_preference: 'NO_SHIPPING', brand_name: 'Test shop' } })
    const orderId = (await status(started.checkoutId)).processorCheckoutId!
    expect(started.embedded).toEqual({ processor: 'paypal', orderId, clientId: expect.any(String), returnUrl: `https://app.example.org/checkout/o1/return?token=${orderId}` })
  })

  test('PayPal: paid with PayPal’s own button, it is recorded and reported as paypal, not the card the checkout was started for', async () => {
    const { t, post, status, calls } = setup()
    const byReturn = await t.action(api.shop.buyEmbedded, { processor: 'paypal', method: 'card' })
    if (byReturn.embedded.processor !== 'paypal') throw new Error('expected PayPal')
    pp.approve(byReturn.embedded.orderId)
    expect(await t.action(api.shop.back, { processor: 'paypal', token: byReturn.embedded.orderId })).toMatchObject({ status: 'paid' })
    expect(await status(byReturn.checkoutId)).toMatchObject({ method: 'paypal' })
    const byWebhook = await t.action(api.shop.buyEmbedded, { processor: 'paypal', method: 'card', email: 'bo@example.org', refId: 'o2' })
    if (byWebhook.embedded.processor !== 'paypal') throw new Error('expected PayPal')
    await post('/paypal/webhook', pp.approve(byWebhook.embedded.orderId))
    expect(await status(byWebhook.checkoutId)).toMatchObject({ status: 'paid', method: 'paypal' })
    expect((await calls('onPaid')).map((c) => c.args.method)).toEqual(['paypal', 'paypal'])
    const byCard = await t.action(api.shop.buyEmbedded, { processor: 'paypal', method: 'card', email: 'cy@example.org', refId: 'o3' })
    if (byCard.embedded.processor !== 'paypal') throw new Error('expected PayPal')
    pp.approve(byCard.embedded.orderId, { with: 'card' })
    await t.action(api.shop.back, { processor: 'paypal', token: byCard.embedded.orderId })
    expect(await status(byCard.checkoutId)).toMatchObject({ status: 'paid', method: 'card' })
  })

  test('PayPal: the buttons’ approval captures through completeReturn; a declined card leaves it open for another try, the webhook answering 200', async () => {
    const { t, post, status, calls } = setup()
    const started = await t.action(api.shop.buyEmbedded, { processor: 'paypal', method: 'card' })
    if (started.embedded.processor !== 'paypal') throw new Error('expected PayPal')
    const { orderId } = started.embedded
    const approved = pp.approve(orderId)
    pp.declineNextCapture()
    expect(await t.action(api.shop.back, { processor: 'paypal', token: orderId })).toEqual({ checkoutId: started.checkoutId, status: 'pending', declined: true })
    expect(await post('/paypal/webhook', approved)).toEqual({ status: 200, text: 'handled' })
    expect((await status(started.checkoutId)).status).toBe('pending')
    expect(await calls('onFailed')).toHaveLength(0)
    // The buyer chooses another card on the buttons and approves again.
    pp.approve(orderId)
    expect(await t.action(api.shop.back, { processor: 'paypal', token: orderId })).toEqual({ checkoutId: started.checkoutId, status: 'paid' })
    expect(await calls('onPaid')).toHaveLength(1)
  })

  test('cancel (Edit): the Stripe session is expired at Stripe, the checkout abandoned, and the buyer’s start given back once', async () => {
    const { t, status } = setup()
    const start = (refId: string) => t.action(api.shop.buyEmbedded, { processor: 'stripe', method: 'card', email: 'eve@example.org', refId })
    const first = await start('o1')
    await start('o2')
    await start('o3')
    await expect(start('o4')).rejects.toThrow(/Too many tries/)

    expect(await t.action(api.payments.cancelCheckout, { checkoutId: first.checkoutId })).toEqual({ status: 'abandoned' })
    const c = await status(first.checkoutId)
    expect(c.status).toBe('abandoned')
    expect(stripe.calls.some((x) => x.path === `/v1/checkout/sessions/${c.processorCheckoutId}/expire`)).toBe(true)
    // Closing it again changes nothing and gives nothing more back.
    expect(await t.action(api.payments.cancelCheckout, { checkoutId: first.checkoutId })).toEqual({ status: 'abandoned' })
    await start('o5')
    await expect(start('o6')).rejects.toThrow(/Too many tries/)
  })

  test('cancel (Edit): a PayPal order is abandoned, and approving it afterwards captures nothing', async () => {
    const { t, status, calls } = setup()
    const started = await t.action(api.shop.buyEmbedded, { processor: 'paypal', method: 'card' })
    if (started.embedded.processor !== 'paypal') throw new Error('expected PayPal')
    expect(await t.action(api.payments.cancelCheckout, { checkoutId: started.checkoutId })).toEqual({ status: 'abandoned' })
    pp.approve(started.embedded.orderId)
    await t.action(api.shop.back, { processor: 'paypal', token: started.embedded.orderId })
    expect(pp.calls.filter((x) => x.path.endsWith('/capture'))).toHaveLength(0)
    expect((await status(started.checkoutId)).status).toBe('abandoned')
    expect(await calls('onPaid')).toHaveLength(0)
  })

  test('cancel: a Stripe checkout paid in the meantime is settled as paid, not abandoned; an id that isn’t a checkout is not ours', async () => {
    const { t, calls } = setup()
    const started = await t.action(api.shop.buyEmbedded, { processor: 'stripe', method: 'card' })
    const c = (await t.query(api.shop.status, { id: started.checkoutId }))!
    await stripe.pay(c.processorCheckoutId!)
    expect(await t.action(api.payments.cancelCheckout, { checkoutId: started.checkoutId })).toEqual({ status: 'paid' })
    expect(await calls('onPaid')).toHaveLength(1)
    expect(await t.action(api.payments.cancelCheckout, { checkoutId: 'nope' })).toBeNull()
  })

  test('PayPal: an approved order declined and left past its time is abandoned by sweep', async () => {
    const { t, status, later } = setup()
    const started = await t.action(api.shop.buyEmbedded, { processor: 'paypal', method: 'card', expiresAt: Date.now() + 30 * MIN })
    if (started.embedded.processor !== 'paypal') throw new Error('expected PayPal')
    pp.approve(started.embedded.orderId)
    later(10 * MIN)
    pp.declineNextCapture()
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await status(started.checkoutId)).status).toBe('pending')
    later(30 * MIN)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await status(started.checkoutId)).status).toBe('abandoned')
  })

  test('PayPal: after a decline nothing but the buyer captures, so a card that would go through later is never charged behind their back', async () => {
    const { t, post, status, calls, later } = setup()
    const started = await t.action(api.shop.buyEmbedded, { processor: 'paypal', method: 'card', expiresAt: Date.now() + 60 * MIN })
    if (started.embedded.processor !== 'paypal') throw new Error('expected PayPal')
    const { orderId } = started.embedded
    const approved = pp.approve(orderId)
    pp.declineNextCapture()
    expect(await t.action(api.shop.back, { processor: 'paypal', token: orderId })).toMatchObject({ declined: true })
    // The buyer gives up (Edit, another way to pay). The card would now go through, but neither the webhook nor the sweep captures it.
    const captures = () => pp.calls.filter((x) => x.path.endsWith('/capture')).length
    const before = captures()
    expect(await post('/paypal/webhook', approved)).toEqual({ status: 200, text: 'handled' })
    later(10 * MIN)
    await t.action(internal.paymentsWorker.sweep, {})
    expect(captures()).toBe(before)
    expect((await status(started.checkoutId)).status).toBe('pending')
    later(60 * MIN)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await status(started.checkoutId)).status).toBe('abandoned')
    expect(captures()).toBe(before)
    expect(await calls('onPaid')).toHaveLength(0)
  })

  test('sweep: an expired approved order whose capture keeps failing (not a decline) is abandoned, not retried for ever', async () => {
    const { t, status, later, paypalCheckout } = setup()
    const { checkoutId, orderId } = await paypalCheckout()
    pp.approve(orderId)
    pp.refuse((call) =>
      call.path.endsWith('/capture') ? Response.json({ name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'MAX_NUMBER_OF_PAYMENT_ATTEMPTS_EXCEEDED' }] }, { status: 422 }) : undefined,
    )
    later(10 * MIN)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await status(checkoutId)).status).toBe('pending')
    later(3 * 60 * MIN)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await status(checkoutId)).status).toBe('abandoned')
  })
})

describe('on-page payments (made at the payer’s press on the app’s own form)', () => {
  const onPage = (
    t: ReturnType<typeof setup>['t'],
    a: {
      processor: 'stripe' | 'paypal'
      method: 'card' | 'ach' | 'paypal'
      amountCents?: number
      replaces?: string
      refId?: string
      purpose?: string
      email?: string
      expiresAt?: number
      name?: string
      description?: string
      context?: { buyer?: string; paid?: { refuse: string } }
      returnPath?: string
      limitKey?: string
      refPrefix?: string
    },
  ) => t.action(api.shop.buyOnPage, a)
  const intentsMade = () => stripe.calls.filter((x) => x.method === 'POST' && x.path === '/v1/payment_intents')

  test('Stripe: a PaymentIntent for the chosen method, no session; the browser gets its client secret, and its webhook settles it', async () => {
    const { t, post, status, calls } = setup()
    const started = await onPage(t, { processor: 'stripe', method: 'card' })
    const c = await status(started.checkoutId)
    expect(c).toMatchObject({ status: 'pending', kind: 'onPage', processor: 'stripe', method: 'card', amountCents: 2500 })
    expect(started).toEqual({
      checkoutId: started.checkoutId,
      onPage: { processor: 'stripe', clientSecret: expect.stringMatching(new RegExp(`^${c.processorCheckoutId}_secret_`)), returnUrl: 'https://app.example.org/checkout/o1/return' },
      reused: false,
    })
    expect(stripe.calls.some((x) => x.path === '/v1/checkout/sessions')).toBe(false)
    const params = Object.fromEntries(intentsMade()[0].params)
    expect(params).toMatchObject({ amount: '2500', currency: 'usd', 'metadata[app]': 'test', 'metadata[checkoutId]': started.checkoutId, 'allowed_payment_method_types[0]': 'card' })
    expect(params).not.toHaveProperty('allowed_payment_method_types[1]')
    expect(params).not.toHaveProperty('customer')
    expect(params).not.toHaveProperty('setup_future_usage')
    expect(params).not.toHaveProperty('confirm')
    const hook = await stripe.confirm(c.processorCheckoutId!)
    expect(await t.action(api.shop.back, { processor: 'stripe', token: c.processorCheckoutId! })).toEqual({ checkoutId: started.checkoutId, status: 'paid' })
    expect(await post('/stripe/webhook', hook)).toEqual({ status: 200, text: 'handled' })
    expect(await calls('onPaid')).toHaveLength(1)
    expect(await status(started.checkoutId)).toMatchObject({ status: 'paid', paidCents: 2500, paymentRef: c.processorCheckoutId })
  })

  test('Stripe: the return page the Payment Element sends the payer to (?payment_intent=, after 3-D Secure) finds the on-page checkout and settles it before the webhook', async () => {
    const { t, status, calls } = setup()
    const started = await onPage(t, { processor: 'stripe', method: 'card' })
    if (started.onPage.processor !== 'stripe') throw new Error('expected Stripe')
    const pi = (await status(started.checkoutId)).processorCheckoutId!
    await stripe.confirm(pi, 'auth')
    const back = (redirectStatus: string) => {
      const url = new URL(withParam(withParam(withParam(started.onPage.returnUrl, 'payment_intent', pi), 'payment_intent_client_secret', `${pi}_secret_x`), 'redirect_status', redirectStatus))
      const token = checkoutReturnToken(url.search)
      if (!token) throw new Error('no return token')
      return t.action(api.shop.back, token)
    }
    expect(await back('failed')).toEqual({ checkoutId: started.checkoutId, status: 'pending' })
    await stripe.confirm(pi, 'ok')
    expect(await back('succeeded')).toEqual({ checkoutId: started.checkoutId, status: 'paid' })
    expect(await calls('onPaid')).toHaveLength(1)
  })

  test('Stripe bank account: only us_bank_account, verified at once; processing, then paid', async () => {
    const { t, post, status, calls } = setup()
    const started = await onPage(t, { processor: 'stripe', method: 'ach' })
    const params = Object.fromEntries(intentsMade()[0].params)
    expect(params).toMatchObject({ 'allowed_payment_method_types[0]': 'us_bank_account', 'payment_method_options[us_bank_account][verification_method]': 'instant' })
    const pi = (await status(started.checkoutId)).processorCheckoutId!
    expect(await post('/stripe/webhook', await stripe.confirm(pi, 'bank'))).toEqual({ status: 200, text: 'handled' })
    expect((await status(started.checkoutId)).status).toBe('processing')
    await post('/stripe/webhook', await stripe.settleBank(pi, true))
    expect((await status(started.checkoutId)).status).toBe('paid')
    expect(await calls('onPaid')).toHaveLength(1)
  })

  test('Stripe: a declined card leaves it open; the next press with the same amount and method gets the same PaymentIntent and counts no start', async () => {
    const { t, post, status, calls } = setup()
    const first = await onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org' })
    const pi = (await status(first.checkoutId)).processorCheckoutId!
    expect(await post('/stripe/webhook', await stripe.confirm(pi, 'decline'))).toEqual({ status: 200, text: 'handled' })
    expect((await status(first.checkoutId)).status).toBe('pending')
    expect(await calls('onFailed')).toHaveLength(0)
    for (let i = 0; i < 4; i++) expect(await onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org', replaces: first.checkoutId })).toEqual({ ...first, reused: true })
    expect(intentsMade()).toHaveLength(1)
    await post('/stripe/webhook', await stripe.confirm(pi, 'ok'))
    expect((await status(first.checkoutId)).status).toBe('paid')
    expect(await calls('onPaid')).toHaveLength(1)
    // The payer's own starts were never used up by the presses.
    await onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org', refId: 'o2' })
    await onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org', refId: 'o3' })
  })

  test('Stripe: a changed amount or method closes the last press’s payment (canceled at Stripe, its start given back) and starts afresh', async () => {
    const { t, status, calls } = setup()
    const first = await onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org' })
    const firstPi = (await status(first.checkoutId)).processorCheckoutId!
    const second = await onPage(t, { processor: 'stripe', method: 'card', amountCents: 3000, email: 'eve@example.org', replaces: first.checkoutId })
    expect(second.reused).toBe(false)
    expect(second.checkoutId).not.toBe(first.checkoutId)
    expect(await status(first.checkoutId)).toMatchObject({ status: 'abandoned' })
    expect(stripe.calls.some((x) => x.path === `/v1/payment_intents/${firstPi}/cancel`)).toBe(true)
    expect(await status(second.checkoutId)).toMatchObject({ status: 'pending', amountCents: 3000 })
    const third = await onPage(t, { processor: 'stripe', method: 'ach', amountCents: 3000, email: 'eve@example.org', replaces: second.checkoutId })
    expect(third.reused).toBe(false)
    expect((await status(second.checkoutId)).status).toBe('abandoned')
    // Each closed press gave its start back: the payer still has their tries.
    await onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org' })
    await onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org' })
    expect(await calls('onPaid')).toHaveLength(0)
  })

  test('replaces: a paid or processing payment is never replaced; one for another thing is left alone, not reused', async () => {
    const { t, status } = setup()
    const paid = await onPage(t, { processor: 'stripe', method: 'card', email: 'a@example.org' })
    await stripe.confirm((await status(paid.checkoutId)).processorCheckoutId!)
    await expect(onPage(t, { processor: 'stripe', method: 'card', email: 'a@example.org', replaces: paid.checkoutId })).rejects.toThrow('This is already paid.')
    await expect(onPage(t, { processor: 'stripe', method: 'card', email: 'a@example.org', amountCents: 999, replaces: paid.checkoutId })).rejects.toThrow('This is already paid.')
    expect((await status(paid.checkoutId)).status).toBe('paid')

    const bank = await onPage(t, { processor: 'stripe', method: 'ach', refId: 'o2', email: 'b@example.org' })
    await stripe.confirm((await status(bank.checkoutId)).processorCheckoutId!, 'bank')
    await expect(onPage(t, { processor: 'stripe', method: 'ach', refId: 'o2', email: 'b@example.org', replaces: bank.checkoutId })).rejects.toThrow('A payment for this is already on its way.')

    const other = await onPage(t, { processor: 'stripe', method: 'card', refId: 'o3', email: 'c@example.org' })
    const next = await onPage(t, { processor: 'stripe', method: 'card', refId: 'o4', email: 'c@example.org', replaces: other.checkoutId })
    expect(next.reused).toBe(false)
    expect((await status(other.checkoutId)).status).toBe('pending')
    const otherPi = (await status(other.checkoutId)).processorCheckoutId
    expect(stripe.calls.some((x) => x.path === `/v1/payment_intents/${otherPi}/cancel`)).toBe(false)
    expect(await onPage(t, { processor: 'stripe', method: 'card', refId: 'o5', email: 'd@example.org', replaces: 'not-a-checkout' })).toMatchObject({ reused: false })
  })

  test('cancel and sweep: an on-page PaymentIntent is canceled at Stripe and the checkout abandoned; one paid meanwhile settles as paid', async () => {
    const { t, status, calls, later } = setup()
    const left = await onPage(t, { processor: 'stripe', method: 'card', expiresAt: Date.now() + 30 * MIN })
    const leftPi = (await status(left.checkoutId)).processorCheckoutId!
    const closed = await onPage(t, { processor: 'stripe', method: 'card', refId: 'o2' })
    const closedPi = (await status(closed.checkoutId)).processorCheckoutId!
    expect(await t.action(api.payments.cancelCheckout, { checkoutId: closed.checkoutId })).toEqual({ status: 'abandoned' })
    expect(stripe.calls.some((x) => x.path === `/v1/payment_intents/${closedPi}/cancel`)).toBe(true)
    const paidMeanwhile = await onPage(t, { processor: 'stripe', method: 'card', refId: 'o3' })
    await stripe.confirm((await status(paidMeanwhile.checkoutId)).processorCheckoutId!)
    expect(await t.action(api.payments.cancelCheckout, { checkoutId: paidMeanwhile.checkoutId })).toEqual({ status: 'paid' })
    expect(await calls('onPaid')).toHaveLength(1)
    later(31 * MIN)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await status(left.checkoutId)).status).toBe('abandoned')
    expect(stripe.calls.some((x) => x.path === `/v1/payment_intents/${leftPi}/cancel`)).toBe(true)
  })

  test('PayPal: the same order as embedded, made at the press; the next press reuses it, and a decline is tried again on it', async () => {
    const { t, status, calls } = setup()
    const first = await onPage(t, { processor: 'paypal', method: 'card', email: 'eve@example.org' })
    const c = await status(first.checkoutId)
    expect(c).toMatchObject({ kind: 'onPage', processor: 'paypal', status: 'pending' })
    const orderId = c.processorCheckoutId!
    expect(first).toEqual({
      checkoutId: first.checkoutId,
      onPage: { processor: 'paypal', orderId, clientId: expect.any(String), returnUrl: `https://app.example.org/checkout/o1/return?token=${orderId}` },
      reused: false,
    })
    pp.approve(orderId)
    pp.declineNextCapture()
    expect(await t.action(api.shop.back, { processor: 'paypal', token: orderId })).toEqual({ checkoutId: first.checkoutId, status: 'pending', declined: true })
    for (let i = 0; i < 4; i++) expect(await onPage(t, { processor: 'paypal', method: 'card', email: 'eve@example.org', replaces: first.checkoutId })).toEqual({ ...first, reused: true })
    expect(pp.calls.filter((x) => x.path === '/v2/checkout/orders')).toHaveLength(1)
    pp.approve(orderId)
    expect(await t.action(api.shop.back, { processor: 'paypal', token: orderId })).toEqual({ checkoutId: first.checkoutId, status: 'paid' })
    expect(await calls('onPaid')).toHaveLength(1)
  })

  test('PayPal: when PayPal won’t take the same order again, a new order under the same checkout, no new start counted; the old order is never captured', async () => {
    const { t, post, status, calls } = setup()
    const first = await onPage(t, { processor: 'paypal', method: 'card', email: 'eve@example.org' })
    if (first.onPage.processor !== 'paypal') throw new Error('expected PayPal')
    const oldOrder = first.onPage.orderId
    const oldApproval = pp.approve(oldOrder)
    pp.refuse((call) =>
      call.path.endsWith('/capture') ? Response.json({ name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'MAX_NUMBER_OF_PAYMENT_ATTEMPTS_EXCEEDED' }] }, { status: 422 }) : undefined,
    )
    expect(await t.action(api.shop.back, { processor: 'paypal', token: oldOrder })).toEqual({ checkoutId: first.checkoutId, status: 'pending', declined: true, reordered: true })
    pp.refuse()
    const again = await onPage(t, { processor: 'paypal', method: 'card', email: 'eve@example.org', replaces: first.checkoutId })
    if (again.onPage.processor !== 'paypal') throw new Error('expected PayPal')
    expect(again).toMatchObject({ checkoutId: first.checkoutId, reused: true })
    const newOrder = again.onPage.orderId
    expect(newOrder).not.toBe(oldOrder)
    expect(again.onPage.returnUrl).toBe(`https://app.example.org/checkout/o1/return?token=${newOrder}`)
    expect((await status(first.checkoutId)).processorCheckoutId).toBe(newOrder)
    // The old order's approval, delivered late, captures nothing.
    expect(await post('/paypal/webhook', oldApproval)).toEqual({ status: 200, text: 'handled' })
    expect(pp.calls.filter((x) => x.path === `/v2/checkout/orders/${oldOrder}/capture`)).toHaveLength(1)
    pp.approve(newOrder)
    expect(await t.action(api.shop.back, { processor: 'paypal', token: newOrder })).toEqual({ checkoutId: first.checkoutId, status: 'paid' })
    expect(await calls('onPaid')).toHaveLength(1)
    // No start was counted for the new order: the payer still has two more.
    await onPage(t, { processor: 'paypal', method: 'card', email: 'eve@example.org', refId: 'o2' })
    await onPage(t, { processor: 'paypal', method: 'card', email: 'eve@example.org', refId: 'o3' })
  })

  test('replaces: a changed payer, description, context or return page is not reused; the last press’s payment is closed and a fresh one started', async () => {
    const { t, status, later } = setup()
    const base = { processor: 'stripe', method: 'card', email: 'eve@example.org', limitKey: 'eve' } as const
    let last = await onPage(t, base)
    const changes = [{ email: 'eve2@example.org' }, { name: 'Eve' }, { description: 'A cup' }, { context: { buyer: 'b2' } }, { returnPath: '/checkout/o1/back' }]
    for (const change of changes) {
      later(MIN + 1000)
      const next = await onPage(t, { ...base, ...change, replaces: last.checkoutId })
      expect(next.reused).toBe(false)
      expect((await status(last.checkoutId)).status).toBe('abandoned')
      last = next
    }
  })

  test('NewRef: a press replacing the same payer’s checkout for the same prefix and purpose keeps its ref; otherwise a new ref, the named checkout left alone', async () => {
    const { t, status, later } = setup()
    const press = async (a: { amountCents?: number; replaces?: string; email?: string; refPrefix?: string; purpose?: string }) => {
      later(MIN)
      const started = await onPage(t, { processor: 'stripe', method: 'card', refPrefix: 'o1:', limitKey: `k${Date.now()}`, ...a })
      return { ...started, c: await status(started.checkoutId) }
    }
    const first = await press({})
    expect(first.c.ref).toEqual({ type: 'offering', id: expect.stringMatching(/^o1:.{8,}/) })
    const changed = await press({ amountCents: 3000, replaces: first.checkoutId, email: ' ANA@example.org ' })
    expect(changed.c.ref).toEqual(first.c.ref)
    expect((await status(first.checkoutId)).status).toBe('abandoned')
    const again = await press({ amountCents: 3000, replaces: changed.checkoutId, email: 'ANA@example.org' })
    expect(again).toMatchObject({ checkoutId: changed.checkoutId, reused: true })
    for (const other of [{ email: 'bo@example.org' }, { refPrefix: 'o2:' }, { purpose: 'deposit' }]) {
      const fresh = await press({ amountCents: 3000, replaces: changed.checkoutId, ...other })
      expect(fresh.c.ref.id).not.toBe(changed.c.ref.id)
      expect(fresh.c.ref.id.startsWith(other.refPrefix ?? 'o1:')).toBe(true)
      expect((await status(changed.checkoutId)).status).toBe('pending')
    }
    const unrelated = await press({ amountCents: 3000 })
    expect(unrelated.c.ref.id).not.toBe(changed.c.ref.id)
    expect((await status(changed.checkoutId)).status).toBe('pending')
  })

  test('NewRef with startOnPage: switching a one-off to monthly keeps the attempt’s ref', async () => {
    const { t, status } = setup()
    const oneOff = await t.action(api.give.onPage, { processor: 'stripe', method: 'card', refPrefix: 'd1:' })
    const ref = (await status(oneOff.checkoutId)).ref
    expect(ref.id).toMatch(/^d1:/)
    const monthly = await t.action(api.give.onPage, { processor: 'stripe', method: 'card', refPrefix: 'd1:', monthly: true, replaces: oneOff.checkoutId })
    expect(monthly.scheduleId).toBeTruthy()
    expect((await status(monthly.checkoutId)).ref).toEqual(ref)
    expect((await status(oneOff.checkoutId)).status).toBe('abandoned')
  })

  test('replaces is rate-limited before Stripe is asked', async () => {
    const { t } = setup()
    const first = await onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org' })
    const reads = () => stripe.calls.filter((x) => x.method === 'GET' && x.path.startsWith('/v1/payment_intents/')).length
    for (let i = 0; i < 6; i++) await onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org', replaces: first.checkoutId })
    const before = reads()
    await expect(onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org', replaces: first.checkoutId })).rejects.toThrow('Too many tries')
    expect(reads()).toBe(before)
  })

  test('PayPal: a spent order captured in the background (webhook) is re-ordered and its claim released; the next press gets the new order, which the background captures', async () => {
    const { t, post, status } = setup()
    const first = await onPage(t, { processor: 'paypal', method: 'card' })
    if (first.onPage.processor !== 'paypal') throw new Error('expected PayPal')
    const oldOrder = first.onPage.orderId
    const approval = pp.approve(oldOrder)
    pp.refuse((call: { path: string }) =>
      call.path.endsWith('/capture') ? Response.json({ name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'MAX_NUMBER_OF_PAYMENT_ATTEMPTS_EXCEEDED' }] }, { status: 422 }) : undefined,
    )
    expect(await post('/paypal/webhook', approval)).toEqual({ status: 200, text: 'handled' })
    pp.refuse()
    const newOrder = (await status(first.checkoutId)).processorCheckoutId!
    expect(newOrder).not.toBe(oldOrder)
    const oldReads = () => pp.calls.filter((x) => x.method === 'GET' && x.path === `/v2/checkout/orders/${oldOrder}`).length
    const before = oldReads()
    expect(await t.action(api.payments.completeReturn, { processor: 'paypal', token: oldOrder })).toEqual({
      status: 'pending',
      purpose: 'order',
      ref: { type: 'offering', id: 'o1' },
      declined: true,
      reordered: true,
    })
    expect(oldReads()).toBe(before)
    expect(await onPage(t, { processor: 'paypal', method: 'card', replaces: first.checkoutId })).toMatchObject({ checkoutId: first.checkoutId, reused: true, onPage: { orderId: newOrder } })
    expect(await post('/paypal/webhook', pp.approve(newOrder))).toEqual({ status: 200, text: 'handled' })
    expect((await status(first.checkoutId)).status).toBe('paid')
  })

  test('PayPal: a capture PayPal refuses as completed or voided, with the order not paid, is re-ordered and the claim released', async () => {
    const { t, status } = setup()
    const first = await onPage(t, { processor: 'paypal', method: 'card' })
    if (first.onPage.processor !== 'paypal') throw new Error('expected PayPal')
    const oldOrder = first.onPage.orderId
    pp.approve(oldOrder)
    pp.refuse((call) => (call.path.endsWith('/capture') ? Response.json({ name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'ORDER_COMPLETED_OR_VOIDED' }] }, { status: 422 }) : undefined))
    expect(await t.action(api.shop.back, { processor: 'paypal', token: oldOrder })).toEqual({ checkoutId: first.checkoutId, status: 'pending', declined: true, reordered: true })
    pp.refuse()
    expect((await status(first.checkoutId)).processorCheckoutId).not.toBe(oldOrder)
    expect(await t.action(api.payments.cancelCheckout, { checkoutId: first.checkoutId })).toEqual({ status: 'abandoned' })
  })

  test('PayPal: a card declined at the capture (201, the order COMPLETED, its capture DECLINED) is re-ordered under the same checkout, no new start counted; its late webhook fails nothing, and the next press pays', async () => {
    const { t, post, status, calls } = setup()
    const first = await onPage(t, { processor: 'paypal', method: 'card', email: 'eve@example.org' })
    if (first.onPage.processor !== 'paypal') throw new Error('expected PayPal')
    const oldOrder = first.onPage.orderId
    pp.approveWithCard(oldOrder, 'CCREJECT-REFUSED')
    pp.capturesCome('DECLINED')
    expect(await t.action(api.shop.back, { processor: 'paypal', token: oldOrder })).toEqual({ checkoutId: first.checkoutId, status: 'pending', declined: true, reordered: true })
    pp.capturesCome('COMPLETED')
    const newOrder = (await status(first.checkoutId)).processorCheckoutId!
    expect(newOrder).not.toBe(oldOrder)
    expect(await post('/paypal/webhook', pp.captureEvent(oldOrder, 'PAYMENT.CAPTURE.DECLINED'))).toEqual({ status: 200, text: 'handled' })
    expect(await status(first.checkoutId)).toMatchObject({ status: 'pending', processorCheckoutId: newOrder })
    expect(await calls('onFailed')).toHaveLength(0)
    const again = await onPage(t, { processor: 'paypal', method: 'card', email: 'eve@example.org', replaces: first.checkoutId })
    expect(again).toMatchObject({ checkoutId: first.checkoutId, reused: true, onPage: { orderId: newOrder } })
    pp.approveWithCard(newOrder)
    expect(await t.action(api.shop.back, { processor: 'paypal', token: newOrder })).toEqual({ checkoutId: first.checkoutId, status: 'paid' })
    expect(await calls('onPaid')).toHaveLength(1)
    await onPage(t, { processor: 'paypal', method: 'card', email: 'eve@example.org', refId: 'o2' })
    await onPage(t, { processor: 'paypal', method: 'card', email: 'eve@example.org', refId: 'o3' })
  })

  test('PayPal: a card declined in a background capture (webhook) is re-ordered; the new order’s background capture isn’t answered with the old one’s', async () => {
    const { t, post, status } = setup()
    const first = await onPage(t, { processor: 'paypal', method: 'card' })
    if (first.onPage.processor !== 'paypal') throw new Error('expected PayPal')
    const oldOrder = first.onPage.orderId
    pp.approveWithCard(oldOrder, 'CCREJECT-REFUSED')
    pp.capturesCome('DECLINED')
    expect(await post('/paypal/webhook', pp.approve(oldOrder))).toEqual({ status: 200, text: 'handled' })
    pp.capturesCome('COMPLETED')
    const newOrder = (await status(first.checkoutId)).processorCheckoutId!
    expect(newOrder).not.toBe(oldOrder)
    expect(await post('/paypal/webhook', pp.approve(newOrder))).toEqual({ status: 200, text: 'handled' })
    expect((await status(first.checkoutId)).status).toBe('paid')
  })

  test('PayPal: ORDER_ALREADY_CAPTURED on an order with nothing paid is re-ordered, not settled', async () => {
    const { t, status, calls } = setup()
    const first = await onPage(t, { processor: 'paypal', method: 'card' })
    if (first.onPage.processor !== 'paypal') throw new Error('expected PayPal')
    const oldOrder = first.onPage.orderId
    pp.approveWithCard(oldOrder)
    pp.refuse((call) => (call.path.endsWith('/capture') ? Response.json({ name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'ORDER_ALREADY_CAPTURED' }] }, { status: 422 }) : undefined))
    expect(await t.action(api.shop.back, { processor: 'paypal', token: oldOrder })).toEqual({ checkoutId: first.checkoutId, status: 'pending', declined: true, reordered: true })
    pp.refuse()
    expect((await status(first.checkoutId)).processorCheckoutId).not.toBe(oldOrder)
    expect(await calls('onFailed')).toHaveLength(0)
    expect(await t.action(api.payments.cancelCheckout, { checkoutId: first.checkoutId })).toEqual({ status: 'abandoned' })
  })

  test('PayPal: a press after a declined card whose re-order failed gets a new order, not the declined one', async () => {
    const { t, status } = setup()
    const first = await onPage(t, { processor: 'paypal', method: 'card' })
    if (first.onPage.processor !== 'paypal') throw new Error('expected PayPal')
    const oldOrder = first.onPage.orderId
    pp.approveWithCard(oldOrder, 'CCREJECT-REFUSED')
    pp.capturesCome('DECLINED')
    pp.refuse((call) => (call.method === 'POST' && call.path === '/v2/checkout/orders' ? Response.json({ name: 'INTERNAL_SERVER_ERROR' }, { status: 500 }) : undefined))
    expect(await t.action(api.shop.back, { processor: 'paypal', token: oldOrder })).toEqual({ checkoutId: first.checkoutId, status: 'pending', declined: true })
    pp.refuse()
    pp.capturesCome('COMPLETED')
    expect(await status(first.checkoutId)).toMatchObject({ status: 'pending', processorCheckoutId: oldOrder })
    const again = await onPage(t, { processor: 'paypal', method: 'card', replaces: first.checkoutId })
    if (again.onPage.processor !== 'paypal') throw new Error('expected PayPal')
    expect(again).toMatchObject({ checkoutId: first.checkoutId, reused: true })
    expect(again.onPage.orderId).not.toBe(oldOrder)
    pp.approveWithCard(again.onPage.orderId)
    expect(await t.action(api.shop.back, { processor: 'paypal', token: again.onPage.orderId })).toEqual({ checkoutId: first.checkoutId, status: 'paid' })
  })

  test('replaces: a second press naming a checkout already replaced gets the replacing checkout back, not another', async () => {
    const { t, status } = setup()
    const first = await onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org' })
    const one = await onPage(t, { processor: 'stripe', method: 'card', amountCents: 4000, email: 'eve@example.org', replaces: first.checkoutId })
    const two = await onPage(t, { processor: 'stripe', method: 'card', amountCents: 4000, email: 'eve@example.org', replaces: first.checkoutId })
    expect(one.reused).toBe(false)
    expect(two).toEqual({ ...one, reused: true })
    expect(intentsMade()).toHaveLength(2)
    expect((await status(first.checkoutId)).status).toBe('abandoned')
    const changed = await onPage(t, { processor: 'stripe', method: 'card', amountCents: 5000, email: 'eve@example.org', replaces: first.checkoutId })
    expect(changed.checkoutId).not.toBe(one.checkoutId)
    expect((await status(one.checkoutId)).status).toBe('abandoned')
    expect(await status(changed.checkoutId)).toMatchObject({ status: 'pending', amountCents: 5000 })
  })

  test('replaces: a press that finds the replacing checkout still being started asks Stripe again under its key and gets the same PaymentIntent', async () => {
    const { t, status } = setup()
    const first = await onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org' })
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    let held = false
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (!held && input.endsWith('/v1/payment_intents') && init?.method === 'POST') {
        held = true
        await gate
      }
      return await stripe.fetch(input, init)
    })
    const press = () => onPage(t, { processor: 'stripe', method: 'card', amountCents: 4000, email: 'eve@example.org', replaces: first.checkoutId })
    const slow = press()
    await vi.waitFor(() => expect(held).toBe(true))
    const quick = await press()
    release()
    const late = await slow
    expect(quick).toEqual({ ...late, reused: true })
    expect(await status(late.checkoutId)).toMatchObject({ status: 'pending', amountCents: 4000 })
  })

  test('PayPal: a buyer coming back with the order a background capture re-ordered hears declined and re-ordered, not nothing', async () => {
    const { t, post, status } = setup()
    const first = await onPage(t, { processor: 'paypal', method: 'card' })
    if (first.onPage.processor !== 'paypal') throw new Error('expected PayPal')
    const oldOrder = first.onPage.orderId
    pp.approveWithCard(oldOrder, 'CCREJECT-REFUSED')
    pp.capturesCome('DECLINED')
    expect(await post('/paypal/webhook', pp.approve(oldOrder))).toEqual({ status: 200, text: 'handled' })
    pp.capturesCome('COMPLETED')
    expect((await status(first.checkoutId)).processorCheckoutId).not.toBe(oldOrder)
    expect(await t.action(api.shop.back, { processor: 'paypal', token: oldOrder })).toEqual({ checkoutId: first.checkoutId, status: 'pending', declined: true, reordered: true })
  })

  test('PayPal: a declined capture’s webhook for the checkout’s own order re-orders it even while a capture that never answered holds it', async () => {
    const { t, post, status } = setup()
    const first = await onPage(t, { processor: 'paypal', method: 'card' })
    if (first.onPage.processor !== 'paypal') throw new Error('expected PayPal')
    const oldOrder = first.onPage.orderId
    pp.approveWithCard(oldOrder, 'CCREJECT-REFUSED')
    pp.refuse((call) => (call.path.endsWith('/capture') ? Response.json({ name: 'INTERNAL_SERVER_ERROR' }, { status: 500 }) : undefined))
    await expect(t.action(api.shop.back, { processor: 'paypal', token: oldOrder })).rejects.toThrow()
    pp.refuse()
    const declined = {
      id: 'FAKECAPD',
      status: 'DECLINED',
      custom_id: `test:${first.checkoutId}`,
      amount: { currency_code: 'USD', value: '25.00' },
      supplementary_data: { related_ids: { order_id: oldOrder } },
    }
    expect(await post('/paypal/webhook', pp.event('PAYMENT.CAPTURE.DECLINED', declined))).toEqual({ status: 200, text: 'handled' })
    const newOrder = (await status(first.checkoutId)).processorCheckoutId!
    expect(newOrder).not.toBe(oldOrder)
    expect(await onPage(t, { processor: 'paypal', method: 'card', replaces: first.checkoutId })).toMatchObject({ checkoutId: first.checkoutId, reused: true, onPage: { orderId: newOrder } })
  })

  test('PayPal: a declined capture’s webhook after the on-page checkout ran out of time fails it', async () => {
    const { t, post, status, later } = setup()
    const first = await onPage(t, { processor: 'paypal', method: 'card' })
    if (first.onPage.processor !== 'paypal') throw new Error('expected PayPal')
    pp.approveWithCard(first.onPage.orderId, 'CCREJECT-REFUSED')
    pp.capturesCome('DECLINED')
    pp.refuse((call) => (call.method === 'POST' && call.path === '/v2/checkout/orders' ? Response.json({ name: 'INTERNAL_SERVER_ERROR' }, { status: 500 }) : undefined))
    expect(await t.action(api.shop.back, { processor: 'paypal', token: first.onPage.orderId })).toMatchObject({ status: 'pending', declined: true })
    pp.refuse()
    later(4 * 60 * MIN)
    expect(await post('/paypal/webhook', pp.captureEvent(first.onPage.orderId, 'PAYMENT.CAPTURE.DECLINED'))).toEqual({ status: 200, text: 'handled' })
    expect(await status(first.checkoutId)).toMatchObject({ status: 'failed' })
  })

  test('replaces: a press naming an old checkout after many changes follows them all to the last one', async () => {
    const { t, later } = setup()
    const first = await onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org' })
    let last = first
    for (const amountCents of [3000, 3100, 3200, 3300, 3400, 3500]) {
      later(MIN + 1000)
      last = await onPage(t, { processor: 'stripe', method: 'card', amountCents, email: 'eve@example.org', replaces: last.checkoutId })
    }
    expect(await onPage(t, { processor: 'stripe', method: 'card', amountCents: 3500, email: 'eve@example.org', replaces: first.checkoutId })).toEqual({ ...last, reused: true })
  })

  test('replaces: a press that asks Stripe again while the first press’s request is under way is told it is still starting', async () => {
    const { t, status } = setup()
    const first = await onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org' })
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    let held = false
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (input.endsWith('/v1/payment_intents') && init?.method === 'POST') {
        if (held)
          return Response.json(
            { error: { type: 'idempotency_error', code: 'idempotency_key_in_use', message: 'There is currently another in-progress request using this Idempotent Key.' } },
            { status: 409 },
          )
        held = true
        await gate
      }
      return await stripe.fetch(input, init)
    })
    const press = () => onPage(t, { processor: 'stripe', method: 'card', amountCents: 4000, email: 'eve@example.org', replaces: first.checkoutId })
    const slow = press()
    await vi.waitFor(() => expect(held).toBe(true))
    await expect(press()).rejects.toThrow('still starting')
    release()
    expect(await status((await slow).checkoutId)).toMatchObject({ status: 'pending', amountCents: 4000 })
  })

  test('replaces: a changed press doesn’t close a checkout another press is still starting', async () => {
    const { t, status } = setup()
    const first = await onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org' })
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    let held = false
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (!held && input.endsWith('/v1/payment_intents') && init?.method === 'POST') {
        held = true
        await gate
      }
      return await stripe.fetch(input, init)
    })
    const slow = onPage(t, { processor: 'stripe', method: 'card', amountCents: 4000, email: 'eve@example.org', replaces: first.checkoutId })
    await vi.waitFor(() => expect(held).toBe(true))
    await expect(onPage(t, { processor: 'stripe', method: 'card', amountCents: 5000, email: 'eve@example.org', replaces: first.checkoutId })).rejects.toThrow('still starting')
    release()
    const started = await slow
    expect(await status(started.checkoutId)).toMatchObject({ status: 'pending', amountCents: 4000 })
  })

  test('replaces: two presses at once make one new checkout and one PaymentIntent', async () => {
    const { t, status } = setup()
    const first = await onPage(t, { processor: 'stripe', method: 'card', email: 'eve@example.org' })
    const press = () => onPage(t, { processor: 'stripe', method: 'card', amountCents: 4000, email: 'eve@example.org', replaces: first.checkoutId })
    const [a, b] = await Promise.all([press(), press()])
    expect(a.checkoutId).toBe(b.checkoutId)
    expect(a.onPage).toEqual(b.onPage)
    expect(new Set(intentsMade().map((x) => new URLSearchParams(x.params).get('metadata[checkoutId]')))).toEqual(new Set([first.checkoutId, a.checkoutId]))
    expect(await status(a.checkoutId)).toMatchObject({ status: 'pending', amountCents: 4000 })
  })

  test('PayPal: a stale capture claim (a capture that never finished) doesn’t stop a re-order once PayPal has dropped the order', async () => {
    const { t, status, later } = setup()
    const first = await onPage(t, { processor: 'paypal', method: 'card' })
    if (first.onPage.processor !== 'paypal') throw new Error('expected PayPal')
    const oldOrder = first.onPage.orderId
    pp.approve(oldOrder)
    pp.refuse((call) => (call.path.endsWith('/capture') ? Response.json({ name: 'INTERNAL_SERVER_ERROR' }, { status: 500 }) : undefined))
    await expect(t.action(api.shop.back, { processor: 'paypal', token: oldOrder })).rejects.toThrow()
    later(6 * MIN)
    pp.refuse((call) =>
      call.method === 'GET' && call.path === `/v2/checkout/orders/${oldOrder}`
        ? Response.json({ name: 'RESOURCE_NOT_FOUND', details: [{ issue: 'INVALID_RESOURCE_ID' }] }, { status: 404 })
        : undefined,
    )
    const again = await onPage(t, { processor: 'paypal', method: 'card', replaces: first.checkoutId })
    pp.refuse()
    expect(again).toMatchObject({ checkoutId: first.checkoutId, reused: true })
    if (again.onPage.processor !== 'paypal') throw new Error('expected PayPal')
    expect(again.onPage.orderId).not.toBe(oldOrder)
    expect((await status(first.checkoutId)).processorCheckoutId).toBe(again.onPage.orderId)
  })

  test('PayPal: a changed amount closes the last order’s checkout and makes a new one', async () => {
    const { t, status } = setup()
    const first = await onPage(t, { processor: 'paypal', method: 'card' })
    const next = await onPage(t, { processor: 'paypal', method: 'card', amountCents: 4000, replaces: first.checkoutId })
    expect(next.reused).toBe(false)
    expect((await status(first.checkoutId)).status).toBe('abandoned')
    expect(await status(next.checkoutId)).toMatchObject({ status: 'pending', amountCents: 4000 })
  })
  test('one payment per thing: a start with no replaces for a thing already paid is refused, whatever the ui; one on its way too; a part named in purpose is its own thing', async () => {
    const { t, post, status, buy } = setup()
    const paid = await onPage(t, { processor: 'stripe', method: 'card' })
    await post('/stripe/webhook', await stripe.confirm((await status(paid.checkoutId)).processorCheckoutId!))
    expect((await status(paid.checkoutId)).status).toBe('paid')
    await expect(onPage(t, { processor: 'stripe', method: 'card' })).rejects.toThrow('This is already paid.')
    await expect(onPage(t, { processor: 'paypal', method: 'card', amountCents: 999, email: 'other@example.org' })).rejects.toThrow('This is already paid.')
    await expect(buy({ processor: 'stripe', method: 'card' })).rejects.toThrow('This is already paid.')
    expect(intentsMade()).toHaveLength(1)
    expect(pp.orders()).toHaveLength(0)
    expect(await onPage(t, { processor: 'stripe', method: 'card', purpose: 'deposit' })).toMatchObject({ reused: false })

    const bank = await onPage(t, { processor: 'stripe', method: 'ach', refId: 'o2' })
    await post('/stripe/webhook', await stripe.confirm((await status(bank.checkoutId)).processorCheckoutId!, 'bank'))
    expect((await status(bank.checkoutId)).status).toBe('processing')
    await expect(onPage(t, { processor: 'stripe', method: 'card', refId: 'o2' })).rejects.toThrow('A payment for this is already on its way.')
  })

  test('one payment per thing: a start with no replaces joins the thing’s open checkout, reused when nothing changed, else closed and replaced, whatever the ui', async () => {
    const { t, status, buy } = setup()
    const first = await onPage(t, { processor: 'stripe', method: 'card' })
    expect(await onPage(t, { processor: 'stripe', method: 'card' })).toEqual({ ...first, reused: true })
    expect(intentsMade()).toHaveLength(1)
    const changed = await onPage(t, { processor: 'stripe', method: 'card', amountCents: 3000 })
    expect(changed.reused).toBe(false)
    expect(await status(first.checkoutId)).toMatchObject({ status: 'abandoned' })
    const redirect = await buy({ processor: 'stripe', method: 'card', amountCents: 3000 })
    expect(redirect.checkoutId).not.toBe(changed.checkoutId)
    expect(await status(changed.checkoutId)).toMatchObject({ status: 'abandoned' })
    expect(await status(redirect.checkoutId)).toMatchObject({ status: 'pending' })
    const back = await onPage(t, { processor: 'stripe', method: 'card', amountCents: 3000 })
    expect(back.reused).toBe(false)
    expect(await status(redirect.checkoutId)).toMatchObject({ status: 'abandoned' })
    const session = (await status(redirect.checkoutId)).processorCheckoutId
    expect(stripe.calls.some((x) => x.path === `/v1/checkout/sessions/${session}/expire`)).toBe(true)
  })

  test('one payment per thing: a cancelled, expired, failed or turned-away payment, or one refunded in full, doesn’t stop a new start; one partly refunded does', async () => {
    const { t, post, status, later } = setup()
    const pi = async (id: string) => (await status(id)).processorCheckoutId!

    const cancelled = await onPage(t, { processor: 'stripe', method: 'card', refId: 'c1', email: 'c1@example.org' })
    await t.action(api.payments.cancelCheckout, { checkoutId: cancelled.checkoutId })
    expect(await onPage(t, { processor: 'stripe', method: 'card', refId: 'c1', email: 'c1@example.org' })).toMatchObject({ reused: false })

    later(MIN)
    const expired = await onPage(t, { processor: 'stripe', method: 'card', refId: 'e1', email: 'e1@example.org', expiresAt: Date.now() + 30 * MIN })
    later(31 * MIN)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await status(expired.checkoutId)).status).toBe('abandoned')
    expect(await onPage(t, { processor: 'stripe', method: 'card', refId: 'e1', email: 'e1@example.org' })).toMatchObject({ reused: false })

    later(MIN)
    const bounced = await onPage(t, { processor: 'stripe', method: 'ach', refId: 'f1', email: 'f1@example.org' })
    await post('/stripe/webhook', await stripe.confirm(await pi(bounced.checkoutId), 'bank'))
    await post('/stripe/webhook', await stripe.settleBank(await pi(bounced.checkoutId), false))
    expect((await status(bounced.checkoutId)).status).toBe('failed')
    expect(await onPage(t, { processor: 'stripe', method: 'card', refId: 'f1', email: 'f1@example.org' })).toMatchObject({ reused: false })

    later(MIN)
    const refused = await onPage(t, { processor: 'stripe', method: 'card', refId: 'r1', email: 'r1@example.org', context: { paid: { refuse: 'Sold out' } } })
    await post('/stripe/webhook', await stripe.confirm(await pi(refused.checkoutId)))
    expect((await status(refused.checkoutId)).status).toBe('refund_needed')
    expect(await onPage(t, { processor: 'stripe', method: 'card', refId: 'r1', email: 'r1@example.org' })).toMatchObject({ reused: false })

    later(MIN)
    const refunded = await onPage(t, { processor: 'stripe', method: 'card', refId: 'w1', email: 'w1@example.org' })
    await post('/stripe/webhook', await stripe.confirm(await pi(refunded.checkoutId)))
    const part = await t.mutation(api.shop.requestRefund, { checkoutId: refunded.checkoutId, amountCents: 1000, reason: 'part' })
    await t.action(api.shop.sendRefund, { refundId: part, skipApproval: true })
    await expect(onPage(t, { processor: 'stripe', method: 'card', refId: 'w1', email: 'w1@example.org' })).rejects.toThrow('This is already paid.')
    const rest = await t.mutation(api.shop.requestRefund, { checkoutId: refunded.checkoutId, reason: 'rest' })
    await t.action(api.shop.sendRefund, { refundId: rest, skipApproval: true })
    expect((await status(refunded.checkoutId)).refundedCents).toBe(2500)
    expect(await onPage(t, { processor: 'stripe', method: 'card', refId: 'w1', email: 'w1@example.org' })).toMatchObject({ reused: false })
  })

  test('one payment per thing: tab B’s start closes tab A’s open checkout; whichever payment settles first is the one paid and the other is owed back', async () => {
    const { t, post, status, calls } = setup()
    const tabA = await onPage(t, { processor: 'stripe', method: 'card' })
    const piA = (await status(tabA.checkoutId)).processorCheckoutId!
    const tabB = await onPage(t, { processor: 'stripe', method: 'card', amountCents: 3000 })
    expect(tabB.checkoutId).not.toBe(tabA.checkoutId)
    await post('/stripe/webhook', await stripe.confirm((await status(tabB.checkoutId)).processorCheckoutId!))
    expect((await status(tabB.checkoutId)).status).toBe('paid')
    await post('/stripe/webhook', await stripe.confirm(piA))
    expect(await status(tabA.checkoutId)).toMatchObject({ status: 'refund_needed' })
    expect(await calls('onPaid')).toMatchObject([{ args: { checkoutId: tabB.checkoutId } }])
    expect((await calls('onRefundNeeded')).map((c) => c.args)).toMatchObject([{ checkoutId: tabA.checkoutId, reason: 'This was already paid by another payment.' }])

    const tabC = await onPage(t, { processor: 'stripe', method: 'card', refId: 'o2' })
    const tabD = await onPage(t, { processor: 'stripe', method: 'card', refId: 'o2', amountCents: 3000 })
    await post('/stripe/webhook', await stripe.confirm((await status(tabC.checkoutId)).processorCheckoutId!))
    expect((await status(tabC.checkoutId)).status).toBe('paid')
    await post('/stripe/webhook', await stripe.confirm((await status(tabD.checkoutId)).processorCheckoutId!))
    expect((await status(tabD.checkoutId)).status).toBe('refund_needed')
    expect((await calls('onPaid')).map((c) => c.args.checkoutId)).toEqual([tabB.checkoutId, tabC.checkoutId])
  })

  test('one payment per thing: two starts at once with no replaces make one checkout', async () => {
    const { t, status } = setup()
    const press = () => onPage(t, { processor: 'stripe', method: 'card', amountCents: 4000 })
    const [a, b] = await Promise.all([press(), press()])
    expect(a.checkoutId).toBe(b.checkoutId)
    expect(a.onPage).toEqual(b.onPage)
    expect(new Set(intentsMade().map((x) => new URLSearchParams(x.params).get('metadata[checkoutId]')))).toEqual(new Set([a.checkoutId]))
    expect(await status(a.checkoutId)).toMatchObject({ status: 'pending', amountCents: 4000 })
  })
})

describe('sweep', () => {
  test('an expired open Stripe session is expired at Stripe and abandoned; an expired unapproved PayPal order is abandoned', async () => {
    const { t, status, later, stripeCheckout, paypalCheckout } = setup()
    const s = await stripeCheckout()
    const p = await paypalCheckout()
    later(3 * 60 * MIN + MIN)
    await t.action(internal.paymentsWorker.sweep, {})
    expect(stripe.session(s.sessionId).status).toBe('expired')
    expect((await status(s.checkoutId)).status).toBe('abandoned')
    expect((await status(p.checkoutId)).status).toBe('abandoned')
  })

  test('an expired Stripe session that was paid after all is settled, not abandoned', async () => {
    const { t, status, later, stripeCheckout } = setup()
    const { checkoutId, sessionId } = await stripeCheckout()
    await stripe.pay(sessionId)
    later(3 * 60 * MIN + MIN)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await status(checkoutId)).status).toBe('paid')
  })
})

describe('reconcile', () => {
  test('Stripe: clean when both sides agree; a lost webhook shows as status_differs until it arrives', async () => {
    const { t, post, issues, stripeCheckout } = setup()
    const a = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(a.sessionId))
    const b = await stripeCheckout({ refId: 'o2' })
    const lost = await stripe.pay(b.sessionId)
    await t.action(internal.paymentsWorker.reconcile, {})
    expect((await issues()).map((i) => i.kind)).toEqual(['status_differs'])
    await post('/stripe/webhook', lost)
    await t.action(internal.paymentsWorker.reconcile, {})
    expect(await t.run(async (ctx) => await ctx.runQuery(app.components.payments.issues.openCount, {}))).toBe(0)
  })

  test('Stripe: missing here, missing there, and a refund the ledger missed is recorded', async () => {
    const { t, post, status, stripeCheckout } = setup()
    const a = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(a.sessionId))
    await stripe.refundInDashboard((await status(a.checkoutId)).paymentRef!, 300)
    const b = await stripeCheckout({ refId: 'o2' })
    await post('/stripe/webhook', await stripe.pay(b.sessionId))
    stripe.forget(b.sessionId)
    stripe.paidElsewhere('test', 4000)
    stripe.paidElsewhere('other', 4000)
    expect(await t.action(internal.paymentsWorker.reconcile, {})).toBeNull()
    const open = await t.run(async (ctx) => await ctx.runQuery(app.components.payments.issues.list, { open: true, paginationOpts: { numItems: 20, cursor: null } }))
    expect(open.page.map((i) => i.kind).sort()).toEqual(['missing_here', 'missing_there'])
    expect((await status(a.checkoutId)).refundedCents).toBe(300)
  })

  test('PayPal: Transaction Search refused is skipped and asked again only a day later; once enabled, an unknown capture is missing_here', async () => {
    const { t, later, paypalCheckout, post } = setup()
    const a = await paypalCheckout()
    await post('/paypal/webhook', pp.approve(a.orderId))
    const reconcile = () => t.action(internal.paymentsWorker.reconcile, {})
    const searches = () => pp.calls.filter((c) => c.path === '/v1/reporting/transactions').length
    await reconcile()
    expect(searches()).toBe(1)
    expect(console.info).toHaveBeenCalledTimes(1)
    await reconcile()
    expect(searches()).toBe(1)
    pp.enableSearch()
    pp.capturedElsewhere('test', 'lost', 1200)
    pp.capturedElsewhere('other', 'x', 1200)
    later(25 * 60 * MIN)
    await reconcile()
    expect(searches()).toBe(2)
    const kinds = (await t.query(api.shop.issues, {})).map((i) => i.kind)
    expect(kinds).toEqual(['missing_here'])
  })

  test('PayPal: a Transaction Search with more pages than are read says the comparison stopped short', async () => {
    const { t } = setup()
    pp.enableSearch()
    pp.searchPageSize(1)
    for (let i = 0; i < 21; i++) pp.addActivity({ at: Date.now() - 60 * MIN, cents: 100 + i })
    await t.action(internal.paymentsWorker.reconcile, {})
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/PayPal’s Transaction Search.*stopped after 20 pages/))
  })

  test('PayPal with Transaction Search on: the order comparison’s issue stays open (the search only decides missing_here)', async () => {
    const { t, paypalCheckout } = setup()
    pp.enableSearch()
    const a = await paypalCheckout()
    pp.approve(a.orderId)
    await pp.fetch(`https://api-m.sandbox.paypal.com/v2/checkout/orders/${a.orderId}/capture`, { method: 'POST' })
    const capture = pp.order(a.orderId).purchase_units?.[0]?.payments?.captures?.[0]?.id ?? ''
    await t.run(async (ctx) => await ctx.runMutation(app.components.payments.checkouts.settlePaid, { id: a.checkoutId, paymentRef: capture, paidCents: 2400, now: Date.now() }))
    await t.action(internal.paymentsWorker.reconcile, {})
    await t.action(internal.paymentsWorker.reconcile, {})
    const open = await t.run(async (ctx) => await ctx.runQuery(app.components.payments.issues.list, { open: true, paginationOpts: { numItems: 20, cursor: null } }))
    expect(open.page.map((i) => i.kind)).toEqual(['amount_differs'])
  })

  test('Stripe: a bank payment that failed (its webhook lost) is status_differs, not processing on both sides; and the other way round', async () => {
    const { t, post, status, issues, stripeCheckout } = setup()
    const a = await stripeCheckout({ method: 'ach' })
    await post('/stripe/webhook', await stripe.pay(a.sessionId))
    expect((await status(a.checkoutId)).status).toBe('processing')
    const lost = await stripe.settleBank(a.sessionId, false)
    await t.action(internal.paymentsWorker.reconcile, {})
    expect((await issues()).filter((i) => i.resolvedAt === null).map((i) => i.detail)).toEqual(['A bowl is processing here, but Stripe’s bank payment failed.'])
    await post('/stripe/webhook', lost)
    await t.action(internal.paymentsWorker.reconcile, {})
    expect((await issues()).filter((i) => i.resolvedAt === null)).toEqual([])
    const b = await stripeCheckout({ method: 'ach', refId: 'o2' })
    await post('/stripe/webhook', await stripe.pay(b.sessionId))
    await t.run(async (ctx) => await ctx.runMutation(app.components.payments.checkouts.settleFailed, { id: b.checkoutId, reason: 'test', now: Date.now() }))
    await t.action(internal.paymentsWorker.reconcile, {})
    expect((await issues()).filter((i) => i.resolvedAt === null).map((i) => i.detail)).toEqual(['Stripe has A bowl’s bank payment on its way; here it is failed.'])
  })

  test('Stripe, on the app’s page: a bank payment that failed (its webhook lost) is status_differs', async () => {
    const { t, status, issues } = setup()
    const started = await t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'ach' })
    const pi = (await status(started.checkoutId)).processorCheckoutId!
    await t.fetch('/stripe/webhook', await stripe.confirm(pi, 'bank'))
    expect((await status(started.checkoutId)).status).toBe('processing')
    await stripe.settleBank(pi, false)
    await t.action(internal.paymentsWorker.reconcile, {})
    expect((await issues()).filter((i) => i.resolvedAt === null).map((i) => i.detail)).toEqual(['A bowl is processing here, but Stripe’s bank payment failed.'])
  })

  test('PayPal: a pending capture declined at PayPal (its webhook lost) is status_differs; and the other way round', async () => {
    const { t, post, status, issues, paypalCheckout } = setup()
    pp.capturesCome('PENDING')
    const a = await paypalCheckout()
    await post('/paypal/webhook', pp.approve(a.orderId))
    expect((await status(a.checkoutId)).status).toBe('processing')
    pp.captureBecomes(a.orderId, 'DECLINED')
    await t.action(internal.paymentsWorker.reconcile, {})
    expect((await issues()).filter((i) => i.resolvedAt === null).map((i) => i.detail)).toEqual(['A bowl is processing here, but PayPal’s capture is DECLINED.'])
    const b = await paypalCheckout({ refId: 'o2' })
    await post('/paypal/webhook', pp.approve(b.orderId))
    await t.run(async (ctx) => await ctx.runMutation(app.components.payments.checkouts.settleFailed, { id: b.checkoutId, reason: 'test', now: Date.now() }))
    await t.action(internal.paymentsWorker.reconcile, {})
    expect((await issues()).filter((i) => i.resolvedAt === null).map((i) => i.detail)).toContain('PayPal has A bowl’s payment on its way (capture PENDING); here it is failed.')
  })

  test('PayPal: an order paid at PayPal but not here is status_differs', async () => {
    const { t, paypalCheckout } = setup()
    const a = await paypalCheckout()
    pp.approve(a.orderId)
    await pp.fetch(`https://api-m.sandbox.paypal.com/v2/checkout/orders/${a.orderId}/capture`, { method: 'POST' })
    await t.run(async (ctx) => await ctx.runMutation(app.components.payments.checkouts.settleFailed, { id: a.checkoutId, reason: 'test', now: Date.now() }))
    await t.action(internal.paymentsWorker.reconcile, {})
    expect((await t.query(api.shop.issues, {})).map((i) => i.detail)).toEqual(['PayPal says A bowl was paid; here it is failed.'])
  })
})

describe('a PayPal capture and the buyer’s cancel', () => {
  test('cancel while a capture is going through is refused, saying it is being paid', async () => {
    const { t } = setup()
    const started = await t.action(api.shop.buyEmbedded, { processor: 'paypal', method: 'card' })
    await t.run(async (ctx) => await ctx.runMutation(app.components.payments.checkouts.claimCapture, { id: started.checkoutId, now: Date.now() }))
    await expect(t.action(api.payments.cancelCheckout, { checkoutId: started.checkoutId })).rejects.toThrow(/being paid right now/)
  })

  test('a stale claim: cancel asks PayPal first, and an order captured there is settled, not abandoned', async () => {
    const { t, status, calls } = setup()
    const started = await t.action(api.shop.buyEmbedded, { processor: 'paypal', method: 'card' })
    if (started.embedded.processor !== 'paypal') throw new Error('expected PayPal')
    pp.approve(started.embedded.orderId)
    await pp.fetch(`https://api-m.sandbox.paypal.com/v2/checkout/orders/${started.embedded.orderId}/capture`, { method: 'POST' })
    await t.run(async (ctx) => await ctx.runMutation(app.components.payments.checkouts.claimCapture, { id: started.checkoutId, now: Date.now() - 10 * MIN }))
    expect(await t.action(api.payments.cancelCheckout, { checkoutId: started.checkoutId })).toEqual({ status: 'paid' })
    expect((await status(started.checkoutId)).status).toBe('paid')
    expect(await calls('onPaid')).toHaveLength(1)
  })
})

test('declined at capture: only the buyer captures it after that, even once its last error is overwritten', async () => {
  const { t, status, later } = setup()
  const started = await t.action(api.shop.buyEmbedded, { processor: 'paypal', method: 'card' })
  if (started.embedded.processor !== 'paypal') throw new Error('expected PayPal')
  pp.approve(started.embedded.orderId)
  pp.declineNextCapture()
  expect(await t.action(api.shop.back, { processor: 'paypal', token: started.embedded.orderId })).toMatchObject({ declined: true })
  await t.run(async (ctx) => await ctx.runMutation(app.components.payments.checkouts.noteError, { id: started.checkoutId, error: 'Something else went wrong.' }))
  later(10 * MIN)
  await t.action(internal.paymentsWorker.sweep, {})
  expect(pp.calls.filter((x) => x.path.endsWith('/capture'))).toHaveLength(1)
  expect((await status(started.checkoutId)).status).toBe('pending')
})

test('reconcile, PayPal: a refund the ledger missed (its webhook lost) is recorded from the order', async () => {
  const { t, post, status, paypalCheckout } = setup()
  const a = await paypalCheckout()
  await post('/paypal/webhook', pp.approve(a.orderId))
  pp.refundInDashboard((await status(a.checkoutId)).paymentRef!, 700)
  await t.action(internal.paymentsWorker.reconcile, {})
  expect((await status(a.checkoutId)).refundedCents).toBe(700)
  expect(await t.query(api.shop.issues, {})).toEqual([])
})

describe('payments on their way (processing)', () => {
  test('Stripe: a bank payment that failed stays failed when a late checkout.session.completed arrives', async () => {
    const { post, status, calls, stripeCheckout } = setup()
    const b = await stripeCheckout({ method: 'ach' })
    const completed = await stripe.pay(b.sessionId)
    await post('/stripe/webhook', await stripe.settleBank(b.sessionId, false))
    expect((await status(b.checkoutId)).status).toBe('failed')
    expect(await post('/stripe/webhook', completed)).toMatchObject({ status: 200 })
    expect((await status(b.checkoutId)).status).toBe('failed')
    expect(await calls('onProcessing')).toHaveLength(0)
  })

  test('PayPal: a capture declined after it was pending stays failed when a late PAYMENT.CAPTURE.PENDING arrives', async () => {
    const { post, status, calls, paypalCheckout } = setup()
    pp.capturesCome('PENDING')
    const { checkoutId, orderId } = await paypalCheckout()
    await post('/paypal/webhook', pp.approve(orderId))
    expect((await status(checkoutId)).status).toBe('processing')
    pp.captureBecomes(orderId, 'DECLINED')
    await post('/paypal/webhook', pp.captureEvent(orderId, 'PAYMENT.CAPTURE.DECLINED'))
    expect((await status(checkoutId)).status).toBe('failed')
    await post('/paypal/webhook', pp.captureEvent(orderId, 'PAYMENT.CAPTURE.PENDING'))
    expect((await status(checkoutId)).status).toBe('failed')
    expect(await calls('onProcessing')).toHaveLength(1)
  })

  test('a bank payment whose final webhook was lost is read again by the sweep every few hours: paid, or failed', async () => {
    const { t, post, status, calls, stripeCheckout, later } = setup()
    const a = await stripeCheckout({ method: 'ach' })
    const b = await stripeCheckout({ method: 'ach', refId: 'o2' })
    await post('/stripe/webhook', await stripe.pay(a.sessionId))
    await post('/stripe/webhook', await stripe.pay(b.sessionId))
    await stripe.settleBank(a.sessionId, true)
    await stripe.settleBank(b.sessionId, false)
    later(60 * 60_000)
    await t.action(internal.paymentsWorker.sweep, {})
    expect([(await status(a.checkoutId)).status, (await status(b.checkoutId)).status]).toEqual(['processing', 'processing'])
    later(6 * 60 * 60_000)
    await t.action(internal.paymentsWorker.sweep, {})
    expect([(await status(a.checkoutId)).status, (await status(b.checkoutId)).status]).toEqual(['paid', 'failed'])
    expect((await calls('onFailed')).map((c) => c.args)).toMatchObject([{ checkoutId: b.checkoutId, wasProcessing: true }])
  })

  test('the sweep reads an on-page bank payment and a pending PayPal capture again too', async () => {
    const { t, post, status, paypalCheckout, later } = setup()
    const bank = await t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'ach', refId: 'o3', email: 'b@example.org' })
    const pi = (await status(bank.checkoutId)).processorCheckoutId!
    await post('/stripe/webhook', await stripe.confirm(pi, 'bank'))
    await stripe.settleBank(pi, false)
    pp.capturesCome('PENDING')
    const { checkoutId, orderId } = await paypalCheckout({ refId: 'o4' })
    await post('/paypal/webhook', pp.approve(orderId))
    pp.captureBecomes(orderId, 'COMPLETED')
    expect([(await status(bank.checkoutId)).status, (await status(checkoutId)).status]).toEqual(['processing', 'processing'])
    later(7 * 60 * 60_000)
    await t.action(internal.paymentsWorker.sweep, {})
    expect([(await status(bank.checkoutId)).status, (await status(checkoutId)).status]).toEqual(['failed', 'paid'])
  })
})

describe('payments waiting on micro-deposits (verifying)', () => {
  const DAY = 24 * 60 * 60_000
  async function verifying(s: ReturnType<typeof setup>, refId: string) {
    const bank = await s.t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'ach', refId, email: 'b@example.org', bankVerification: 'microdeposits' })
    const pi = (await s.status(bank.checkoutId)).processorCheckoutId!
    return { checkoutId: bank.checkoutId, pi, confirmed: await stripe.confirm(pi, 'microdeposits') }
  }

  test('an on-page bank payment confirmed with micro-deposits waits (verifying), the sweep leaves it, and once confirmed it is on its way', async () => {
    const s = setup()
    const { t, post, status, calls, later } = s
    const startedAt = Date.now()
    const bank = await verifying(s, 'o5')
    await post('/stripe/webhook', bank.confirmed)
    expect((await status(bank.checkoutId)).status).toBe('verifying')
    const told = (await calls('onVerifying')).map((c) => c.args)
    expect(told).toMatchObject([
      { checkoutId: bank.checkoutId, paymentRef: bank.pi, verifyUrl: expect.stringMatching(/^https:\/\/payments\.stripe\.com\/microdeposit/), deadline: startedAt + 10 * DAY },
    ])
    expect(told[0].arrivesAt).toBe(stripe.intent(bank.pi).next_action!.verify_with_microdeposits!.arrival_date * 1000)
    later(25 * 60 * 60_000)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await status(bank.checkoutId)).status).toBe('verifying')
    expect(stripe.intent(bank.pi).status).toBe('requires_action')
    await post('/stripe/webhook', await stripe.verifyMicrodeposits(bank.pi))
    expect((await status(bank.checkoutId)).status).toBe('processing')
    expect(await calls('onProcessing')).toHaveLength(1)
    expect(await calls('onFailed')).toHaveLength(0)
  })

  test('a lost requires_action webhook: the sweep finds the payment waiting on micro-deposits and doesn’t cancel it', async () => {
    const s = setup()
    const bank = await verifying(s, 'o6')
    s.later(25 * 60 * 60_000)
    await s.t.action(internal.paymentsWorker.sweep, {})
    expect((await s.status(bank.checkoutId)).status).toBe('verifying')
    expect(stripe.intent(bank.pi).status).toBe('requires_action')
    expect(await s.calls('onVerifying')).toHaveLength(1)
  })

  test('a verification Stripe gave up on (back to needing a method, or canceled) is failed by the six-hourly re-check: verification_expired', async () => {
    const s = setup()
    const a = await verifying(s, 'o7')
    const b = await verifying(s, 'o8')
    await s.post('/stripe/webhook', a.confirmed)
    await s.post('/stripe/webhook', b.confirmed)
    await stripe.microdepositsExpire(a.pi)
    await stripe.microdepositsExpire(b.pi, 'canceled')
    s.later(60 * 60_000)
    await s.t.action(internal.paymentsWorker.sweep, {})
    expect([(await s.status(a.checkoutId)).status, (await s.status(b.checkoutId)).status]).toEqual(['verifying', 'verifying'])
    s.later(6 * 60 * 60_000)
    await s.t.action(internal.paymentsWorker.sweep, {})
    expect([(await s.status(a.checkoutId)).status, (await s.status(b.checkoutId)).status]).toEqual(['failed', 'failed'])
    const failed = (await s.calls('onFailed')).map((c) => c.args)
    expect(failed).toMatchObject([
      { checkoutId: a.checkoutId, declineCode: 'verification_expired', wasProcessing: false, declined: false },
      { checkoutId: b.checkoutId, declineCode: 'verification_expired', wasProcessing: false, declined: false },
    ])
  })

  test('the payment_failed webhook Stripe sends when the deposits time out fails it the same way', async () => {
    const s = setup()
    const a = await verifying(s, 'o9')
    await s.post('/stripe/webhook', a.confirmed)
    await s.post('/stripe/webhook', (await stripe.microdepositsExpire(a.pi))!)
    expect((await s.status(a.checkoutId)).status).toBe('failed')
    expect((await s.calls('onFailed')).map((c) => c.args)).toMatchObject([{ checkoutId: a.checkoutId, declineCode: 'verification_expired' }])
  })

  test('a hosted bank payment (redirect) typed in waits as verifying, the re-check finds it on its way; an embedded one Stripe gave up on fails verification_expired', async () => {
    const s = setup()
    const a = await s.buy({ processor: 'stripe', method: 'ach', refId: 'h1', bankVerification: 'microdeposits' })
    const aSession = (await s.status(a.checkoutId)).processorCheckoutId!
    expect(Object.fromEntries(stripe.calls.findLast((x) => x.path === '/v1/checkout/sessions')!.params)).toMatchObject({ 'payment_method_options[us_bank_account][verification_method]': 'automatic' })
    await s.post('/stripe/webhook', await stripe.pay(aSession, { behaviour: 'microdeposits' }))
    const aPi = (await s.status(a.checkoutId)).paymentRef!
    expect(await s.status(a.checkoutId)).toMatchObject({ status: 'verifying', paymentRef: expect.stringMatching(/^pi_/) })
    expect((await s.calls('onVerifying')).map((c) => c.args)).toMatchObject([{ checkoutId: a.checkoutId, paymentRef: aPi }])
    const b = await s.t.action(api.shop.buyEmbedded, { processor: 'stripe', method: 'ach', refId: 'h2', bankVerification: 'microdeposits' })
    await s.post('/stripe/webhook', await stripe.pay((await s.status(b.checkoutId)).processorCheckoutId!, { behaviour: 'microdeposits' }))
    expect((await s.status(b.checkoutId)).status).toBe('verifying')
    await stripe.verifyMicrodeposits(aPi)
    await stripe.microdepositsExpire((await s.status(b.checkoutId)).paymentRef!)
    s.later(7 * 60 * 60_000)
    await s.t.action(internal.paymentsWorker.sweep, {})
    expect([(await s.status(a.checkoutId)).status, (await s.status(b.checkoutId)).status]).toEqual(['processing', 'failed'])
    expect(await s.calls('onProcessing')).toHaveLength(1)
    expect((await s.calls('onFailed')).map((c) => c.args)).toMatchObject([{ checkoutId: b.checkoutId, declineCode: 'verification_expired', declined: false }])
  })

  test('a hosted payment waiting on micro-deposits settles from its PaymentIntent’s webhooks once the payer confirms, not six hours later', async () => {
    const s = setup()
    const a = await s.buy({ processor: 'stripe', method: 'ach', refId: 'h3', bankVerification: 'microdeposits' })
    await s.post('/stripe/webhook', await stripe.pay((await s.status(a.checkoutId)).processorCheckoutId!, { behaviour: 'microdeposits' }))
    const b = await s.buy({ processor: 'stripe', method: 'ach', refId: 'h4', bankVerification: 'microdeposits' })
    await s.post('/stripe/webhook', await stripe.pay((await s.status(b.checkoutId)).processorCheckoutId!, { behaviour: 'microdeposits' }))
    await s.post('/stripe/webhook', await stripe.verifyMicrodeposits((await s.status(a.checkoutId)).paymentRef!))
    await s.post('/stripe/webhook', (await stripe.microdepositsExpire((await s.status(b.checkoutId)).paymentRef!))!)
    expect([(await s.status(a.checkoutId)).status, (await s.status(b.checkoutId)).status]).toEqual(['processing', 'failed'])
    expect((await s.calls('onFailed')).map((c) => c.args)).toMatchObject([{ checkoutId: b.checkoutId, declineCode: 'verification_expired' }])
  })

  test('a card paying a checkout a verifying one replaced closes the verifying one, cancels its payment at Stripe, and the host hears no failure', async () => {
    const s = setup()
    const card = await s.stripeCheckout({ refId: 'v1' })
    const bank = await s.t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'ach', refId: 'v1', bankVerification: 'microdeposits', replaces: card.checkoutId })
    const pi = (await s.status(bank.checkoutId)).processorCheckoutId!
    await s.post('/stripe/webhook', await stripe.confirm(pi, 'microdeposits'))
    expect((await s.status(bank.checkoutId)).status).toBe('verifying')
    await s.post('/stripe/webhook', await stripe.pay(card.sessionId))
    expect(await s.status(card.checkoutId)).toMatchObject({ status: 'paid' })
    expect((await s.status(bank.checkoutId)).status).toBe('abandoned')
    expect(stripe.intent(pi).status).toBe('canceled')
    await s.post('/stripe/webhook', await stripe.intentEvent(pi))
    s.later(7 * 60 * 60_000)
    await s.t.action(internal.paymentsWorker.sweep, {})
    expect((await s.status(bank.checkoutId)).status).toBe('abandoned')
    expect(await s.calls('onFailed')).toHaveLength(0)
    expect((await s.calls('onAbandoned')).map((c) => [c.args.checkoutId, c.args.reason])).toEqual([[card.checkoutId, 'replaced']])
  })

  test('the return page hears verifying with Stripe’s link and dates, after an on-page press and a hosted session alike', async () => {
    const s = setup()
    const bank = await verifying(s, 'o20')
    await s.post('/stripe/webhook', bank.confirmed)
    const a = await s.buy({ processor: 'stripe', method: 'ach', refId: 'h20', bankVerification: 'microdeposits' })
    const session = (await s.status(a.checkoutId)).processorCheckoutId!
    await s.post('/stripe/webhook', await stripe.pay(session, { behaviour: 'microdeposits' }))
    for (const token of [bank.pi, session]) {
      expect(await s.t.action(api.payments.completeReturn, { processor: 'stripe', token })).toMatchObject({
        status: 'verifying',
        verification: { url: expect.stringMatching(/^https:\/\/payments\.stripe\.com\/microdeposit/), arrivesAt: expect.any(Number), deadline: expect.any(Number) },
      })
    }
  })

  test('a late payment on an expired checkout for the thing closes a hosted verifying one outside its chain; Stripe can’t cancel a session’s PaymentIntent, so money that comes for it is owed back', async () => {
    const s = setup()
    const card = await s.stripeCheckout({ refId: 'v2' })
    await s.post('/stripe/webhook', await stripe.expire(card.sessionId))
    const bank = await s.buy({ processor: 'stripe', method: 'ach', refId: 'v2', bankVerification: 'microdeposits' })
    await s.post('/stripe/webhook', await stripe.pay((await s.status(bank.checkoutId)).processorCheckoutId!, { behaviour: 'microdeposits' }))
    const pi = (await s.status(bank.checkoutId)).paymentRef!
    expect((await s.status(bank.checkoutId)).status).toBe('verifying')
    await s.post('/stripe/webhook', await stripe.pay(card.sessionId))
    expect((await s.status(card.checkoutId)).status).toBe('paid')
    expect((await s.status(bank.checkoutId)).status).toBe('abandoned')
    // Neither call could work, so neither is made; it isn't silent.
    expect(stripe.calls.filter((c) => /\/(cancel|expire)$/.test(c.path))).toEqual([])
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`${bank.checkoutId} .*${pi} can still be confirmed at Stripe`)))
    await s.post('/stripe/webhook', await stripe.intentEvent(pi))
    expect((await s.status(bank.checkoutId)).status).toBe('abandoned')
    expect(await s.calls('onFailed')).toHaveLength(0)
    expect((await s.calls('onAbandoned')).map((c) => [c.args.checkoutId, c.args.reason])).toEqual([[card.checkoutId, 'expired']])
    // The payer confirms the deposits after all: the session's own event brings the money.
    await s.post('/stripe/webhook', await stripe.verifyMicrodeposits(pi))
    await s.post('/stripe/webhook', await stripe.settleBank((await s.status(bank.checkoutId)).processorCheckoutId!, true))
    expect((await s.status(bank.checkoutId)).status).toBe('refund_needed')
    expect((await s.calls('onPaid')).map((c) => c.args.checkoutId)).toEqual([card.checkoutId])
  })

  test('without bankVerification an on-page bank payment stays instant-only', async () => {
    const { t, status } = setup()
    const bank = await t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'ach', refId: 'o10' })
    const pi = (await status(bank.checkoutId)).processorCheckoutId!
    await expect(stripe.confirm(pi, 'microdeposits')).rejects.toThrow('instantly verified bank accounts only')
  })
})

describe('the sweep', () => {
  test('an expired checkout whose session Stripe no longer has (404) is abandoned, not read again for ever', async () => {
    const { t, status, stripeCheckout, later } = setup()
    const a = await stripeCheckout()
    stripe.forget(a.sessionId)
    later(25 * 60 * 60_000)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await status(a.checkoutId)).status).toBe('abandoned')
  })

  test('an on-page checkout nobody paid is abandoned after three hours and the app told why (onAbandoned, expired); one verifying or processing is left and not told', async () => {
    const { t, post, status, calls, later } = setup()
    const left = await t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'card', refId: 'a1', email: 'b@example.org' })
    const waiting = await t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'ach', refId: 'a2', email: 'b@example.org', bankVerification: 'microdeposits' })
    await post('/stripe/webhook', await stripe.confirm((await status(waiting.checkoutId)).processorCheckoutId!, 'microdeposits'))
    const onWay = await t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'ach', refId: 'a3', email: 'b@example.org' })
    await post('/stripe/webhook', await stripe.confirm((await status(onWay.checkoutId)).processorCheckoutId!, 'bank'))
    later(3 * 60 * 60_000 - 60_000)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await status(left.checkoutId)).status).toBe('pending')
    later(2 * 60_000)
    await t.action(internal.paymentsWorker.sweep, {})
    expect(await Promise.all([left, waiting, onWay].map(async (c) => (await status(c.checkoutId)).status))).toEqual(['abandoned', 'verifying', 'processing'])
    expect((await calls('onAbandoned')).map((c) => c.args)).toMatchObject([{ checkoutId: left.checkoutId, ref: { id: 'a1' }, reason: 'expired' }])
  })

  test('a replace whose new start fails still tells the app the old checkout was replaced, which stays the latest it acts on', async () => {
    const { t, calls } = setup()
    const old = await t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'card', refId: 'a4', email: 'b@example.org' })
    stripe.refuse((c) => (c.method === 'POST' && c.path === '/v1/payment_intents' ? Response.json({ error: { message: 'down' } }, { status: 500 }) : undefined))
    await expect(t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'card', refId: 'a4', email: 'c@example.org', replaces: old.checkoutId })).rejects.toThrow()
    stripe.refuse()
    expect((await calls('onAbandoned')).map((c) => [c.args.checkoutId, c.args.reason])).toEqual([[old.checkoutId, 'replaced']])
  })

  test('a PayPal checkout its payer cancels is told to the app as cancelled', async () => {
    const { t, calls } = setup()
    const started = await t.action(api.shop.buyEmbedded, { processor: 'paypal', method: 'card', refId: 'a5' })
    expect(await t.action(api.payments.cancelCheckout, { checkoutId: started.checkoutId })).toEqual({ status: 'abandoned' })
    expect((await calls('onAbandoned')).map((c) => [c.args.checkoutId, c.args.reason])).toEqual([[started.checkoutId, 'cancelled']])
  })

  test('a hosted checkout is told abandoned at Stripe’s expiry, and a PayPal one never approved when the sweep ends it', async () => {
    const { t, post, calls, later, stripeCheckout, paypalCheckout } = setup()
    const a = await stripeCheckout()
    await post('/stripe/webhook', await stripe.expire(a.sessionId))
    const b = await paypalCheckout({ refId: 'p1' })
    later(25 * 60 * 60_000)
    await t.action(internal.paymentsWorker.sweep, {})
    expect((await calls('onAbandoned')).map((c) => [c.args.checkoutId, c.args.reason])).toEqual([
      [a.checkoutId, 'expired'],
      [b.checkoutId, 'expired'],
    ])
  })

  test('a checkout a later press replaced and one its payer cancelled are told with why; one closed because another payment of its chain came first is not told', async () => {
    const { t, post, status, calls } = setup()
    const first = await t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'card', refId: 'r1', email: 'b@example.org' })
    const second = await t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'card', refId: 'r1', email: 'b@example.org', amountCents: 3000 })
    await post('/stripe/webhook', await stripe.confirm((await status(first.checkoutId)).processorCheckoutId!))
    const gone = await t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'card', refId: 'r2', email: 'b@example.org' })
    await t.action(api.payments.cancelCheckout, { checkoutId: gone.checkoutId })
    expect((await calls('onAbandoned')).map((c) => [c.args.checkoutId, c.args.reason])).toEqual([
      [first.checkoutId, 'replaced'],
      [gone.checkoutId, 'cancelled'],
    ])
    expect((await status(second.checkoutId)).status).toBe('abandoned')
  })
})

describe('one payment per thing, late money', () => {
  test('a payment arriving on an expired checkout after another checkout paid the thing is owed back', async () => {
    const { post, status, calls, stripeCheckout } = setup()
    const a = await stripeCheckout()
    await post('/stripe/webhook', await stripe.expire(a.sessionId))
    expect((await status(a.checkoutId)).status).toBe('abandoned')
    const b = await stripeCheckout()
    await post('/stripe/webhook', await stripe.pay(b.sessionId))
    expect((await status(b.checkoutId)).status).toBe('paid')
    await post('/stripe/webhook', await stripe.pay(a.sessionId))
    expect(await status(a.checkoutId)).toMatchObject({ status: 'refund_needed', lastError: 'This was already paid by another payment.' })
    expect(await calls('onPaid')).toHaveLength(1)
  })

  test('a payment waiting on micro-deposits refuses a new start for the same thing, saying why', async () => {
    const { t, post, status } = setup()
    const bank = await t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'ach', refId: 'o11', bankVerification: 'microdeposits' })
    const pi = (await status(bank.checkoutId)).processorCheckoutId!
    await post('/stripe/webhook', await stripe.confirm(pi, 'microdeposits'))
    const sentence = 'This payment is waiting for you to confirm two small deposits in your bank account. Use the link in Stripe’s email to confirm them.'
    await expect(t.action(api.shop.buy, { processor: 'stripe', method: 'card', refId: 'o11' })).rejects.toThrow(sentence)
    await expect(t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'card', refId: 'o11', replaces: bank.checkoutId })).rejects.toThrow(sentence)
    expect((await status(bank.checkoutId)).status).toBe('verifying')
  })
})

describe('forRefPrefix', () => {
  test('lists this app’s checkouts of a ref type whose id starts with the prefix, a page at a time', async () => {
    const { t } = setup()
    const now = Date.now()
    const made = Object.fromEntries(await Promise.all((['a1:x', 'a1:y', 'a10:z', 'b1:x'] as const).map(async (refId) => [refId, await t.mutation(api.host.create, { refId, now })] as const)))
    await t.mutation(api.host.create, { refId: 'a1:other-app', appTag: 'other', now })
    const first = await t.query(api.shop.byPrefix, { type: 'offering', prefix: 'a1:', numItems: 1, cursor: null })
    expect(first.page.map((c) => c.id)).toEqual([made['a1:x']])
    const second = await t.query(api.shop.byPrefix, { type: 'offering', prefix: 'a1:', numItems: 5, cursor: first.continueCursor })
    expect(second.page.map((c) => c.id)).toEqual([made['a1:y']])
    expect(second.isDone).toBe(true)
    const a1 = await t.query(api.shop.byPrefix, { type: 'offering', prefix: 'a1', numItems: 10, cursor: null })
    expect(a1.page.map((c) => c.ref.id)).toEqual(['a10:z', 'a1:x', 'a1:y'])
    expect((await t.query(api.shop.byPrefix, { type: 'bid', prefix: 'a1:', numItems: 10, cursor: null })).page).toEqual([])
  })
})
