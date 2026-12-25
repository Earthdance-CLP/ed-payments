// Starting on the app's page: presses at the same moment, and what a start counts against its payer's rate limit.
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
  return { t, status }
}

test('two presses at once on a bank form that allows micro-deposits get one PaymentIntent, which takes a typed-in account', async () => {
  const { t, status } = setup()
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
  const press = () => t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'ach', bankVerification: 'microdeposits' })
  const slow = press()
  await vi.waitFor(() => expect(held).toBe(true))
  const quick = await press()
  release()
  expect(quick).toEqual({ ...(await slow), reused: true })
  expect(stripe.paymentIntents()).toHaveLength(1)
  await t.fetch('/stripe/webhook', await stripe.confirm((await status(quick.checkoutId)).processorCheckoutId!, 'microdeposits'))
  expect((await status(quick.checkoutId)).status).toBe('verifying')
})

describe('cancelCheckout gives the start back to the key it was counted against', () => {
  test('the app’s limitKey, which the page never sends', async () => {
    const { t } = setup()
    const start = (refId: string) => t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'card', refId, limitKey: 'device-1' })
    const first = await start('o1')
    await start('o2')
    await start('o3')
    await expect(start('o4')).rejects.toThrow('Too many tries')
    expect(await t.action(api.payments.cancelCheckout, { checkoutId: first.checkoutId })).toEqual({ status: 'abandoned' })
    await start('o5')
    await expect(start('o6')).rejects.toThrow('Too many tries')
  })

  test('the signed-in user, closing it signed out', async () => {
    const { t } = setup()
    const start = (refId: string) => t.withIdentity({ subject: 'ida' }).action(api.shop.buyOnPage, { processor: 'stripe', method: 'card', refId })
    const first = await start('o1')
    await start('o2')
    await start('o3')
    await t.action(api.payments.cancelCheckout, { checkoutId: first.checkoutId })
    await start('o4')
    await expect(start('o5')).rejects.toThrow('Too many tries')
  })
})

describe('replaces naming a payment refunded in full', () => {
  test('starts afresh, and the new payment is kept as paid; one refunded in part still pays the thing', async () => {
    const { t, status } = setup()
    const start = (replaces?: string) => t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'card', replaces })
    const pay = async (id: string) => await t.fetch('/stripe/webhook', await stripe.confirm((await status(id)).processorCheckoutId!))
    const refund = async (checkoutId: string, amountCents: number) => {
      const refundId = await t.mutation(api.shop.requestRefund, { checkoutId, amountCents, reason: 'x' })
      expect(await t.action(api.shop.sendRefund, { refundId, skipApproval: true })).toBe('sent')
    }
    const first = await start()
    await pay(first.checkoutId)
    await refund(first.checkoutId, 1000)
    await expect(start(first.checkoutId)).rejects.toThrow('This is already paid.')
    await refund(first.checkoutId, 1500)
    const again = await start(first.checkoutId)
    expect(again).toMatchObject({ reused: false })
    await pay(again.checkoutId)
    expect((await status(again.checkoutId)).status).toBe('paid')
  })
})

test('a schedule’s first payment is rate-limited before a Stripe Customer is made for its owner', async () => {
  const { t } = setup()
  const start = (donor: string) => t.action(api.monthly.startCheckout, { donor, processor: 'stripe', method: 'card' })
  for (let i = 0; i < 5; i++) await start(`d${i}`)
  for (let i = 5; i < 9; i++) await expect(start(`d${i}`)).rejects.toThrow('right now')
  expect(stripe.customers()).toHaveLength(5)
  vi.setSystemTime(Date.now() + 61_000)
  // A donor Stripe knows costs no new Customer, and starts as before.
  await t.action(api.monthly.setup, { donor: 'd5' })
  expect(await start('d5')).toMatchObject({ scheduleId: expect.any(String) })
  expect(stripe.customers()).toHaveLength(6)
})
