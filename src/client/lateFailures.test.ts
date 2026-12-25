// Word that a payment failed can come late and out of order: it fails a payment on its way only when the processor still
// says so.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defined } from '../testing/app.js'
import { fakePaypal, type FakePaypal } from '../testing/fakePaypal.js'
import { fakeStripe, type FakeStripe } from '../testing/fakeStripe.js'

const { api, createTest } = defined
let stripe: FakeStripe
let pp: FakePaypal

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2030-01-01T12:00:00Z'))
  pp = fakePaypal()
  stripe = fakeStripe({ fallback: pp.fetch })
  vi.stubGlobal('fetch', stripe.fetch)
  for (const level of ['warn', 'error', 'info'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function setup() {
  const t = createTest()
  const status = async (id: string) => (await t.query(api.shop.status, { id }))!
  const names = async () => (await t.query(api.host.calls, {})).map((c) => c.name)
  const post = async (path: string, init: RequestInit) => {
    const res = await t.fetch(path, init)
    return { status: res.status, text: await res.text() }
  }
  const onPage = async (o: { method?: 'card' | 'ach'; processor?: 'stripe' | 'paypal'; bankVerification?: 'microdeposits' } = {}) => {
    const { checkoutId } = await t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'ach', ...o })
    return { checkoutId, token: (await status(checkoutId)).processorCheckoutId! }
  }
  /** A charge of a saved bank account, accepted by the bank: processing. */
  const bankCharge = async () => {
    const { stripeCustomerId } = await t.action(api.bids.setup, { user: 'u1', email: 'u1@example.org' })
    const pm = stripe.saveMethod(stripeCustomerId, 'bank')
    await t.action(api.bids.verify, { user: 'u1', paymentMethodId: pm })
    const checkoutId = await t.mutation(api.bids.charge, { user: 'u1', bidId: 'b1', paymentMethodId: pm })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    return { checkoutId, pi: (await status(checkoutId)).paymentRef! }
  }
  return { t, status, names, post, onPage, bankCharge }
}

/** Stripe's payment_failed for an earlier attempt on a PaymentIntent, whatever has happened to it since. */
const earlierFailure = (pi: string) =>
  stripe.event('payment_intent.payment_failed', {
    ...stripe.intent(pi),
    status: 'requires_payment_method',
    last_payment_error: { code: 'card_declined', decline_code: 'generic_decline', message: 'Your card was declined.' },
  })

describe('Stripe: a late payment_intent.payment_failed', () => {
  test('an earlier try’s decline doesn’t fail a bank payment on its way, and a new start for the thing still refuses', async () => {
    const s = setup()
    const { checkoutId, token } = await s.onPage()
    const declined = await stripe.confirm(token, 'decline')
    await s.post('/stripe/webhook', await stripe.confirm(token, 'bank'))
    expect((await s.status(checkoutId)).status).toBe('processing')
    expect(await s.post('/stripe/webhook', declined)).toEqual({ status: 200, text: 'handled' })
    expect((await s.status(checkoutId)).status).toBe('processing')
    expect(await s.names()).toEqual(['onProcessing'])
    await expect(s.onPage()).rejects.toThrow('A payment for this is already on its way.')
  })

  test('nor one waiting on micro-deposits', async () => {
    const s = setup()
    const { checkoutId, token } = await s.onPage({ bankVerification: 'microdeposits' })
    const declined = await stripe.confirm(token, 'decline')
    await s.post('/stripe/webhook', await stripe.confirm(token, 'microdeposits'))
    expect((await s.status(checkoutId)).status).toBe('verifying')
    await s.post('/stripe/webhook', declined)
    expect((await s.status(checkoutId)).status).toBe('verifying')
    expect(await s.names()).toEqual(['onVerifying'])
  })

  test('nor a saved bank account’s charge on its way; one paid meanwhile is settled as paid', async () => {
    const s = setup()
    const { checkoutId, pi } = await s.bankCharge()
    expect((await s.status(checkoutId)).status).toBe('processing')
    await s.post('/stripe/webhook', await earlierFailure(pi))
    expect((await s.status(checkoutId)).status).toBe('processing')
    await stripe.settleBank(pi, true)
    await s.post('/stripe/webhook', await earlierFailure(pi))
    expect((await s.status(checkoutId)).status).toBe('paid')
    expect(await s.names()).toEqual(['onProcessing', 'onPaid'])
  })

  test('nor is a charge failed by word of another PaymentIntent of it', async () => {
    const s = setup()
    const { checkoutId, pi } = await s.bankCharge()
    const other = stripe.event('payment_intent.payment_failed', {
      ...stripe.intent(pi),
      id: 'pi_earlier_try',
      status: 'requires_payment_method',
      last_payment_error: { message: 'Your card was declined.' },
    })
    expect(await s.post('/stripe/webhook', await other)).toEqual({ status: 200, text: 'ignored' })
    expect((await s.status(checkoutId)).status).toBe('processing')
  })

  test('the bank payment’s own failure fails it at once, with the bank’s reason, on the page and for a saved account', async () => {
    const s = setup()
    const page = await s.onPage()
    const declined = await stripe.confirm(page.token, 'decline')
    await s.post('/stripe/webhook', await stripe.confirm(page.token, 'bank'))
    const bounced = await stripe.settleBank(page.token, false, 'insufficient_funds')
    // The earlier try's event, first: the payment has failed at Stripe by now, for the reason Stripe gives now.
    await s.post('/stripe/webhook', declined)
    expect(await s.status(page.checkoutId)).toMatchObject({ status: 'failed', lastError: 'The customer’s bank account could not be debited.', declineCode: 'insufficient_funds' })
    await s.post('/stripe/webhook', bounced)
    const saved = await s.bankCharge()
    await s.post('/stripe/webhook', await stripe.settleBank(saved.pi, false, 'insufficient_funds'))
    expect(await s.status(saved.checkoutId)).toMatchObject({ status: 'failed', declineCode: 'insufficient_funds' })
    expect(await s.names()).toEqual(['onProcessing', 'onFailed', 'onProcessing', 'onFailed'])
  })

  test('a bounced payment whose payer is already trying a card (3-D Secure) has failed; the card going through still pays it', async () => {
    const s = setup()
    const { checkoutId, token } = await s.onPage()
    await s.post('/stripe/webhook', await stripe.confirm(token, 'bank'))
    const bounced = await stripe.settleBank(token, false)
    stripe.refuse((c) => (c.method === 'GET' ? Response.json({ ...stripe.intent(token), status: 'requires_action', next_action: { type: 'use_stripe_sdk' }, last_payment_error: null }) : undefined))
    await s.post('/stripe/webhook', bounced)
    expect(await s.status(checkoutId)).toMatchObject({ status: 'failed', lastError: 'The customer’s bank account could not be debited.' })
    stripe.refuse()
    await s.post('/stripe/webhook', await stripe.confirm(token, 'ok'))
    expect((await s.status(checkoutId)).status).toBe('paid')
  })

  test('when Stripe can’t be read the webhook answers 500 and changes nothing, so Stripe sends it again', async () => {
    const s = setup()
    const { checkoutId, pi } = await s.bankCharge()
    const bounced = await stripe.settleBank(pi, false)
    stripe.refuse((c) => (c.method === 'GET' ? Response.json({ error: { type: 'api_error', message: 'Down' } }, { status: 503 }) : undefined))
    expect((await s.post('/stripe/webhook', bounced)).status).toBe(500)
    expect((await s.status(checkoutId)).status).toBe('processing')
    stripe.refuse()
    expect(await s.post('/stripe/webhook', bounced)).toEqual({ status: 200, text: 'handled' })
    expect((await s.status(checkoutId)).status).toBe('failed')
  })
})

describe('PayPal: a late PAYMENT.CAPTURE.DECLINED', () => {
  test('for an order the checkout moved on from doesn’t fail the pending capture of its new order', async () => {
    const s = setup()
    const { checkoutId, token: oldOrder } = await s.onPage({ processor: 'paypal', method: 'card' })
    pp.approveWithCard(oldOrder)
    pp.capturesCome('DECLINED')
    expect(await s.t.action(api.shop.back, { processor: 'paypal', token: oldOrder })).toMatchObject({ status: 'pending', reordered: true })
    const newOrder = (await s.status(checkoutId)).processorCheckoutId!
    pp.approveWithCard(newOrder)
    pp.capturesCome('PENDING')
    expect(await s.t.action(api.shop.back, { processor: 'paypal', token: newOrder })).toMatchObject({ status: 'processing' })
    expect(await s.post('/paypal/webhook', pp.captureEvent(oldOrder, 'PAYMENT.CAPTURE.DECLINED'))).toEqual({ status: 200, text: 'handled' })
    expect((await s.status(checkoutId)).status).toBe('processing')
    expect(await s.names()).toEqual(['onProcessing'])
    // Its own capture declined after all: failed.
    pp.captureBecomes(newOrder, 'DECLINED')
    await s.post('/paypal/webhook', pp.captureEvent(newOrder, 'PAYMENT.CAPTURE.DECLINED'))
    expect((await s.status(checkoutId)).status).toBe('failed')
  })

  test('for an earlier capture of the same order doesn’t fail the one on its way', async () => {
    const s = setup()
    const { checkoutId } = await s.t.action(api.shop.buyEmbedded, { processor: 'paypal', method: 'card' })
    const orderId = (await s.status(checkoutId)).processorCheckoutId!
    pp.capturesCome('PENDING')
    await s.post('/paypal/webhook', pp.approve(orderId))
    expect((await s.status(checkoutId)).status).toBe('processing')
    const earlier = {
      id: 'FAKECAPEARLIER',
      status: 'DECLINED',
      custom_id: `test:${checkoutId}`,
      amount: { currency_code: 'USD', value: '25.00' },
      supplementary_data: { related_ids: { order_id: orderId } },
    }
    expect(await s.post('/paypal/webhook', pp.event('PAYMENT.CAPTURE.DECLINED', earlier))).toEqual({ status: 200, text: 'handled' })
    expect((await s.status(checkoutId)).status).toBe('processing')
    expect(await s.names()).toEqual(['onProcessing'])
  })
})
