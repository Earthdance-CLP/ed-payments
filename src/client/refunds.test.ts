// Sending refunds against the fake processors: a refund the processor failed is sent again as a new attempt, and nothing
// that arrives afterwards (webhooks about the earlier attempt, the nightly comparison, a lost answer) may send the money twice.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { app, defined } from '../testing/app.js'
import { fakePaypal, type FakePaypal } from '../testing/fakePaypal.js'
import { fakeStripe, type FakeStripe } from '../testing/fakeStripe.js'

const { api, internal, createTest } = defined
const MIN = 60_000

let stripe: FakeStripe
let pp: FakePaypal
/** Set to lose the answer to a refund the processor did make. */
let loseAnswers = false

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2030-01-01T12:00:00Z'))
  pp = fakePaypal()
  stripe = fakeStripe({ fallback: pp.fetch })
  loseAnswers = false
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const res = await stripe.fetch(input, init)
    return loseAnswers && init?.method === 'POST' && /\/refunds?$/.test(input) ? Response.json({ error: { message: 'Gateway timeout' } }, { status: 504 }) : res
  })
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
  const status = async (id: string) => (await t.query(api.shop.status, { id }))!
  const post = async (path: string, init: RequestInit) => {
    const res = await t.fetch(path, init)
    expect(res.status).toBe(200)
    return await res.text()
  }
  const sweep = async () => {
    vi.setSystemTime(Date.now() + 11 * MIN)
    await t.action(internal.paymentsWorker.sweep, {})
  }
  const send = (refundId: string) => t.action(api.shop.sendRefund, { refundId, skipApproval: true })
  const refund = async (id: string) => (await t.run(async (ctx) => await ctx.runQuery(app.components.payments.refunds.get, { refundId: id })))!
  /** What went back in the end: the checkout's count, what the app was told, and the issues left open. */
  const told = async (checkoutId: string) => ({
    refundedCents: (await status(checkoutId)).refundedCents,
    app: (await t.query(api.host.calls, {})).filter((c) => c.name === 'onRefunded').map((c) => Number(c.args.amountCents) * (c.args.reversed ? -1 : 1)),
    issues: (await t.query(api.shop.issues, {})).map((i) => i.kind),
  })
  /** A $25 payment with a $10 refund asked for. */
  const paid = async (processor: 'stripe' | 'paypal') => {
    const { checkoutId } = await t.action(api.shop.buy, { processor, method: 'card' })
    const at = (await status(checkoutId)).processorCheckoutId!
    if (processor === 'stripe') await post('/stripe/webhook', await stripe.pay(at))
    else await post('/paypal/webhook', pp.approve(at))
    const refundId = await t.mutation(api.shop.requestRefund, { checkoutId, amountCents: 1000, reason: 'Chipped' })
    return { checkoutId, refundId, paymentRef: (await status(checkoutId)).paymentRef! }
  }
  /** Stripe took the refund, then failed it (a closed card): its first attempt, now known by its id. */
  const failedAtStripe = async () => {
    const p = await paid('stripe')
    stripe.refundsCome('pending')
    expect(await send(p.refundId)).toBe('sending')
    const first = stripe.refunds()[0].id
    await post('/stripe/webhook', await stripe.refundBecomes(first, 'failed'))
    expect(await refund(p.refundId)).toMatchObject({ status: 'failed', processorRefundId: first })
    stripe.refundsCome('succeeded')
    return { ...p, first }
  }
  return { t, status, post, sweep, send, refund, told, paid, failedAtStripe }
}

/** The refunds that moved money (or still may) at the fake processor. */
const live = () =>
  [...stripe.refunds().filter((r) => r.status !== 'failed' && r.status !== 'canceled'), ...pp.refunds().filter((r) => r.status !== 'FAILED' && r.status !== 'CANCELLED')].map((r) => r.id)

const once = { refundedCents: 1000, app: [1000], issues: [] }

describe('a refund sent again after Stripe failed it', () => {
  test('charge.refunded, which lists the failed attempt too, changes nothing', async () => {
    const { post, send, refund, told, failedAtStripe } = setup()
    const { checkoutId, refundId, paymentRef } = await failedAtStripe()
    expect(await send(refundId)).toBe('sent')
    const [second] = live()
    await post('/stripe/webhook', await stripe.event('charge.refunded', { payment_intent: paymentRef, amount_refunded: 1000 }))
    expect(await refund(refundId)).toMatchObject({ status: 'sent', processorRefundId: second })
    expect(await told(checkoutId)).toEqual(once)
    expect(await send(refundId)).toBe('sent')
    expect(live()).toEqual([second])
  })

  test('the nightly comparison, run twice, changes nothing', async () => {
    const { t, send, refund, told, failedAtStripe } = setup()
    const { checkoutId, refundId } = await failedAtStripe()
    await send(refundId)
    const [second] = live()
    for (let night = 0; night < 2; night++) {
      await t.action(internal.paymentsWorker.reconcile, {})
      expect(await refund(refundId)).toMatchObject({ status: 'sent', processorRefundId: second })
      expect(await told(checkoutId)).toEqual(once)
    }
    expect(live()).toEqual([second])
  })

  test('late events about the failed attempt, while the new one’s answer is lost, leave it to the sweep, which finds the refund made once', async () => {
    const { post, send, refund, told, sweep, failedAtStripe } = setup()
    const { checkoutId, refundId, first } = await failedAtStripe()
    loseAnswers = true
    expect(await send(refundId)).toBe('sending')
    loseAnswers = false
    for (const status of ['pending', 'succeeded', 'failed'] as const) {
      await post('/stripe/webhook', await stripe.refundBecomes(first, status))
      expect(await refund(refundId)).toMatchObject({ status: 'sending', processorRefundId: null })
    }
    await sweep()
    expect(live()).toHaveLength(1)
    expect(await refund(refundId)).toMatchObject({ status: 'sent', processorRefundId: live()[0] })
    expect(await told(checkoutId)).toEqual(once)
  })

  test('late events about the failed attempt, while the new one is pending, don’t fail or finish it', async () => {
    const { post, send, refund, told, failedAtStripe } = setup()
    const { checkoutId, refundId, first } = await failedAtStripe()
    stripe.refundsCome('pending')
    expect(await send(refundId)).toBe('sending')
    const second = live()[0]
    for (const status of ['succeeded', 'failed'] as const) {
      await post('/stripe/webhook', await stripe.refundBecomes(first, status))
      expect(await refund(refundId)).toMatchObject({ status: 'sending', processorRefundId: second })
    }
    await post('/stripe/webhook', await stripe.refundBecomes(second, 'succeeded'))
    expect(await refund(refundId)).toMatchObject({ status: 'sent', processorRefundId: second })
    expect(await told(checkoutId)).toEqual(once)
    expect(live()).toEqual([second])
  })

  test('an event about the failed attempt that says it succeeded, arriving out of order, doesn’t count it', async () => {
    const { post, refund, told, failedAtStripe } = setup()
    const { checkoutId, refundId, first } = await failedAtStripe()
    await post('/stripe/webhook', await stripe.refundBecomes(first, 'succeeded'))
    expect(await refund(refundId)).toMatchObject({ status: 'failed' })
    expect(await told(checkoutId)).toEqual({ refundedCents: 0, app: [], issues: [] })
  })

  test('a refund of the same amount made in the dashboard is its own', async () => {
    const { t, post, send, told, failedAtStripe } = setup()
    const { checkoutId, refundId, paymentRef } = await failedAtStripe()
    await send(refundId)
    const { charge } = await stripe.refundInDashboard(paymentRef, 1000)
    await post('/stripe/webhook', charge)
    expect(await told(checkoutId)).toEqual({ refundedCents: 2000, app: [1000, 1000], issues: [] })
    expect((await t.query(api.shop.refundsFor, { checkoutId })).map((r) => `${r.origin} ${r.status}`)).toEqual(['requested sent', 'external sent'])
  })

  test('marked done by hand instead, the failed attempt’s id isn’t taken for the hand refund’s', async () => {
    const { t, post, refund, told, failedAtStripe } = setup()
    const { checkoutId, refundId, paymentRef } = await failedAtStripe()
    await t.run(async (ctx) => await ctx.runMutation(app.components.payments.refunds.markManual, { refundId, by: 'admin', now: Date.now() }))
    const { refund: byHand, charge } = await stripe.refundInDashboard(paymentRef, 1000)
    await post('/stripe/webhook', charge)
    expect(await refund(refundId)).toMatchObject({ status: 'manual', processorRefundId: byHand.id })
    expect(await told(checkoutId)).toEqual(once)
  })
})

describe('a refund whose answer was lost', () => {
  test('is found at Stripe, not made again, though Stripe has forgotten its key (it keeps one a day)', async () => {
    const { send, refund, told, sweep, paid } = setup()
    const { checkoutId, refundId } = await paid('stripe')
    loseAnswers = true
    expect(await send(refundId)).toBe('sending')
    loseAnswers = false
    stripe.forgetKeys()
    await sweep()
    expect(live()).toHaveLength(1)
    expect(await refund(refundId)).toMatchObject({ status: 'sent', processorRefundId: live()[0] })
    expect(await told(checkoutId)).toEqual(once)
  })

  test('is found on PayPal’s order, not made again, though PayPal has forgotten its request id', async () => {
    const { send, refund, told, sweep, paid } = setup()
    const { checkoutId, refundId } = await paid('paypal')
    loseAnswers = true
    expect(await send(refundId)).toBe('sending')
    loseAnswers = false
    pp.forgetRequestIds()
    await sweep()
    expect(live()).toHaveLength(1)
    expect(await refund(refundId)).toMatchObject({ status: 'sent', processorRefundId: live()[0] })
    expect(await told(checkoutId)).toEqual(once)
  })

  test('stays sending, with nothing sent, while the processor can’t say whether it was made', async () => {
    const { send, refund, sweep, paid } = setup()
    const { refundId } = await paid('stripe')
    loseAnswers = true
    await send(refundId)
    loseAnswers = false
    stripe.forgetKeys()
    stripe.refuse((c) => (c.method === 'GET' && c.path === '/v1/refunds' ? Response.json({ error: { message: 'down' } }, { status: 503 }) : undefined))
    await sweep()
    expect(await refund(refundId)).toMatchObject({ status: 'sending' })
    expect(live()).toHaveLength(1)
  })
})

describe('a refund whose answer was lost, and which failed before the sweep asked again', () => {
  test('Stripe: its key replays the first answer (succeeded), but it is read again and recorded as failed; sent again, it is paid once', async () => {
    const { post, send, refund, told, sweep, failedAtStripe } = setup()
    const { checkoutId, refundId } = await failedAtStripe()
    loseAnswers = true
    expect(await send(refundId)).toBe('sending')
    loseAnswers = false
    const [second] = live()
    await post('/stripe/webhook', await stripe.refundBecomes(second, 'failed'))
    // While it can't be read, nobody knows how it stands.
    stripe.refuse((c) => (c.path === `/v1/refunds/${second}` ? Response.json({ error: { message: 'No' } }, { status: 403 }) : undefined))
    await sweep()
    expect(await refund(refundId)).toMatchObject({ status: 'sending' })
    stripe.refuse()
    await sweep()
    expect(await refund(refundId)).toMatchObject({ status: 'failed', processorRefundId: second })
    expect(await told(checkoutId)).toEqual({ refundedCents: 0, app: [], issues: [] })
    expect(await send(refundId)).toBe('sent')
    expect(live()).toHaveLength(1)
    expect(await told(checkoutId)).toEqual(once)
  })

  test('PayPal: the same', async () => {
    const { send, refund, told, sweep, paid } = setup()
    const { checkoutId, refundId } = await paid('paypal')
    loseAnswers = true
    expect(await send(refundId)).toBe('sending')
    loseAnswers = false
    const [first] = live()
    pp.refundBecomes(first, 'FAILED')
    await sweep()
    expect(await refund(refundId)).toMatchObject({ status: 'failed', processorRefundId: first })
    expect(await told(checkoutId)).toEqual({ refundedCents: 0, app: [], issues: [] })
    expect(await send(refundId)).toBe('sent')
    expect(live()).toHaveLength(1)
    expect(await told(checkoutId)).toEqual(once)
  })
})

test.each(['stripe', 'paypal'] as const)('%s refusing the look for a refund already made (403) isn’t it refusing the refund: it stays sending, then is found', async (processor) => {
  const { send, refund, told, sweep, paid } = setup()
  const { checkoutId, refundId } = await paid(processor)
  loseAnswers = true
  expect(await send(refundId)).toBe('sending')
  loseAnswers = false
  const no = (c: { method: string; path: string }) =>
    c.method === 'GET' && (c.path === '/v1/refunds' || c.path.startsWith('/v2/checkout/orders/')) ? Response.json({ name: 'NOT_AUTHORIZED', error: { message: 'No' } }, { status: 403 }) : undefined
  stripe.refuse(no)
  pp.refuse(no)
  await sweep()
  expect(await refund(refundId)).toMatchObject({ status: 'sending', attempts: 0 })
  stripe.refuse()
  pp.refuse()
  await sweep()
  expect(await refund(refundId)).toMatchObject({ status: 'sent', processorRefundId: live()[0] })
  expect(live()).toHaveLength(1)
  expect(await told(checkoutId)).toEqual(once)
})

test('PayPal: a refund sent again after PayPal failed it isn’t undone by the order comparison, which lists both', async () => {
  const { t, send, refund, told, sweep, paid } = setup()
  const { checkoutId, refundId } = await paid('paypal')
  pp.refundsCome('PENDING')
  expect(await send(refundId)).toBe('sending')
  const first = pp.refunds()[0].id
  pp.refundBecomes(first, 'FAILED')
  await sweep()
  expect(await refund(refundId)).toMatchObject({ status: 'failed', processorRefundId: first })
  pp.refundsCome('COMPLETED')
  expect(await send(refundId)).toBe('sent')
  const [second] = live()
  for (let night = 0; night < 2; night++) {
    await t.action(internal.paymentsWorker.reconcile, {})
    expect(await refund(refundId)).toMatchObject({ status: 'sent', processorRefundId: second })
    expect(await told(checkoutId)).toEqual(once)
  }
  expect(await send(refundId)).toBe('sent')
  expect(live()).toEqual([second])
})
