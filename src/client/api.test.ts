// The generated functions (adminApi, publicApi, worker, registerCrons) and the hardening around every
// public entry: refused without the app's say-so, refused past their rate limits, refused with tampered
// amounts, and no secret ever stored or said.
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest'
import { cronJobs } from 'convex/server'
import { quote } from '../core/fees.js'
import { definePayments, refuse, serverErrorText, type RetryStarted } from './index.js'
import { payerMessage } from '../react/errors.js'
import { app, context, crons, defined, payments, wiring } from '../testing/app.js'
import { fakePaypal, type FakePaypal } from '../testing/fakePaypal.js'
import { fakeStripe, type FakeStripe } from '../testing/fakeStripe.js'

const { api, internal, createTest } = defined
let stripe: FakeStripe
let pp: FakePaypal
const said: string[] = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2030-01-01T12:00:00Z'))
  pp = fakePaypal()
  stripe = fakeStripe({ fallback: pp.fetch })
  vi.stubGlobal('fetch', stripe.fetch)
  said.length = 0
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void said.push(a.map(String).join(' ')))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const page = { numItems: 10, cursor: null }

describe('adminApi', () => {
  // One row per generated function: called without auth, and with a token the app doesn't know.
  const cases: [string, (t: ReturnType<typeof createTest>, auth: string | undefined) => Promise<unknown>][] = [
    ['openRefunds', (t, auth) => t.query(api.payments.openRefunds, { auth })],
    ['refundable', (t, auth) => t.query(api.payments.refundable, { auth, paginationOpts: page })],
    ['byStatus', (t, auth) => t.query(api.payments.byStatus, { auth, status: 'paid', paginationOpts: page })],
    ['issues', (t, auth) => t.query(api.payments.issues, { auth, paginationOpts: page })],
    ['openCount', (t, auth) => t.query(api.payments.openCount, { auth })],
    ['checkout', (t, auth) => t.query(api.payments.checkout, { auth, checkoutId: 'x' })],
    ['requestRefund', (t, auth) => t.mutation(api.payments.requestRefund, { auth, checkoutId: 'x', reason: 'x' })],
    ['approveRefund', (t, auth) => t.mutation(api.payments.approveRefund, { auth, refundId: 'x' })],
    ['sendRefund', (t, auth) => t.action(api.payments.sendRefund, { auth, refundId: 'x' })],
    ['markRefundedManually', (t, auth) => t.mutation(api.payments.markRefundedManually, { auth, refundId: 'x' })],
    ['dismissRefund', (t, auth) => t.mutation(api.payments.dismissRefund, { auth, refundId: 'x' })],
    ['resolveIssue', (t, auth) => t.mutation(api.payments.resolveIssue, { auth, issueId: 'x' })],
    ['retryCharge', (t, auth) => t.mutation(api.payments.retryCharge, { auth, checkoutId: 'x' })],
    ['giveUpCharge', (t, auth) => t.action(api.payments.giveUpCharge, { auth, checkoutId: 'x' })],
    ['cancelVerifying', (t, auth) => t.action(api.payments.cancelVerifying, { auth, checkoutId: 'x' })],
    ['paypalHistory', (t, auth) => t.action(api.payments.paypalHistory, { auth, email: 'a@b.org', start: 0, end: Date.now() })],
  ]

  test('every generated admin function is listed here', () => {
    const generated = Object.keys(payments.adminApi())
    expect(generated.sort()).toEqual([...cases.map(([name]) => name), 'access'].sort())
  })

  test('access says what the caller may do, and refuses nobody', async () => {
    const t = createTest()
    await t.mutation(api.host.addAdmin, { token: 'boss', name: 'Bo' })
    await t.mutation(api.host.addAdmin, { token: 'desk', name: 'Sam', role: 'staff' })
    expect(await t.query(api.payments.access, { auth: 'boss' })).toEqual({ level: 'admin', name: 'Bo', skipApproval: true })
    expect(await t.query(api.payments.access, { auth: 'desk' })).toEqual({ level: 'request', name: 'Sam', skipApproval: true })
    expect(await t.query(api.payments.access, { auth: 'guess' })).toBeNull()
    expect(await t.query(api.payments.access, {})).toBeNull()
  })

  test('staff (authorize.request) see payments and ask for refunds; only admins approve, send or close them', async () => {
    const t = createTest()
    await t.mutation(api.host.addAdmin, { token: 'boss', name: 'Bo' })
    await t.mutation(api.host.addAdmin, { token: 'desk', name: 'Sam', role: 'staff' })
    const { checkoutId } = await t.action(api.shop.buy, { processor: 'stripe', method: 'card' })
    await t.fetch('/stripe/webhook', await stripe.pay((await t.query(api.shop.status, { id: checkoutId }))!.processorCheckoutId!))
    expect((await t.query(api.payments.refundable, { auth: 'desk', paginationOpts: page })).page).toHaveLength(1)
    const refundId = await t.mutation(api.payments.requestRefund, { auth: 'desk', checkoutId, amountCents: 500, reason: 'Asked by phone' })
    expect(await t.query(api.payments.openRefunds, { auth: 'desk' })).toMatchObject([{ id: refundId, requestedBy: 'Sam' }])
    await expect(t.mutation(api.payments.approveRefund, { auth: 'desk', refundId })).rejects.toThrow(/Only an admin/)
    await expect(t.action(api.payments.sendRefund, { auth: 'desk', refundId })).rejects.toThrow(/Only an admin/)
    await expect(t.mutation(api.payments.dismissRefund, { auth: 'desk', refundId })).rejects.toThrow(/Only an admin/)
    await expect(t.mutation(api.payments.markRefundedManually, { auth: 'desk', refundId })).rejects.toThrow(/Only an admin/)
    expect(await t.action(api.payments.sendRefund, { auth: 'boss', refundId })).toEqual({ status: 'sent', error: null })
  })

  test('authorize.stepUp is asked before a refund is approved or sent, and its refusal carries code step_up', async () => {
    const t = createTest()
    await t.mutation(api.host.addAdmin, { token: 'boss', name: 'Bo', steppedUp: false })
    const { checkoutId } = await t.action(api.shop.buy, { processor: 'stripe', method: 'card' })
    await t.fetch('/stripe/webhook', await stripe.pay((await t.query(api.shop.status, { id: checkoutId }))!.processorCheckoutId!))
    const refundId = await t.mutation(api.payments.requestRefund, { auth: 'boss', checkoutId, reason: 'Duplicate' })
    const refused = await t.action(api.payments.sendRefund, { auth: 'boss', refundId }).catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(ConvexError)
    expect((refused as ConvexError<{ code: string; message: string }>).data).toEqual({ code: 'step_up', message: 'Confirm with your passkey first.' })
    await expect(t.mutation(api.payments.approveRefund, { auth: 'boss', refundId })).rejects.toThrow()
    expect(stripe.refunds()).toHaveLength(0)
    expect(await t.query(api.payments.openRefunds, { auth: 'boss' })).toMatchObject([{ id: refundId, status: 'requested' }])
  })

  test.each(cases)('%s is refused without the app’s say-so', async (_name, call) => {
    const t = createTest()
    await t.mutation(api.host.addAdmin, { token: 'boss', name: 'Bo' })
    await expect(call(t, undefined)).rejects.toThrow(/Only an admin/)
    await expect(call(t, 'guess')).rejects.toThrow(/Only an admin/)
  })

  test('an app on Convex auth: the signed-in caller’s identity reaches its authorize query', async () => {
    const t = createTest()
    await t.mutation(api.host.addAdmin, { token: 'user:ida', name: 'Ida' })
    expect(await t.withIdentity({ subject: 'ida' }).query(api.payments.openCount, {})).toBe(0)
    expect(
      await t
        .withIdentity({ subject: 'ida' })
        .action(api.payments.sendRefund, { refundId: 'x' })
        .catch((e: Error) => e.message),
    ).toMatch(/No refund x/)
    await expect(t.withIdentity({ subject: 'someone' }).query(api.payments.openCount, {})).rejects.toThrow(/Only an admin/)
  })

  test('an admin refunds part of a paid checkout through the page’s functions; the ledger records who', async () => {
    const t = createTest()
    await t.mutation(api.host.addAdmin, { token: 'boss', name: 'Bo' })
    const { checkoutId } = await t.action(api.shop.buy, { processor: 'stripe', method: 'card', context: { bidId: 'b7' } })
    const sessionId = (await t.query(api.shop.status, { id: checkoutId }))!.processorCheckoutId!
    await t.fetch('/stripe/webhook', await stripe.pay(sessionId))
    const listed = await t.query(api.payments.refundable, { auth: 'boss', paginationOpts: page })
    // The checkout's context comes with it, so the page's refund question needs nothing else loaded.
    expect(listed.page).toMatchObject([{ id: checkoutId, paidCents: 2500, refundedCents: 0, description: 'A bowl', context: { bidId: 'b7' } }])
    const refundId = await t.mutation(api.payments.requestRefund, { auth: 'boss', checkoutId, amountCents: 1000, reason: 'Chipped' })
    expect(await t.query(api.payments.openCount, { auth: 'boss' })).toBe(1)
    expect(await t.query(api.payments.openRefunds, { auth: 'boss' })).toMatchObject([{ id: refundId, requestedBy: 'Bo', checkout: { id: checkoutId, paymentRef: expect.stringMatching(/^pi_/) } }])
    expect(await t.action(api.payments.sendRefund, { auth: 'boss', refundId })).toEqual({ status: 'sent', error: null })
    expect(await t.query(api.payments.checkout, { auth: 'boss', checkoutId })).toMatchObject({ checkout: { refundedCents: 1000 }, refunds: [{ approvedBy: 'Bo', status: 'sent' }] })
    await expect(t.mutation(api.payments.requestRefund, { auth: 'boss', checkoutId, amountCents: 2000, reason: 'Too much' })).rejects.toThrow(/Only \$15\.00 is left/)
    await expect(t.mutation(api.payments.requestRefund, { auth: 'boss', checkoutId, amountCents: -5, reason: 'Negative' })).rejects.toThrow(/at least one cent/)
  })

  test('payments are listed by status for the page’s tabs, a refunded one still under paid', async () => {
    const t = createTest()
    await t.mutation(api.host.addAdmin, { token: 'desk', name: 'Sam', role: 'staff' })
    const paid = await t.action(api.shop.buy, { processor: 'stripe', method: 'card', refId: 'o1' })
    await t.fetch('/stripe/webhook', await stripe.pay((await t.query(api.shop.status, { id: paid.checkoutId }))!.processorCheckoutId!))
    const left = await t.action(api.shop.buy, { processor: 'stripe', method: 'card', refId: 'o2' })
    await t.fetch('/stripe/webhook', await stripe.expire((await t.query(api.shop.status, { id: left.checkoutId }))!.processorCheckoutId!))
    const list = async (status: 'paid' | 'failed' | 'abandoned') => (await t.query(api.payments.byStatus, { auth: 'desk', status, paginationOpts: page })).page.map((c) => c.id)
    expect(await list('paid')).toEqual([paid.checkoutId])
    expect(await list('abandoned')).toEqual([left.checkoutId])
    expect(await list('failed')).toEqual([])
  })

  test('the app’s notes on a refund (an answer its page asked for) are kept in the ledger and reach on.refunded', async () => {
    const t = createTest()
    await t.mutation(api.host.addAdmin, { token: 'boss', name: 'Bo' })
    const { checkoutId } = await t.action(api.shop.buy, { processor: 'stripe', method: 'card' })
    const sessionId = (await t.query(api.shop.status, { id: checkoutId }))!.processorCheckoutId!
    await t.fetch('/stripe/webhook', await stripe.pay(sessionId))
    const refundId = await t.mutation(api.payments.requestRefund, { auth: 'boss', checkoutId, reason: 'Never arrived', hostData: { relist: 'yes' } })
    expect(await t.query(api.payments.openRefunds, { auth: 'boss' })).toMatchObject([{ id: refundId, hostData: { relist: 'yes' } }])
    await t.action(api.payments.sendRefund, { auth: 'boss', refundId })
    expect(await t.query(api.payments.checkout, { auth: 'boss', checkoutId })).toMatchObject({ refunds: [{ status: 'sent', hostData: { relist: 'yes' } }] })
    const refunded = (await t.query(api.host.calls, {})).filter((x) => x.name === 'onRefunded')
    expect(refunded.map((x) => x.args)).toMatchObject([{ refundId, refundedCents: 2500, paidCents: 2500, origin: 'requested', hostData: { relist: 'yes' } }])
  })
})

describe('publicApi', () => {
  test('completeReturn is rate-limited per checkout (or signed-in user) and in all', async () => {
    const t = createTest()
    const tokenOf = async (email: string) => {
      const { checkoutId } = await t.action(api.shop.buy, { processor: 'stripe', method: 'card', email, refId: email })
      return (await t.query(api.shop.status, { id: checkoutId }))!.processorCheckoutId!
    }
    const [a, b] = [await tokenOf('ana@example.org'), await tokenOf('bo@example.org')]
    for (let i = 0; i < 12; i++) expect(await t.action(api.payments.completeReturn, { processor: 'stripe', token: a })).toMatchObject({ status: 'pending' })
    await expect(t.action(api.payments.completeReturn, { processor: 'stripe', token: a })).rejects.toThrow(/Too many/)
    for (let i = 0; i < 8; i++) await t.action(api.payments.completeReturn, { processor: 'stripe', token: b })
    // 20 a minute for everyone together (the test app's 5, times four for the return page).
    await expect(t.withIdentity({ subject: 'user-1' }).action(api.payments.completeReturn, { processor: 'stripe', token: b })).rejects.toThrow(/right now/)
  })

  test('a token no checkout has (or had) is answered null at once: PayPal isn’t asked and no one’s limit is used', async () => {
    const t = createTest()
    for (let i = 0; i < 40; i++) {
      expect(await t.action(api.payments.completeReturn, { processor: 'paypal', token: `5O190127TN364715${i}` })).toBeNull()
      expect(await t.action(api.payments.completeReturn, { processor: 'stripe', token: `cs_made_up_${i}` })).toBeNull()
    }
    expect(pp.calls.filter((c) => c.path.startsWith('/v2/checkout/orders'))).toHaveLength(0)
    const { checkoutId } = await t.action(api.shop.buy, { processor: 'stripe', method: 'card' })
    const sessionId = (await t.query(api.shop.status, { id: checkoutId }))!.processorCheckoutId!
    await stripe.pay(sessionId)
    expect(await t.action(api.payments.completeReturn, { processor: 'stripe', token: sessionId })).toMatchObject({ status: 'paid' })
  })

  test('quoteInputs gives the page the deployment’s fee rates and card processors, so the page quotes as payments.quote does', async () => {
    const t = createTest()
    const inputs = await t.query(api.payments.quoteInputs, {})
    expect(inputs).toEqual({ fees: payments.fees, cardProcessors: ['stripe', 'paypal'] })
    for (const amountCents of [1_000, 2_013, 2_050, 10_000]) {
      for (const coverFee of [true, false]) {
        for (const method of ['card', 'ach', 'paypal'] as const) {
          expect(quote({ amountCents, method, coverFee }, inputs.fees, { cardProcessors: inputs.cardProcessors })).toEqual(payments.quote({ amountCents, method, coverFee }))
        }
      }
    }
    const stripeOnly = definePayments(app.components.payments, { app: 'test', context, stripe: () => ({ secretKey: 'sk_test_fake', webhookSecret: 'whsec_fake' }) }).withCallbacks(wiring)
    expect(stripeOnly.quoteInputs()).toEqual({ fees: stripeOnly.fees, cardProcessors: ['stripe'] })
  })

  test('paypalClientId gives the page PayPal’s public client id, or null without PayPal keys', async () => {
    expect(await createTest().query(api.payments.paypalClientId, {})).toBe('fake-client')
    const stripeOnly = definePayments(app.components.payments, { app: 'test', context, stripe: () => ({ secretKey: 'sk_test_fake', webhookSecret: 'whsec_fake' }) }).withCallbacks(wiring)
    const handler = (stripeOnly.publicApi().paypalClientId as unknown as { _handler: (ctx: unknown, a: object) => Promise<string | null> })._handler
    expect(await handler({}, {})).toBeNull()
  })

  test('cardProcessors keeps cards off PayPal: quote, cardProcessorFor and quoteInputs give Stripe, and a PayPal card start or save is refused', async () => {
    const stripeCards = definePayments(app.components.payments, { ...payments.options, cardProcessors: ['stripe'] }).withCallbacks(wiring)
    // At $100 PayPal's card rate (1.99% + 49¢) is the cheaper one, so without the option a card goes there.
    expect(payments.quote({ amountCents: 10_000, method: 'card', coverFee: true }).processor).toBe('paypal')
    expect(stripeCards.quote({ amountCents: 10_000, method: 'card', coverFee: true }).processor).toBe('stripe')
    expect(stripeCards.cardProcessorFor(10_000).processor).toBe('stripe')
    expect(stripeCards.quoteInputs().cardProcessors).toEqual(['stripe'])
    expect(stripeCards.quote({ amountCents: 10_000, method: 'paypal', coverFee: true }).processor).toBe('paypal')
    const untouched = { runQuery: () => Promise.reject(new Error('asked')), runMutation: () => Promise.reject(new Error('asked')) }
    const card = {
      ref: { type: 'offering', id: 'o1' },
      purpose: 'order',
      description: 'A bowl',
      amountCents: 10_000,
      processor: 'paypal' as const,
      method: 'card' as const,
      payer: { email: 'ana@example.org' },
      returnPath: '/r',
      cancelPath: '/c',
      context: {},
    }
    await expect(stripeCards.start(untouched, card)).rejects.toThrow('PayPal doesn’t take cards here.')
    await expect(stripeCards.startOnPage(untouched, { ...card, shown: { processor: 'paypal', totalCents: 10_000 } })).rejects.toThrow('PayPal doesn’t take cards here.')
    await expect(stripeCards.setupPaypalMethod(untouched, { owner: { type: 'user', id: 'u1' }, payer: { email: 'ana@example.org' }, kind: 'card' })).rejects.toThrow('PayPal doesn’t take cards here.')
    expect(() => definePayments(app.components.payments, { ...payments.options, cardProcessors: [] })).toThrow(/cardProcessors/)
  })

  test('RetryStarted (from the server entry) is what retryOnSession and retryWithPaypal return', () => {
    expectTypeOf<Awaited<ReturnType<typeof payments.retryOnSession>>>().toExtend<RetryStarted>()
    expectTypeOf<Awaited<ReturnType<typeof payments.retryWithPaypal>>>().toExtend<RetryStarted>()
  })

  test('completeReturn says how it stands and nothing about the payer', async () => {
    const t = createTest()
    const { checkoutId } = await t.action(api.shop.buy, { processor: 'stripe', method: 'card' })
    const sessionId = (await t.query(api.shop.status, { id: checkoutId }))!.processorCheckoutId!
    await stripe.pay(sessionId)
    expect(await t.action(api.payments.completeReturn, { processor: 'stripe', token: sessionId })).toEqual({ status: 'paid', purpose: 'order', ref: { type: 'offering', id: 'o1' } })
  })
})

describe('hardening', () => {
  test('start refuses amounts that aren’t whole positive cents, and is limited per payer and in all', async () => {
    const t = createTest()
    for (const amountCents of [0, -100, 12.5, Number.NaN]) {
      await expect(t.action(api.shop.buy, { processor: 'stripe', method: 'card', amountCents })).rejects.toThrow(/at least one cent/)
    }
    for (let i = 0; i < 3; i++) await t.action(api.shop.buy, { processor: 'stripe', method: 'card', email: 'eve@example.org', refId: `o${i}` })
    await expect(t.action(api.shop.buy, { processor: 'stripe', method: 'card', email: 'EVE@example.org ', refId: 'o3' })).rejects.toThrow(/Too many tries/)
    const user = t.withIdentity({ subject: 'eve' })
    await user.action(api.shop.buy, { processor: 'stripe', method: 'card', email: 'eve@example.org', refId: 'o4' })
    await user.action(api.shop.buy, { processor: 'stripe', method: 'card', email: 'eve@example.org', refId: 'o5' })
    await expect(user.action(api.shop.buy, { processor: 'stripe', method: 'card', email: 'other@example.org', refId: 'o6' })).rejects.toThrow(/right now/)
  })

  test('a start is refused when the page showed another total or processor than the server’s, before a limit is counted or a processor asked', async () => {
    const t = createTest()
    const quoteChanged = async (call: Promise<unknown>) => {
      const err = await call.then(
        () => null,
        (e: unknown) => e,
      )
      expect(err).toBeInstanceOf(ConvexError)
      return (err as ConvexError<{ code: string; message: string }>).data
    }
    expect(await quoteChanged(t.action(api.give.onPage, { processor: 'stripe', method: 'card', amountCents: 2_500, shown: { processor: 'stripe', totalCents: 2_400 } }))).toEqual({
      code: 'quote_changed',
      message: 'The price changed: the total is now $25.00, not the $24.00 shown. Reload the page to see it, then pay again.',
    })
    expect(await quoteChanged(t.action(api.give.onPage, { processor: 'stripe', method: 'card', amountCents: 2_500, shown: { processor: 'paypal', totalCents: 2_500 } }))).toEqual({
      code: 'quote_changed',
      message: 'The price changed: this payment now goes to Stripe, not PayPal. Reload the page to see it, then pay again.',
    })
    expect(
      await quoteChanged(
        t.action(api.monthly.startCheckout, { donor: 'd1', processor: 'stripe', method: 'card', ui: 'redirect', amountCents: 2_500, shown: { processor: 'stripe', totalCents: 2_575 } }),
      ),
    ).toMatchObject({ code: 'quote_changed' })
    const rows = await t.run(async (ctx) => await ctx.runQuery(app.components.payments.checkouts.list, { paginationOpts: { numItems: 10, cursor: null } }))
    expect(rows.page).toHaveLength(0)
    for (let i = 0; i < 3; i++) {
      expect(await t.action(api.give.onPage, { processor: 'stripe', method: 'card', amountCents: 2_500, gift: `g${i}`, shown: { processor: 'stripe', totalCents: 2_500 } })).toMatchObject({
        reused: false,
      })
    }
  })

  test('serverErrorText gives a refused start’s sentence, not its data object', async () => {
    const t = createTest()
    const err = await t.action(api.give.onPage, { processor: 'stripe', method: 'card', amountCents: 2_500, shown: { processor: 'stripe', totalCents: 2_400 } }).catch((e: unknown) => e)
    expect(serverErrorText(err)).toBe('The price changed: the total is now $25.00, not the $24.00 shown. Reload the page to see it, then pay again.')
  })

  test('refuse throws what a payer’s page shows: its sentence, with any data beside it', () => {
    const thrown = (fn: () => unknown) => {
      try {
        fn()
      } catch (err) {
        return err
      }
      throw new Error('refuse returned')
    }
    const plain = thrown(() => refuse('Sign in to join.'))
    expect(payerMessage(plain, 'fallback')).toBe('Sign in to join.')
    const coded = thrown(() => refuse('This item just sold.', { code: 'sold_out', itemId: 'i1' }))
    expect(payerMessage(coded, 'fallback')).toBe('This item just sold.')
    expect(coded).toBeInstanceOf(ConvexError)
    expect((coded as ConvexError<Record<string, string>>).data).toEqual({ code: 'sold_out', itemId: 'i1', message: 'This item just sold.' })
  })

  test('saving a method and retrying are rate-limited too', async () => {
    const t = createTest()
    for (let i = 0; i < 3; i++) await t.action(api.bids.setup, { user: 'u1', email: 'ana@example.org' })
    await expect(t.action(api.bids.setup, { user: 'u1', email: 'ana@example.org' })).rejects.toThrow(/Too many tries/)
  })

  test('a charge of a saved method refuses amounts that aren’t whole positive cents', async () => {
    const t = createTest()
    await expect(t.mutation(api.bids.charge, { user: 'u1', bidId: 'b1', paymentMethodId: 'pm_x', amountCents: 0 })).rejects.toThrow(/at least one cent/)
    await expect(t.mutation(api.bids.charge, { user: 'u1', bidId: 'b1', paymentMethodId: 'pm_x', amountCents: 9.99 })).rejects.toThrow(/at least one cent/)
  })

  test('no secret is stored in a row, said in a log or put in an error', async () => {
    const t = createTest()
    // Every path that touches a key: both processors' checkouts and webhooks, the PayPal token cache,
    // a saved method, a declined charge, an on-session retry with its client secret, a refund, the upkeep.
    const s = await t.action(api.shop.buy, { processor: 'stripe', method: 'card' })
    await t.fetch('/stripe/webhook', await stripe.pay((await t.query(api.shop.status, { id: s.checkoutId }))!.processorCheckoutId!))
    const p = await t.action(api.shop.buy, { processor: 'paypal', method: 'card', refId: 'o2' })
    await t.fetch('/paypal/webhook', pp.approve((await t.query(api.shop.status, { id: p.checkoutId }))!.processorCheckoutId!))
    const { stripeCustomerId } = await t.action(api.bids.setup, { user: 'u1', email: 'ana@example.org' })
    const pm = stripe.saveMethod(stripeCustomerId, 'decline')
    await t.action(api.bids.verify, { user: 'u1', paymentMethodId: pm })
    const charged = await t.mutation(api.bids.charge, { user: 'u1', bidId: 'b1', paymentMethodId: pm })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    const retry = await t.action(api.bids.retry, { checkoutId: charged })
    expect(retry.clientSecret).toMatch(/_secret_/)
    const refundId = await t.mutation(api.shop.requestRefund, { checkoutId: s.checkoutId, reason: 'x' })
    await t.action(api.shop.sendRefund, { refundId, skipApproval: true })
    stripe.refuse(() => Response.json({ error: { message: 'down' } }, { status: 500 }))
    await t.action(internal.paymentsWorker.sweep, {})
    await t.action(internal.paymentsWorker.reconcile, {})
    await expect(t.action(api.shop.buy, { processor: 'stripe', method: 'card', email: 'z@example.org', refId: 'o3' })).rejects.toThrow()

    const c = app.components.payments
    const rows = await t.run(async (ctx) => ({
      checkouts: await ctx.runQuery(c.checkouts.list, { paginationOpts: { numItems: 100, cursor: null } }),
      refunds: await ctx.runQuery(c.refunds.createdSince, { since: 0, limit: 100 }),
      issues: await ctx.runQuery(c.issues.list, { open: false, paginationOpts: { numItems: 100, cursor: null } }),
      token: await ctx.runQuery(c.settings.paypalToken, {}),
      customer: await ctx.runQuery(c.customers.byOwner, { app: 'test', owner: { type: 'user', id: 'u1' } }),
    }))
    expect(rows.token).not.toBeNull()
    const stored = JSON.stringify(rows)
    const secrets = ['sk_test_fake', 'whsec_fake', 'fake-secret', 'A21-fake', '_secret_', retry.clientSecret]
    for (const secret of secrets) {
      expect(stored).not.toContain(secret)
      expect(said.join('\n')).not.toContain(secret)
    }
  })
})

describe('worker and crons', () => {
  test('registerCrons puts the sweep, the comparison, the digest and the cleanup on the app’s crons', () => {
    const jobs = Object.entries(crons.crons).map(([name, job]) => [name, job.schedule.type])
    expect(jobs).toEqual([
      ['payments sweep', 'interval'],
      ['payments reconcile', 'daily'],
      ['payments issues digest', 'daily'],
      ['payments cleanup', 'daily'],
      ['payments schedules', 'hourly'],
    ])
  })

  test('registerCrons leaves out the schedules run for an app without the schedule callbacks, its worker a module reference', () => {
    const { scheduleCharged: _charged, scheduleFailed: _failed, scheduleChanged: _changed, ...on } = wiring.on
    const noSchedules = definePayments(app.components.payments, { app: 'test', context }).withCallbacks({ ...wiring, on })
    expect(noSchedules.wiring.worker.schedules).toBeDefined()
    const own = cronJobs()
    noSchedules.registerCrons(own)
    expect(Object.keys(own.crons)).toEqual(['payments sweep', 'payments reconcile', 'payments issues digest', 'payments cleanup'])
  })

  test('a dispute sends the issues digest at once, not at the nightly run', async () => {
    const t = createTest()
    const { checkoutId } = await t.action(api.shop.buy, { processor: 'stripe', method: 'card' })
    const sessionId = (await t.query(api.shop.status, { id: checkoutId }))!.processorCheckoutId!
    await t.fetch('/stripe/webhook', await stripe.pay(sessionId))
    const pi = (await t.query(api.shop.status, { id: checkoutId }))!.paymentRef!
    await t.fetch('/stripe/webhook', await stripe.dispute(pi, 'created'))
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    const sent = (await t.query(api.host.calls, {})).filter((x) => x.name === 'onIssues')
    expect(sent).toHaveLength(1)
    expect(sent[0].args).toMatchObject({ issues: [{ kind: 'dispute', checkoutId }] })
    expect(await t.mutation(internal.paymentsWorker.issuesDigest, {})).toBe(0)
  })

  test('the issues digest hands new issues to the app once', async () => {
    const t = createTest()
    const { checkoutId } = await t.action(api.shop.buy, { processor: 'stripe', method: 'card' })
    const sessionId = (await t.query(api.shop.status, { id: checkoutId }))!.processorCheckoutId!
    await t.fetch('/stripe/webhook', await stripe.pay(sessionId))
    const pi = (await t.query(api.shop.status, { id: checkoutId }))!.paymentRef!
    await t.fetch('/stripe/webhook', await stripe.dispute(pi, 'created'))
    expect(await t.mutation(internal.paymentsWorker.issuesDigest, {})).toBe(1)
    expect(await t.mutation(internal.paymentsWorker.issuesDigest, {})).toBe(0)
    const sent = (await t.query(api.host.calls, {})).filter((x) => x.name === 'onIssues')
    expect(sent).toHaveLength(1)
    expect(sent[0].args).toMatchObject({ issues: [{ kind: 'dispute', checkoutId, processor: 'stripe' }] })
  })
})

describe('rate limits on the saved-method entries', () => {
  // One row per limited entry: the calls the test app allows a payer (its limit of 3, times the entry's scale), then refused.
  const limited = /Too many tries|right now/
  // The return page counts per checkout, so its row returns to one real checkout (a made-up token counts nothing).
  const tokens = new WeakMap<object, Promise<string>>()
  const tokenFor = (t: ReturnType<typeof createTest>) => {
    const made =
      tokens.get(t) ??
      t
        .action(api.shop.buy, { processor: 'stripe', method: 'card', email: 'u1@example.org' })
        .then(async ({ checkoutId }) => (await t.query(api.shop.status, { id: checkoutId }))!.processorCheckoutId!)
    tokens.set(t, made)
    return made
  }
  // cancelCheckout counts per checkout too, so its row cancels one real checkout again and again.
  const checkouts = new WeakMap<object, Promise<string>>()
  const checkoutFor = (t: ReturnType<typeof createTest>) => {
    const made = checkouts.get(t) ?? t.action(api.shop.buy, { processor: 'stripe', method: 'card', email: 'u1@example.org' }).then(({ checkoutId }) => checkoutId)
    checkouts.set(t, made)
    return made
  }
  let gifts = 0
  const cases: [string, number, (t: ReturnType<typeof createTest>) => Promise<unknown>][] = [
    ['savedMethods', 12, (t) => t.action(api.bids.methods, { user: 'u1' })],
    ['verifyMethodOwner', 12, (t) => t.action(api.bids.verify, { user: 'u1', paymentMethodId: 'pm_nobody' })],
    ['removeSavedMethod', 3, (t) => t.action(api.bids.remove, { user: 'u1', paymentMethodId: 'pm_nobody' })],
    ['changeScheduleMethod', 3, (t) => t.action(api.monthly.changeMethod, { scheduleId: 'nothing', paymentMethodId: 'pm_nobody' })],
    ['startOnPage', 3, (t) => t.action(api.give.onPage, { processor: 'stripe', method: 'card', email: 'u1@example.org', gift: `g${gifts++}` })],
    ['completeReturn', 12, async (t) => await t.action(api.payments.completeReturn, { processor: 'stripe', token: await tokenFor(t) })],
    ['cancelCheckout', 12, async (t) => await t.action(api.payments.cancelCheckout, { checkoutId: await checkoutFor(t) })],
  ]
  test('every publicApi entry has a row, but quoteInputs and paypalClientId: queries, which can’t count a try (they write nothing), read no table and ask no processor', () => {
    expect(Object.keys(payments.publicApi()).sort()).toEqual(['completeReturn', 'cancelCheckout', 'quoteInputs', 'paypalClientId'].sort())
    expect(cases.map(([name]) => name)).toEqual(expect.arrayContaining(['completeReturn', 'cancelCheckout']))
  })
  test('cancelCheckout for a checkout that doesn’t exist counts nothing, so made-up ids can’t use up the shared limit', async () => {
    const t = createTest()
    for (let i = 0; i < 25; i++) expect(await t.action(api.payments.cancelCheckout, { checkoutId: `nothing-${i}` })).toBeNull()
    expect(await t.action(api.payments.cancelCheckout, { checkoutId: await checkoutFor(t) })).toEqual({ status: 'abandoned' })
  })
  test.each(cases)('%s is limited per payer', async (_name, allowed, call) => {
    const t = createTest()
    for (let i = 0; i < allowed; i++) {
      const err = await call(t).then(
        () => null,
        (e: Error) => e,
      )
      if (err && limited.test(err.message)) throw new Error(`refused after ${i} calls`)
    }
    await expect(call(t)).rejects.toThrow(/Too many tries/)
  })
})

test('a PayPal webhook sent more than 3 days ago (PayPal’s retry span) is refused before PayPal is asked to verify it', async () => {
  const t = createTest()
  const hook = pp.event('PAYMENT.CAPTURE.COMPLETED', { id: 'CAP-OLD', custom_id: 'test:nothing' })
  vi.setSystemTime(Date.now() + 3 * 24 * 60 * 60_000 + 60_000)
  const res = await t.fetch('/paypal/webhook', hook)
  expect(res.status).toBe(400)
  expect(pp.calls.filter((c) => c.path === '/v1/notifications/verify-webhook-signature')).toHaveLength(0)
})

test('payments.quote prices with the app’s fee rates, and gives a card only to a processor the app has keys for', () => {
  expect(payments.quote({ amountCents: 10_000, method: 'card', coverFee: true })).toEqual({ processor: 'paypal', method: 'card', amountCents: 10_000, feeCents: 254, totalCents: 10_254 })
  expect(payments.cardProcessorFor(2_050, { coverFee: true }).processor).toBe('paypal')
  expect(payments.cardProcessorFor(2_050).processor).toBe('stripe')
  const stripeOnly = definePayments(app.components.payments, {
    app: 'test',
    context,
    stripe: () => ({ secretKey: 'sk_test_fake', webhookSecret: 'whsec_fake' }),
    fees: { paypal: { card: { basisPoints: 199, fixedCents: 49, capCents: null } } },
  }).withCallbacks(wiring)
  expect(stripeOnly.quote({ amountCents: 10_000, method: 'card', coverFee: true })).toMatchObject({ processor: 'stripe', feeCents: 330 })
  expect(stripeOnly.quote({ amountCents: 10_000, method: 'ach', coverFee: false })).toMatchObject({ processor: 'stripe' })
  expect(stripeOnly.cardProcessorFor(10_000, { coverFee: true })).toEqual({ processor: 'stripe', feeCents: { stripe: 330, paypal: 254 } })
  expect(() => stripeOnly.quote({ amountCents: 10_000, method: 'paypal', coverFee: false })).toThrow('PayPal isn’t set up on this deployment.')
})
