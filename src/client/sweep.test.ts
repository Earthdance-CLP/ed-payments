// The sweep's rechecks of refunds left sending and of payments on their way: one the processor can't answer for must not
// hold up the others, and one it no longer has must reach a person.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { app, defined } from '../testing/app.js'
import { fakePaypal, type FakePaypal } from '../testing/fakePaypal.js'
import { fakeStripe, type FakeStripe } from '../testing/fakeStripe.js'

const { api, internal, createTest } = defined
const MIN = 60_000
const HOUR = 60 * MIN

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
  const status = async (id: string) => (await t.query(api.shop.status, { id }))!
  const post = async (path: string, init: RequestInit) => expect((await t.fetch(path, init)).status).toBe(200)
  const sweepAfter = async (ms: number) => {
    vi.setSystemTime(Date.now() + ms)
    await t.action(internal.paymentsWorker.sweep, {})
  }
  /** A charge of a saved method, accepted and on its way: the row has the payment's reference, and no processorCheckoutId. */
  const savedCharge = async (paymentMethodId: string) => {
    const checkoutId = await t.mutation(api.bids.charge, { user: 'u1', bidId: 'b1', paymentMethodId })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    const c = await status(checkoutId)
    expect(c).toMatchObject({ status: 'processing', processorCheckoutId: null })
    return { checkoutId, ref: c.paymentRef! }
  }
  const bankCharge = async () => {
    const { stripeCustomerId } = await t.action(api.bids.setup, { user: 'u1', email: 'u1@example.org' })
    const pm = stripe.saveMethod(stripeCustomerId, 'bank')
    await t.action(api.bids.verify, { user: 'u1', paymentMethodId: pm })
    return await savedCharge(pm)
  }
  const pendingPaypalCharge = async () => {
    const { setupTokenId } = await t.action(api.bids.paypalSetup, { user: 'u1', kind: 'card' })
    pp.approveSetup(setupTokenId, { behaviour: 'pending' })
    return await savedCharge((await t.action(api.bids.paypalSave, { user: 'u1', setupTokenId })).paymentMethodId)
  }
  const openIssues = async () => (await t.run(async (ctx) => await ctx.runQuery(app.components.payments.issues.list, { open: true, paginationOpts: { numItems: 20, cursor: null } }))).page
  return { t, status, post, sweepAfter, bankCharge, pendingPaypalCharge, openIssues }
}

test('refunds Stripe can’t be asked about don’t keep the sweep from the ones after them', async () => {
  const { t, status, post, sweepAfter } = setup()
  const { checkoutId } = await t.action(api.shop.buy, { processor: 'stripe', method: 'card' })
  await post('/stripe/webhook', await stripe.pay((await status(checkoutId)).processorCheckoutId!))
  stripe.refundsCome('pending')
  // One more than a sweep takes, each failing to be read except the last.
  const ids: string[] = []
  for (let i = 0; i < 51; i++) {
    const refundId = await t.mutation(api.shop.requestRefund, { checkoutId, amountCents: 1, reason: 'x' })
    await t.action(api.shop.sendRefund, { refundId, skipApproval: true })
    ids.push(refundId)
  }
  const last = stripe.refunds().at(-1)!
  last.status = 'succeeded'
  stripe.refuse((c) => (c.method === 'GET' && c.path.startsWith('/v1/refunds/') && c.path !== `/v1/refunds/${last.id}` ? Response.json({ error: { message: 'down' } }, { status: 500 }) : undefined))
  await sweepAfter(11 * MIN)
  await sweepAfter(11 * MIN)
  expect((await t.query(api.shop.refundsFor, { checkoutId })).find((r) => r.id === ids.at(-1))).toMatchObject({ status: 'sent' })
})

test('a saved PayPal card’s charge whose answer dies half read is made once: tried again under the same request id, not left to a person', async () => {
  const { t, status, openIssues } = setup()
  const { setupTokenId } = await t.action(api.bids.paypalSetup, { user: 'u1', kind: 'card' })
  pp.approveSetup(setupTokenId)
  const { paymentMethodId } = await t.action(api.bids.paypalSave, { user: 'u1', setupTokenId })
  const requestIds: (string | null)[] = []
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const res = await stripe.fetch(input, init)
    if (init?.method !== 'POST' || !input.endsWith('/v2/checkout/orders')) return res
    requestIds.push(new Headers(init.headers).get('paypal-request-id'))
    return requestIds.length > 1 ? res : new Response(new ReadableStream({ start: (c) => c.error(new DOMException('The operation timed out.', 'TimeoutError')) }), { status: 201 })
  })
  const id = await t.mutation(api.bids.charge, { user: 'u1', bidId: 'b1', paymentMethodId })
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  expect(await status(id)).toMatchObject({ status: 'paid', chargeAttempts: 1 })
  expect(requestIds).toEqual([requestIds[0], requestIds[0]])
  expect(pp.vaultCharges).toHaveLength(1)
  expect(await openIssues()).toEqual([])
})

describe('a saved method’s charge on its way whose last webhook never came is settled by the sweep', () => {
  const told = async (s: ReturnType<typeof setup>) => (await s.t.query(api.host.calls, {})).map((c) => c.name)

  test.each([
    ['paid', true, { status: 'paid', paidCents: 5000 }, 'onPaid'],
    ['bounced', false, { status: 'failed', declineCode: 'insufficient_funds' }, 'onFailed'],
  ])('a Stripe bank account, %s', async (_what, succeeded, expected, callback) => {
    const s = setup()
    const { checkoutId, ref } = await s.bankCharge()
    await stripe.settleBank(ref, succeeded, 'insufficient_funds')
    await s.sweepAfter(8 * HOUR)
    expect(await s.status(checkoutId)).toMatchObject({ ...expected, paymentRef: ref })
    await s.sweepAfter(8 * HOUR)
    expect((await told(s)).filter((n) => n === callback)).toHaveLength(1)
    expect(await s.openIssues()).toEqual([])
  })

  test.each([
    ['completed', 'COMPLETED', { status: 'paid', paidCents: 5000 }, 'onPaid'],
    ['declined', 'DECLINED', { status: 'failed' }, 'onFailed'],
  ] as const)('a PayPal capture that was pending, %s', async (_what, becomes, expected, callback) => {
    const s = setup()
    const { checkoutId, ref } = await s.pendingPaypalCharge()
    pp.captureBecomes(pp.orders()[0].id, becomes)
    await s.sweepAfter(8 * HOUR)
    expect(await s.status(checkoutId)).toMatchObject({ ...expected, paymentRef: ref })
    await s.sweepAfter(8 * HOUR)
    expect((await told(s)).filter((n) => n === callback)).toHaveLength(1)
    expect(await s.openIssues()).toEqual([])
  })

  test('still on its way, it stays processing', async () => {
    const s = setup()
    const { checkoutId } = await s.bankCharge()
    await s.sweepAfter(8 * HOUR)
    expect((await s.status(checkoutId)).status).toBe('processing')
    expect(await s.openIssues()).toEqual([])
  })
})

describe('a payment on its way that the processor no longer has', () => {
  /** Each kind of processing payment: made, taken by the processor, then lost there; `found` brings it back. */
  const kinds = {
    'a hosted Stripe bank payment': async (s: ReturnType<typeof setup>) => {
      const { checkoutId } = await s.t.action(api.shop.buy, { processor: 'stripe', method: 'ach' })
      const id = (await s.status(checkoutId)).processorCheckoutId!
      await s.post('/stripe/webhook', await stripe.pay(id))
      return { checkoutId, path: `/v1/checkout/sessions/${id}` }
    },
    'a Stripe bank payment on the app’s page': async (s: ReturnType<typeof setup>) => {
      const { checkoutId } = await s.t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'ach' })
      const id = (await s.status(checkoutId)).processorCheckoutId!
      await s.post('/stripe/webhook', await stripe.confirm(id, 'bank'))
      return { checkoutId, path: `/v1/payment_intents/${id}` }
    },
    'a pending PayPal capture': async (s: ReturnType<typeof setup>) => {
      pp.capturesCome('PENDING')
      const { checkoutId } = await s.t.action(api.shop.buy, { processor: 'paypal', method: 'card' })
      const id = (await s.status(checkoutId)).processorCheckoutId!
      await s.post('/paypal/webhook', pp.approve(id))
      return { checkoutId, path: `/v2/checkout/orders/${id}` }
    },
    'a charge of a saved Stripe bank account': async (s: ReturnType<typeof setup>) => {
      const { checkoutId, ref } = await s.bankCharge()
      return { checkoutId, path: `/v1/payment_intents/${ref}` }
    },
    'a pending charge of a saved PayPal card': async (s: ReturnType<typeof setup>) => {
      const { checkoutId, ref } = await s.pendingPaypalCharge()
      return { checkoutId, path: `/v2/payments/captures/${ref}` }
    },
  }

  test.each(Object.entries(kinds))('%s: one issue tells a person what to do, the payment stays processing, and it is resolved if the payment is found again', async (_name, make) => {
    const s = setup()
    const { checkoutId, path } = await make(s)
    expect((await s.status(checkoutId)).status).toBe('processing')
    const gone = () => Response.json({ error: { message: 'No such object' } }, { status: 404 })
    stripe.refuse((c) => (c.path === path ? gone() : undefined))
    pp.refuse((c) => (c.path === path ? gone() : undefined))
    await s.sweepAfter(7 * HOUR)
    await s.sweepAfter(7 * HOUR)
    const c = await s.status(checkoutId)
    expect(c.status).toBe('processing')
    const issues = await s.openIssues()
    expect(issues).toMatchObject([{ kind: 'missing_there', checkoutId }])
    // It names the payment to look for, warns that the money may have moved, and says how to end it.
    for (const said of [(c.processorCheckoutId ?? c.paymentRef)!, 'money', 'settleFailed', checkoutId]) expect(issues[0].detail).toContain(said)
    // The nightly comparison finds the same, and neither opens it a second time nor resolves it.
    await s.t.action(internal.paymentsWorker.reconcile, {})
    if (c.processor === 'paypal') expect((await s.openIssues()).map((i) => i.id)).toEqual([issues[0].id])
    stripe.refuse()
    pp.refuse()
    await s.sweepAfter(7 * HOUR)
    expect(await s.openIssues()).toEqual([])
  })
})
