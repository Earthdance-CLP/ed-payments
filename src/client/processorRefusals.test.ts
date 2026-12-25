// A processor that wouldn't answer for the app (a revoked token, no permission, too many requests) says nothing about the
// payer's payment method, so they aren't told to enter it again.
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

const UNUSABLE = /couldn’t be used/

describe('checking a saved method', () => {
  test.each([401, 403, 408, 429])('Stripe answering %i isn’t the method’s fault', async (status) => {
    const t = createTest()
    const { stripeCustomerId } = await t.action(api.bids.setup, { user: 'u1', email: 'u1@example.org' })
    const pm = stripe.saveMethod(stripeCustomerId)
    stripe.refuse((c) => (c.path === `/v1/payment_methods/${pm}` ? Response.json({ error: { type: 'api_error', message: 'Stripe says no' } }, { status }) : undefined))
    const said = await t.action(api.bids.verify, { user: 'u1', paymentMethodId: pm }).catch((e: Error) => e.message)
    expect(said).toMatch('Stripe says no')
    expect(said).not.toMatch(UNUSABLE)
    stripe.refuse(() => Response.json({ error: { type: 'invalid_request_error', message: 'No such PaymentMethod' } }, { status: 404 }))
    await expect(t.action(api.bids.verify, { user: 'u1', paymentMethodId: pm })).rejects.toThrow(UNUSABLE)
  })
})

describe('saving a PayPal method', () => {
  const approved = async (t: ReturnType<typeof createTest>) => {
    const { setupTokenId } = await t.action(api.bids.paypalSetup, { user: 'u1', kind: 'card' })
    pp.approveSetup(setupTokenId)
    return setupTokenId
  }

  test('a revoked PayPal token (401) is fetched again and the method saved', async () => {
    const t = createTest()
    const setupTokenId = await approved(t)
    const tokens = pp.tokens
    let revoked = true
    pp.refuse((c) => {
      if (!revoked || !c.path.startsWith('/v3/vault/setup-tokens/')) return undefined
      revoked = false
      return Response.json({ error: 'invalid_token', error_description: 'Token signature verification failed' }, { status: 401 })
    })
    expect(await t.action(api.bids.paypalSave, { user: 'u1', setupTokenId })).toMatchObject({ processor: 'paypal', kind: 'card' })
    expect(pp.tokens).toBe(tokens + 1)
  })

  test.each([403, 429])('PayPal answering %i isn’t the method’s fault', async (status) => {
    const t = createTest()
    const setupTokenId = await approved(t)
    pp.refuse((c) => (c.path.startsWith('/v3/vault/setup-tokens/') ? Response.json({ name: 'REFUSED', message: 'PayPal says no' }, { status }) : undefined))
    const said = await t.action(api.bids.paypalSave, { user: 'u1', setupTokenId }).catch((e: Error) => e.message)
    expect(said).toMatch('PayPal says no')
    expect(said).not.toMatch(UNUSABLE)
  })
})
