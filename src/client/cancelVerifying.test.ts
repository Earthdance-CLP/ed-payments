// Giving up a payment that waits on micro-deposits, by its payer (cancelCheckout with verifying) or an admin
// (cancelVerifying), so the thing can be paid another way; and never by accident, or once the money moves.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { app, defined } from '../testing/app.js'
import { fakePaypal, type FakePaypal } from '../testing/fakePaypal.js'
import { fakeStripe, type FakeStripe } from '../testing/fakeStripe.js'

const { api, internal, createTest } = defined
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
  const told = async () => (await t.query(api.host.calls, {})).map((c) => [c.name, c.args.checkoutId, ...(c.args.reason ? [c.args.reason] : [])])
  const post = async (init: RequestInit) => expect((await t.fetch('/stripe/webhook', init)).status).toBe(200)
  const start = (o: { method?: 'card' | 'ach' | 'paypal'; processor?: 'stripe' | 'paypal'; replaces?: string; refId?: string } = {}) =>
    t.action(api.shop.buyOnPage, { processor: 'stripe', method: 'ach', bankVerification: 'microdeposits', ...o })
  /** An on-page bank payment whose account was typed in; its webhook posted unless `unheard`. */
  const verifying = async (o: { unheard?: boolean; replaces?: string; refId?: string } = {}) => {
    const { checkoutId } = await start({ replaces: o.replaces, refId: o.refId })
    const pi = (await status(checkoutId)).processorCheckoutId!
    const hook = await stripe.confirm(pi, 'microdeposits')
    if (!o.unheard) await post(hook)
    return { checkoutId, pi }
  }
  /** The same on Stripe's page. */
  const hostedVerifying = async (refId?: string) => {
    const { checkoutId } = await t.action(api.shop.buy, { processor: 'stripe', method: 'ach', bankVerification: 'microdeposits', refId })
    await post(await stripe.pay((await status(checkoutId)).processorCheckoutId!, { behaviour: 'microdeposits' }))
    return { checkoutId, pi: (await status(checkoutId)).paymentRef! }
  }
  const giveUp = (checkoutId: string) => t.action(api.payments.cancelCheckout, { checkoutId, verifying: true })
  const boss = () => t.mutation(api.host.addAdmin, { token: 'boss', name: 'Bo' })
  return { t, status, told, post, start, verifying, hostedVerifying, giveUp, boss }
}

const down = () => stripe.refuse((c) => (c.path.startsWith('/v1/payment_intents') ? Response.json({ error: { type: 'api_error', message: 'Down' } }, { status: 503 }) : undefined))
const cancels = (pi: string) => stripe.calls.filter((c) => c.path === `/v1/payment_intents/${pi}/cancel`).length

describe('the payer gives it up', () => {
  test.each(['card', 'paypal'] as const)('its PaymentIntent is canceled at Stripe, the app hears cancelled, and the thing is paid by %s instead', async (method) => {
    const s = setup()
    const { checkoutId, pi } = await s.verifying()
    await expect(s.start({ method, processor: method === 'card' ? 'stripe' : 'paypal' })).rejects.toThrow('waiting for you to confirm two small deposits')
    expect(await s.giveUp(checkoutId)).toEqual({ status: 'abandoned' })
    expect(stripe.intent(pi).status).toBe('canceled')
    expect(await s.told()).toEqual([
      ['onVerifying', checkoutId],
      ['onAbandoned', checkoutId, 'cancelled'],
    ])
    const again = await s.start({ method, processor: method === 'card' ? 'stripe' : 'paypal' })
    const token = (await s.status(again.checkoutId)).processorCheckoutId!
    if (method === 'card') await s.post(await stripe.confirm(token))
    else {
      pp.approve(token)
      await s.t.action(api.shop.back, { processor: 'paypal', token })
    }
    expect((await s.status(again.checkoutId)).status).toBe('paid')
  })

  test('word of it that comes late changes nothing, and giving it up again is answered as it stands', async () => {
    const s = setup()
    const { checkoutId, pi } = await s.verifying()
    const waiting = await stripe.intentEvent(pi)
    await s.giveUp(checkoutId)
    await s.post(waiting)
    await s.post(await stripe.intentEvent(pi))
    vi.setSystemTime(Date.now() + 7 * 60 * 60_000)
    await s.t.action(internal.paymentsWorker.sweep, {})
    expect(await s.giveUp(checkoutId)).toEqual({ status: 'abandoned' })
    expect(await s.told()).toHaveLength(2)
    expect(cancels(pi)).toBe(1)
  })

  test('a payment on its way or paid by then is settled as that, not canceled', async () => {
    const s = setup()
    const { checkoutId, pi } = await s.verifying()
    await stripe.verifyMicrodeposits(pi)
    expect(await s.giveUp(checkoutId)).toEqual({ status: 'processing' })
    expect(cancels(pi)).toBe(0)
    await expect(s.start({ method: 'card' })).rejects.toThrow('already on its way')

    const b = await s.hostedVerifying('o2')
    await stripe.verifyMicrodeposits(b.pi)
    expect(await s.giveUp(b.checkoutId)).toEqual({ status: 'processing' })
    expect(cancels(b.pi)).toBe(0)
  })

  test('confirmed in the moment between the read and the cancel: Stripe refuses the cancel, and it is settled as on its way', async () => {
    const s = setup()
    const { checkoutId, pi } = await s.verifying()
    const real = stripe.fetch
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (input.endsWith('/cancel')) await stripe.verifyMicrodeposits(pi)
      return await real(input, init)
    })
    expect(await s.giveUp(checkoutId)).toEqual({ status: 'processing' })
    expect((await s.status(checkoutId)).status).toBe('processing')
  })

  test('Stripe out of reach: nothing changes and the payer is told', async () => {
    const s = setup()
    const { checkoutId, pi } = await s.verifying()
    down()
    await expect(s.giveUp(checkoutId)).rejects.toThrow('Stripe couldn’t be reached just now, so this payment wasn’t cancelled.')
    // Only the cancel itself unanswered: the same.
    stripe.refuse((c) => (c.path.endsWith('/cancel') ? Response.json({ error: { type: 'api_error', message: 'Down' } }, { status: 503 }) : undefined))
    await expect(s.giveUp(checkoutId)).rejects.toThrow('Stripe couldn’t be reached')
    stripe.refuse()
    expect((await s.status(checkoutId)).status).toBe('verifying')
    expect(stripe.intent(pi).status).toBe('requires_action')
    expect(await s.told()).toEqual([['onVerifying', checkoutId]])
    await expect(s.start({ method: 'card' })).rejects.toThrow('two small deposits')
    expect(await s.giveUp(checkoutId)).toEqual({ status: 'abandoned' })
  })

  test('one made on Stripe’s page can’t be: Stripe won’t cancel a session’s PaymentIntent, so nothing changes, its payer or the admin is told, and it can still be confirmed', async () => {
    const s = setup()
    await s.boss()
    const { checkoutId, pi } = await s.hostedVerifying()
    for (const giveUp of [() => s.giveUp(checkoutId), () => s.t.action(api.payments.cancelVerifying, { auth: 'boss', checkoutId })])
      await expect(giveUp()).rejects.toMatchObject({ data: expect.objectContaining({ code: 'not_cancelable', message: expect.stringContaining('Stripe won’t cancel this payment') }) })
    expect((await s.status(checkoutId)).status).toBe('verifying')
    expect(stripe.intent(pi).status).toBe('requires_action')
    expect(await s.told()).toEqual([['onVerifying', checkoutId]])
    await s.post(await stripe.verifyMicrodeposits(pi))
    expect((await s.status(checkoutId)).status).toBe('processing')
  })

  test('one Stripe canceled already is only closed here', async () => {
    const s = setup()
    const { checkoutId, pi } = await s.verifying()
    await stripe.microdepositsExpire(pi, 'canceled')
    expect(await s.giveUp(checkoutId)).toEqual({ status: 'abandoned' })
    expect(cancels(pi)).toBe(0)
  })

  test('in a chain of presses: the next press may name it, and pays', async () => {
    const s = setup()
    const card = await s.start({ method: 'card' })
    const bank = await s.verifying({ replaces: card.checkoutId })
    await s.giveUp(bank.checkoutId)
    const next = await s.start({ method: 'card', replaces: bank.checkoutId })
    expect(next.reused).toBe(false)
    await s.post(await stripe.confirm((await s.status(next.checkoutId)).processorCheckoutId!))
    expect((await s.status(next.checkoutId)).status).toBe('paid')
  })

  test('a schedule’s first payment: the schedule never started, and the same one can be started again', async () => {
    const s = setup()
    const press = () => s.t.action(api.monthly.startCheckout, { donor: 'd1', processor: 'stripe', method: 'ach', ui: 'onPage' })
    const first = await press()
    const pi = (await s.status(first.checkoutId)).processorCheckoutId!
    // The library asks for instant verification here, so only the component can be told of a first payment that waits.
    await s.t.run(
      async (ctx) => void (await ctx.runMutation(app.components.payments.checkouts.markVerifying, { id: first.checkoutId, paymentRef: pi, url: 'https://x', arrivesAt: Date.now(), now: Date.now() })),
    )
    expect(await s.giveUp(first.checkoutId)).toEqual({ status: 'abandoned' })
    expect(await s.t.query(api.monthly.get, { scheduleId: first.scheduleId })).toMatchObject({ status: 'cancelled' })
    expect((await s.told()).map(([name]) => name)).toEqual(['onVerifying', 'scheduleChanged', 'onAbandoned'])
    expect((await press()).scheduleId).not.toBe(first.scheduleId)
  })
})

describe('never without being asked', () => {
  test('cancelCheckout without verifying (Edit, a page that closes its checkout) leaves it waiting', async () => {
    const s = setup()
    const { checkoutId, pi } = await s.verifying()
    expect(await s.t.action(api.payments.cancelCheckout, { checkoutId })).toEqual({ status: 'verifying' })
    expect(stripe.intent(pi).status).toBe('requires_action')
  })

  test('nor before its webhook has come: Edit and a changed press find it waiting at Stripe and leave it', async () => {
    const s = setup()
    const a = await s.verifying({ unheard: true })
    expect((await s.status(a.checkoutId)).status).toBe('pending')
    expect(await s.t.action(api.payments.cancelCheckout, { checkoutId: a.checkoutId })).toEqual({ status: 'verifying' })
    expect(stripe.intent(a.pi).status).toBe('requires_action')

    const b = await s.verifying({ unheard: true, refId: 'o2' })
    await expect(s.start({ method: 'card', refId: 'o2', replaces: b.checkoutId })).rejects.toThrow('two small deposits')
    expect(stripe.intent(b.pi).status).toBe('requires_action')
    // Asked for, it is given up.
    expect(await s.giveUp(b.checkoutId)).toEqual({ status: 'abandoned' })
  })
})

describe('an admin gives it up', () => {
  test('cancelVerifying: canceled at Stripe, closed with the admin’s name, the app told cancelled', async () => {
    const s = setup()
    await s.boss()
    const { checkoutId, pi } = await s.verifying()
    expect(await s.t.action(api.payments.cancelVerifying, { auth: 'boss', checkoutId })).toEqual({ status: 'abandoned' })
    expect(stripe.intent(pi).status).toBe('canceled')
    expect(await s.status(checkoutId)).toMatchObject({ status: 'abandoned', lastError: 'Cancelled by Bo.' })
    expect((await s.told()).at(-1)).toEqual(['onAbandoned', checkoutId, 'cancelled'])
    expect((await s.start({ method: 'card' })).reused).toBe(false)
  })

  test('refused: staff, a payment that isn’t waiting on deposits, and one that isn’t this app’s; Stripe out of reach changes nothing', async () => {
    const s = setup()
    await s.boss()
    await s.t.mutation(api.host.addAdmin, { token: 'desk', name: 'Sam', role: 'staff' })
    const { checkoutId } = await s.verifying()
    const cancel = (auth: string, id: string) => s.t.action(api.payments.cancelVerifying, { auth, checkoutId: id })
    await expect(cancel('desk', checkoutId)).rejects.toThrow('Only an admin')
    await expect(cancel('boss', 'nothing')).rejects.toThrow('There is no such payment.')
    const other = await s.t.mutation(api.host.create, { refId: 'x', appTag: 'other', now: Date.now() })
    await expect(cancel('boss', other)).rejects.toThrow('There is no such payment.')
    const open = await s.t.action(api.shop.buy, { processor: 'stripe', method: 'card', refId: 'o2' })
    await expect(cancel('boss', open.checkoutId)).rejects.toThrow('This payment isn’t waiting on small deposits (it is pending).')
    down()
    await expect(cancel('boss', checkoutId)).rejects.toThrow('Stripe couldn’t be reached')
    expect((await s.status(checkoutId)).status).toBe('verifying')
  })
})
