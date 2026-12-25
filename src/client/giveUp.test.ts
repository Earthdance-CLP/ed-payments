// Giving up on a charge answers with what became of it, also when its payment arrived while the processor was being asked.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { app, defined } from '../testing/app.js'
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

/** A charge parked for a person, with an admin to give it up. */
async function parked(processor: 'stripe' | 'paypal') {
  const t = createTest()
  await t.mutation(api.host.addAdmin, { token: 'boss', name: 'Bo' })
  let paymentMethodId: string
  if (processor === 'stripe') {
    const { stripeCustomerId } = await t.action(api.bids.setup, { user: 'u1', email: 'u1@example.org' })
    paymentMethodId = stripe.saveMethod(stripeCustomerId)
    await t.action(api.bids.verify, { user: 'u1', paymentMethodId })
  } else {
    const { setupTokenId } = await t.action(api.bids.paypalSetup, { user: 'u1', kind: 'card' })
    pp.approveSetup(setupTokenId)
    paymentMethodId = (await t.action(api.bids.paypalSave, { user: 'u1', setupTokenId })).paymentMethodId
  }
  const odd = (c: { method: string; path: string }) =>
    c.method === 'POST' && /payment_intents$|checkout\/orders$/.test(c.path) ? Response.json({ name: 'ODD', error: { type: 'invalid_request_error', message: 'Odd' } }, { status: 400 }) : undefined
  stripe.refuse(odd)
  pp.refuse(odd)
  const id = await t.mutation(api.bids.charge, { user: 'u1', bidId: 'b1', paymentMethodId })
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  stripe.refuse()
  pp.refuse()
  /** The payment arrives (its webhook) while the processor answers a call to `path`. */
  const paidDuring = (path: string) =>
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const res = await stripe.fetch(input, init)
      if (new URL(input).pathname === path)
        await t.run(async (ctx) => void (await ctx.runMutation(app.components.payments.checkouts.settlePaid, { id, paymentRef: 'pay_late', paidCents: 5000, now: Date.now() })))
      return res
    })
  const status = async () => (await t.query(api.shop.status, { id }))!.status
  expect(await status()).toBe('pending')
  return { t, id, paidDuring, status }
}

test('Stripe: paid in the moment between is answered as paid, not failed', async () => {
  const s = await parked('stripe')
  s.paidDuring('/v1/payment_intents')
  expect(await s.t.action(api.payments.giveUpCharge, { auth: 'boss', checkoutId: s.id })).toEqual({ status: 'paid' })
  expect(await s.status()).toBe('paid')
})

test('PayPal: the same', async () => {
  const s = await parked('paypal')
  pp.enableSearch()
  vi.setSystemTime(Date.now() + 4 * 60 * 60_000)
  s.paidDuring('/v1/reporting/transactions')
  expect(await s.t.action(api.payments.giveUpCharge, { auth: 'boss', checkoutId: s.id })).toEqual({ status: 'paid' })
  expect(await s.status()).toBe('paid')
})
