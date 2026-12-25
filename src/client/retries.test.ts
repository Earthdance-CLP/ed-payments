// Paying a declined charge on the app's page follows the rules an on-page start has: a start that died is resumed, a PayPal
// order that takes no other card is replaced, and only one payment of the retry can ever be paid.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { app, defined } from '../testing/app.js'
import { fakePaypal, type FakePaypal } from '../testing/fakePaypal.js'
import { fakeStripe, type FakeStripe } from '../testing/fakeStripe.js'

const { api, createTest } = defined
const pay = app.components.payments
const MIN = 60_000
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

/** A bid whose saved card was declined, for its buyer to pay on the page. */
async function declinedBid() {
  const t = createTest()
  const status = async (id: string) => (await t.query(api.shop.status, { id }))!
  const names = async () => (await t.query(api.host.calls, {})).map((c) => c.name)
  const { stripeCustomerId } = await t.action(api.bids.setup, { user: 'u1', email: 'u1@example.org' })
  const pm = stripe.saveMethod(stripeCustomerId, 'decline')
  await t.action(api.bids.verify, { user: 'u1', paymentMethodId: pm })
  const id = await t.mutation(api.bids.charge, { user: 'u1', bidId: 'b1', paymentMethodId: pm })
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  expect((await status(id)).status).toBe('failed')
  const viaStripe = () => t.action(api.bids.retry, { checkoutId: id })
  const viaPaypal = () => t.action(api.bids.retryPaypal, { checkoutId: id })
  const back = (token: string) => t.action(api.payments.completeReturn, { processor: 'paypal', token })
  /** A retry whose action died after making its row, before the processor was asked (or its answer kept). */
  const died = async (processor: 'stripe' | 'paypal') => {
    const dead = async (_input: string, _init?: RequestInit): Promise<Response> => await new Promise(() => {})
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) =>
      init?.method === 'POST' && /payment_intents$|checkout\/orders$/.test(input) ? await dead(input, init) : await stripe.fetch(input, init),
    )
    void (processor === 'stripe' ? viaStripe() : viaPaypal())
    const row = async () => (await t.run(async (ctx) => await ctx.runQuery(pay.checkouts.retriesOf, { id }))).find((r) => r.status === 'created')
    await vi.waitFor(async () => expect(await row()).toBeTruthy())
    vi.stubGlobal('fetch', stripe.fetch)
    return (await row())!.id
  }
  return { t, id, status, names, viaStripe, viaPaypal, back, died }
}

/** Holds the first call that makes a payment at the processor until released. */
function holdFirst(path: RegExp) {
  let release = () => {}
  const gate = new Promise<void>((r) => (release = r))
  let held = false
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    if (!held && init?.method === 'POST' && path.test(input)) {
      held = true
      await gate
    }
    return await stripe.fetch(input, init)
  })
  return { release: () => release(), held: () => vi.waitFor(() => expect(held).toBe(true)) }
}

const orders = () => pp.calls.filter((c) => c.method === 'POST' && c.path === '/v2/checkout/orders')
const intents = () => stripe.paymentIntents().filter((pi) => pi.status !== 'canceled')
const spent = () =>
  pp.refuse((c) => (c.path.endsWith('/capture') ? Response.json({ name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'MAX_NUMBER_OF_PAYMENT_ATTEMPTS_EXCEEDED' }] }, { status: 422 }) : undefined))

describe('a retry whose start died', () => {
  test.each(['stripe', 'paypal'] as const)('%s: the next press starts the same one again and pays it', async (processor) => {
    const s = await declinedBid()
    const dead = await s.died(processor)
    if (processor === 'stripe') {
      const again = await s.viaStripe()
      expect(again.checkoutId).toBe(dead)
      expect(await s.t.fetch('/stripe/webhook', await stripe.confirm((await s.status(dead)).processorCheckoutId!))).toMatchObject({ status: 200 })
    } else {
      const again = await s.viaPaypal()
      expect(again).toMatchObject({ checkoutId: dead, embedded: { returnUrl: `https://app.example.org/bids/paid?token=${again.embedded.orderId}` } })
      pp.approve(again.embedded.orderId)
      await s.back(again.embedded.orderId)
    }
    expect((await s.status(dead)).status).toBe('paid')
  })

  test('the other processor is asked for: told to wait while it may still be starting, then it is closed and the new one started', async () => {
    const s = await declinedBid()
    const dead = await s.died('stripe')
    await expect(s.viaPaypal()).rejects.toThrow('This payment is still starting. Please try again in a moment.')
    vi.setSystemTime(Date.now() + MIN + 1)
    const viaPaypal = await s.viaPaypal()
    expect((await s.status(dead)).status).toBe('abandoned')
    pp.approve(viaPaypal.embedded.orderId)
    expect(await s.back(viaPaypal.embedded.orderId)).toMatchObject({ status: 'paid' })
  })

  test('two presses at once get the same PaymentIntent', async () => {
    const s = await declinedBid()
    const first = holdFirst(/payment_intents$/)
    const slow = s.viaStripe()
    await first.held()
    const quick = await s.viaStripe()
    first.release()
    expect(await slow).toEqual(quick)
    expect(intents().filter((pi) => pi.metadata?.checkoutId === quick.checkoutId)).toHaveLength(1)
  })

  test.each(['stripe', 'paypal'] as const)('%s: one closed by a later press while it started is never handed to its payer', async (processor) => {
    const s = await declinedBid()
    const first = holdFirst(/payment_intents$|checkout\/orders$/)
    const slow = processor === 'stripe' ? s.viaStripe() : s.viaPaypal()
    const refused = expect(slow).rejects.toThrow('couldn’t start the payment just now')
    await first.held()
    vi.setSystemTime(Date.now() + MIN + 1)
    const other = processor === 'stripe' ? await s.viaPaypal() : await s.viaStripe()
    first.release()
    await refused
    expect((await s.status(other.checkoutId)).status).toBe('pending')
  })
})

describe('a retry whose PayPal order takes no other card', () => {
  test('a card declined at the capture: a new order under the same checkout, handed to the next press; the old one’s word fails nothing', async () => {
    const s = await declinedBid()
    const before = await s.names()
    const first = await s.viaPaypal()
    const oldOrder = first.embedded.orderId
    pp.approveWithCard(oldOrder)
    pp.capturesCome('DECLINED')
    expect(await s.back(oldOrder)).toMatchObject({ status: 'pending', declined: true, reordered: true })
    pp.capturesCome('COMPLETED')
    expect((await s.t.fetch('/paypal/webhook', pp.captureEvent(oldOrder, 'PAYMENT.CAPTURE.DECLINED'))).status).toBe(200)
    // The page asking about the old order again hears the same.
    expect(await s.back(oldOrder)).toMatchObject({ status: 'pending', declined: true, reordered: true })
    const again = await s.viaPaypal()
    expect(again.checkoutId).toBe(first.checkoutId)
    expect(again.embedded.orderId).not.toBe(oldOrder)
    expect(again.embedded.returnUrl).toBe(`https://app.example.org/bids/paid?token=${again.embedded.orderId}`)
    expect(await s.names()).toEqual(before)
    pp.approve(again.embedded.orderId)
    expect(await s.back(again.embedded.orderId)).toMatchObject({ status: 'paid' })
    expect(pp.calls.filter((c) => c.path === `/v2/checkout/orders/${oldOrder}/capture`)).toHaveLength(1)
  })

  test('too many tries on it: the same', async () => {
    const s = await declinedBid()
    const first = await s.viaPaypal()
    pp.approve(first.embedded.orderId)
    spent()
    expect(await s.back(first.embedded.orderId)).toMatchObject({ status: 'pending', reordered: true })
    pp.refuse()
    const again = await s.viaPaypal()
    expect(again.checkoutId).toBe(first.checkoutId)
    expect(again.embedded.orderId).not.toBe(first.embedded.orderId)
  })

  test('the re-order failed at the time: the next press makes it', async () => {
    const s = await declinedBid()
    const first = await s.viaPaypal()
    pp.approveWithCard(first.embedded.orderId)
    pp.capturesCome('DECLINED')
    pp.refuse((c) => (c.method === 'POST' && c.path === '/v2/checkout/orders' ? Response.json({ name: 'INTERNAL_SERVER_ERROR' }, { status: 500 }) : undefined))
    await s.back(first.embedded.orderId)
    pp.refuse()
    pp.capturesCome('COMPLETED')
    const again = await s.viaPaypal()
    expect(again.checkoutId).toBe(first.checkoutId)
    expect(again.embedded.orderId).not.toBe(first.embedded.orderId)
  })

  test('Stripe is chosen instead: the PayPal one is closed and its new order never captured', async () => {
    const s = await declinedBid()
    const first = await s.viaPaypal()
    pp.approveWithCard(first.embedded.orderId)
    pp.capturesCome('DECLINED')
    await s.back(first.embedded.orderId)
    pp.capturesCome('COMPLETED')
    const newOrder = (await s.status(first.checkoutId)).processorCheckoutId!
    await s.viaStripe()
    expect((await s.status(first.checkoutId)).status).toBe('abandoned')
    pp.approve(newOrder)
    await s.back(newOrder)
    expect(pp.calls.filter((c) => c.path === `/v2/checkout/orders/${newOrder}/capture`)).toHaveLength(0)
  })
})

test('a PayPal retry being captured right now isn’t closed for a Stripe one', async () => {
  const s = await declinedBid()
  const first = await s.viaPaypal()
  pp.approve(first.embedded.orderId)
  pp.declineNextCapture()
  expect(await s.back(first.embedded.orderId)).toMatchObject({ declined: true })
  // The payer approved again, and the capture is on its way to PayPal.
  await s.t.run(async (ctx) => void (await ctx.runMutation(pay.checkouts.claimCapture, { id: first.checkoutId, now: Date.now() })))
  await expect(s.viaStripe()).rejects.toThrow('This payment is already being processed.')
  expect((await s.status(first.checkoutId)).status).toBe('pending')
  expect(intents().filter((pi) => pi.status === 'requires_payment_method' && !pi.last_payment_error)).toHaveLength(0)
})

test('the retry of a schedule’s charge is re-ordered as a plain payment: it saves no method for the schedule', async () => {
  const t = createTest()
  const { stripeCustomerId } = await t.action(api.monthly.setup, { donor: 'd1' })
  const pm = stripe.saveMethod(stripeCustomerId, 'decline')
  await t.action(api.monthly.verify, { donor: 'd1', paymentMethodId: pm })
  const { checkoutId, scheduleId } = await t.mutation(api.monthly.start, { donor: 'd1', paymentMethodId: pm })
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  const retry = await t.action(api.bids.retryPaypal, { checkoutId: checkoutId! })
  expect(await t.query(api.shop.status, { id: retry.checkoutId })).toMatchObject({ kind: 'onSession', scheduleId })
  pp.approveWithCard(retry.embedded.orderId)
  pp.capturesCome('DECLINED')
  expect(await t.action(api.payments.completeReturn, { processor: 'paypal', token: retry.embedded.orderId })).toMatchObject({ reordered: true })
  expect(orders()).toHaveLength(2)
  for (const o of orders()) expect(JSON.stringify(o.body)).not.toContain('vault')
})
