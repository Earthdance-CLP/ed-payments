// The nightly comparison when a processor's word needs reading twice: PayPal's denied and pending transactions, and a read
// that fails, which must neither hide the payments after it nor let the night look complete.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { app, defined, payments } from '../testing/app.js'
import { fakePaypal, type FakePaypal } from '../testing/fakePaypal.js'
import { fakeStripe, type FakeStripe } from '../testing/fakeStripe.js'
import type { ReconcileResult } from './reconcile.js'

const { api, createTest } = defined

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
  const reconcile = (): Promise<ReconcileResult> => t.action(async (ctx) => await payments.reconcile(ctx))
  /** Past the minute the search leaves out at its end. */
  const reconcileLater = () => {
    vi.setSystemTime(Date.now() + 5 * 60_000)
    return reconcile()
  }
  const openIssues = async () => (await t.query(api.shop.issues, {})).filter((i) => i.resolvedAt === null).map((i) => i.detail)
  const start = async (o: { processor: 'stripe' | 'paypal'; method: 'card' | 'ach'; refId: string }) => {
    const { checkoutId } = await t.action(api.shop.buy, o)
    return { checkoutId, at: (await status(checkoutId)).processorCheckoutId! }
  }
  return { t, status, post, reconcile, reconcileLater, openIssues, start }
}

const down = () => Response.json({ error: { message: 'down' } }, { status: 500 })

describe('PayPal’s Transaction Search', () => {
  test('a declined capture (D) isn’t an unrecorded payment, and an issue once opened for one is resolved', async () => {
    const { t, post, reconcileLater, openIssues, start } = setup()
    pp.enableSearch()
    pp.capturesCome('DECLINED')
    const { at } = await start({ processor: 'paypal', method: 'card', refId: 'o1' })
    await post('/paypal/webhook', pp.approve(at))
    const capture = pp.order(at).purchase_units![0].payments!.captures![0].id
    await t.run(
      async (ctx) => await ctx.runMutation(app.components.payments.issues.sync, { key: capture, processor: 'paypal', found: [{ kind: 'missing_here', detail: 'as before' }], now: Date.now() }),
    )
    await reconcileLater()
    expect(await openIssues()).toEqual([])
  })

  test('a pending capture (P) nobody here knows is said to be pending, a completed one (S) is a payment', async () => {
    const { reconcileLater, openIssues } = setup()
    pp.enableSearch()
    pp.capturedElsewhere('test', 'lost1', 1200)
    const waiting = pp.capturedElsewhere('test', 'lost2', 1300)
    pp.captureBecomes(pp.orders().find((o) => o.purchase_units?.[0]?.payments?.captures?.[0]?.id === waiting)!.id, 'PENDING')
    await reconcileLater()
    expect(await openIssues()).toEqual([
      expect.stringMatching(/^PayPal has a payment of \$12\.00 .* isn’t recorded here\.$/),
      expect.stringMatching(/^PayPal has a pending payment of \$13\.00 .* isn’t recorded here\.$/),
    ])
  })
})

describe('a read that fails skips only its own payment, and the night says it wasn’t whole', () => {
  test('Stripe: one bank payment’s PaymentIntent; the next one’s bounce is still found', async () => {
    const { status, post, reconcile, openIssues, start } = setup()
    const sessions = [await start({ processor: 'stripe', method: 'ach', refId: 'o1' }), await start({ processor: 'stripe', method: 'ach', refId: 'o2' })]
    for (const s of sessions) await post('/stripe/webhook', await stripe.pay(s.at))
    await stripe.settleBank(sessions[0].at, false)
    await stripe.settleBank(sessions[1].at, false)
    // The list is newest first, so the last one started is read first.
    const pi = (await status(sessions[1].checkoutId)).paymentRef!
    stripe.refuse((c) => (c.path === `/v1/payment_intents/${pi}` ? down() : undefined))
    expect(await reconcile()).toMatchObject({ errors: 1, truncated: true })
    expect(await openIssues()).toEqual(['A bowl is processing here, but Stripe’s bank payment failed.'])
    stripe.refuse()
    expect(await reconcile()).toMatchObject({ errors: 0, truncated: false })
  })

  test('Stripe: one payment’s refunds; the next payment’s total is still compared', async () => {
    const { t, status, post, reconcile, openIssues, start } = setup()
    const refs: string[] = []
    for (const refId of ['o1', 'o2']) {
      const s = await start({ processor: 'stripe', method: 'card', refId })
      await post('/stripe/webhook', await stripe.pay(s.at))
      refs.push((await status(s.checkoutId)).paymentRef!)
      await t.action(api.shop.sendRefund, { refundId: await t.mutation(api.shop.requestRefund, { checkoutId: s.checkoutId, amountCents: 500, reason: 'x' }), skipApproval: true })
    }
    // Stripe comes to say it refunded more than the $5 sent from here.
    for (const r of stripe.refunds()) r.amount = 700
    stripe.refuse((c) => (c.path === '/v1/refunds' && c.params.get('payment_intent') === refs[1] ? down() : undefined))
    expect(await reconcile()).toMatchObject({ errors: 1, truncated: true })
    expect(await openIssues()).toEqual(['A bowl: Stripe has refunded $7.00, here $5.00.'])
  })

  test('PayPal: one order', async () => {
    const { post, reconcile, start } = setup()
    const { at } = await start({ processor: 'paypal', method: 'card', refId: 'o1' })
    await post('/paypal/webhook', pp.approve(at))
    pp.refuse((c) => (c.path === `/v2/checkout/orders/${at}` ? down() : undefined))
    expect(await reconcile()).toMatchObject({ errors: 1, truncated: true })
  })
})
