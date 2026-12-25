// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SAVED_METHOD_OPTIONS, SAVED_METHOD_TYPES } from '../core/savedMethods.js'
import { forgetScripts, STRIPE_JS } from './embedded.js'
import { StripeOnPagePayment, StripeRetryPayment, StripeSaveMethod, NO_AMOUNT_NOTE, WRONG_PROCESSOR } from './stripe.js'
import { onPagePaymentElementsOptions, phoneForStripe, retryPaymentElementsOptions, saveMethodElementsOptions, type StripeAppearance } from './stripeElements.js'
import { useStripeSetupReturn } from './stripeSetupReturn.js'
import type { OnPagePayment } from '../client/index.js'

type StripeError = { message: string; type?: string; code?: string; payment_intent?: { id: string; status: string; client_secret?: string } }
type Made = {
  key: string
  options: Record<string, unknown>
  element: Record<string, unknown> | null
  updates: unknown[]
  elementUpdates: unknown[]
  handlers: Record<string, (e: unknown) => void>
  destroyed: boolean
}
type Win = Window & { Stripe?: unknown }

let made: Made[]
let scripts: HTMLScriptElement[]
/** Every call the fake Stripe and the app's callbacks got, in order. */
let calls: string[]
let fieldsError: StripeError | undefined
/** While set, the fields' check (elements.submit) waits for it. */
let pendingSubmit: Promise<void> | null
/** What the fake elements.update does: by default records the change and answers at once. */
let updateWith: ((o: unknown) => Promise<void> | void) | null
const confirmSetup =
  vi.fn<(o: { clientSecret: string; redirect: string; confirmParams: { return_url: string } }) => Promise<{ error?: StripeError; setupIntent?: { status: string; payment_method: string } }>>()
const confirmPayment =
  vi.fn<
    (o: {
      clientSecret: string
      redirect: string
      confirmParams: Record<string, unknown>
    }) => Promise<{ error?: StripeError; paymentIntent?: { id?: string; status: string; next_action?: { type: string } } }>
  >()
const retrieveSetupIntent = vi.fn<(secret: string) => Promise<{ error?: StripeError; setupIntent?: { status: string; payment_method: string | null } }>>()

async function finishScript(outcome: 'load' | 'error' = 'load') {
  const el = await waitFor(() => {
    const found = scripts.find((s) => s.src === STRIPE_JS)
    if (!found) throw new Error('no Stripe.js script')
    return found
  })
  act(() => {
    el.dispatchEvent(new Event(outcome))
  })
}

/** Stripe.js loaded and the Payment Element ready: the button is on. */
async function ready(name: string) {
  await finishScript()
  const button = await screen.findByRole('button', { name })
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false))
  return button
}

const press = (button: HTMLElement) =>
  act(async () => {
    fireEvent.click(button)
  })

beforeEach(() => {
  forgetScripts()
  scripts = []
  vi.spyOn(document.head, 'appendChild').mockImplementation(<T extends Node>(node: T): T => {
    if (node instanceof HTMLScriptElement) scripts.push(node)
    return node
  })
  made = []
  calls = []
  fieldsError = undefined
  pendingSubmit = null
  updateWith = null
  confirmSetup.mockReset().mockImplementation(async (o) => {
    calls.push(`confirmSetup ${o.clientSecret}`)
    return { setupIntent: { status: 'succeeded', payment_method: 'pm_1' } }
  })
  confirmPayment.mockReset().mockImplementation(async (o) => {
    calls.push(`confirmPayment ${o.clientSecret}`)
    return { paymentIntent: { status: 'succeeded' } }
  })
  retrieveSetupIntent.mockReset()
  ;(window as Win).Stripe = (key: string) => ({
    elements: (options: Record<string, unknown>) => {
      const m: Made = { key, options, element: null, updates: [], elementUpdates: [], handlers: {}, destroyed: false }
      made.push(m)
      return {
        create: (_type: string, o: Record<string, unknown>) => {
          m.element = o
          return {
            on: (event: string, handler: (e: unknown) => void) => {
              m.handlers[event] = handler
            },
            mount: () => setTimeout(() => act(() => m.handlers.ready?.({}))),
            update: (u: unknown) => void m.elementUpdates.push(u),
            destroy: () => {
              m.destroyed = true
            },
          }
        },
        submit: async () => {
          calls.push('submit')
          await pendingSubmit
          return { error: fieldsError }
        },
        update: (o: unknown) => {
          m.updates.push(o)
          return updateWith?.(o)
        },
      }
    },
    confirmSetup,
    confirmPayment,
    retrieveSetupIntent,
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete (window as Win).Stripe
  vi.useRealTimers()
  window.history.replaceState(null, '', '/')
})

const night: StripeAppearance = { theme: 'night', variables: { colorText: '#fafafa' } }

test('the form’s options are the ones the library’s intents are made with', () => {
  expect(saveMethodElementsOptions(['card', 'ach'])).toEqual({
    mode: 'setup',
    currency: 'usd',
    setupFutureUsage: 'off_session',
    allowedPaymentMethodTypes: [...SAVED_METHOD_TYPES],
    paymentMethodOptions: SAVED_METHOD_OPTIONS,
  })
  expect(saveMethodElementsOptions([])).toEqual(saveMethodElementsOptions(['card', 'ach']))
  expect(saveMethodElementsOptions(['ach'])).toMatchObject({ allowedPaymentMethodTypes: ['us_bank_account'], paymentMethodOptions: SAVED_METHOD_OPTIONS })
  expect(saveMethodElementsOptions(['card'])).toMatchObject({ allowedPaymentMethodTypes: ['card'], paymentMethodOptions: {} })
  expect(retryPaymentElementsOptions(12_000, night)).toEqual({
    mode: 'payment',
    currency: 'usd',
    amount: 12_000,
    allowedPaymentMethodTypes: [...SAVED_METHOD_TYPES],
    paymentMethodOptions: SAVED_METHOD_OPTIONS,
    appearance: night,
  })
})

test('saving: the form shows with no SetupIntent, card first, in the deferred-intent options and the app’s appearance', async () => {
  const createSetupIntent = vi.fn(() => Promise.resolve('seti_1_secret_x'))
  render(<StripeSaveMethod publishableKey="pk_test_1" methods={['card', 'ach']} createSetupIntent={createSetupIntent} onSaved={() => Promise.resolve()} submitLabel="Place bid" appearance={night} />)
  await ready('Place bid')
  expect(made).toHaveLength(1)
  expect(made[0].key).toBe('pk_test_1')
  expect(made[0].options).toEqual({ ...saveMethodElementsOptions(['card', 'ach']), appearance: night })
  expect(made[0].element).toEqual({ paymentMethodOrder: ['card', 'us_bank_account'], layout: { type: 'accordion', defaultCollapsed: false } })
  expect(createSetupIntent).not.toHaveBeenCalled()
  expect(confirmSetup).not.toHaveBeenCalled()
})

test('saving: with the payer given, Stripe doesn’t ask their name and email again (Link’s email filled in), and they go on the method saved', async () => {
  const onSaved = vi.fn(() => Promise.resolve())
  render(
    <StripeSaveMethod
      publishableKey="pk_test_1"
      payer={{ name: 'Ada Lovelace', email: 'ada@example.org' }}
      createSetupIntent={() => Promise.resolve('seti_1_secret_x')}
      onSaved={onSaved}
      submitLabel="Place bid"
    />,
  )
  const button = await ready('Place bid')
  expect(made[0].element).toEqual({
    paymentMethodOrder: ['card', 'us_bank_account'],
    layout: { type: 'accordion', defaultCollapsed: false },
    fields: { billingDetails: { name: 'never', email: 'never' } },
    defaultValues: { billingDetails: { name: 'Ada Lovelace', email: 'ada@example.org' } },
  })
  await press(button)
  expect(confirmSetup.mock.calls[0][0].confirmParams).toEqual({ return_url: window.location.href, payment_method_data: { billing_details: { name: 'Ada Lovelace', email: 'ada@example.org' } } })
  expect(onSaved).toHaveBeenCalledWith('pm_1')
})

test('saving: fields Stripe finds incomplete are said, and no SetupIntent is made', async () => {
  const createSetupIntent = vi.fn(() => Promise.resolve('seti_1_secret_x'))
  const onSaved = vi.fn(() => Promise.resolve())
  render(<StripeSaveMethod publishableKey="pk_test_1" createSetupIntent={createSetupIntent} onSaved={onSaved} submitLabel="Place bid" />)
  const button = await ready('Place bid')
  fieldsError = { message: 'Your card number is incomplete.' }
  await press(button)
  expect(screen.getByRole('alert').textContent).toBe('Your card number is incomplete.')
  expect(calls).toEqual(['submit'])
  expect(createSetupIntent).not.toHaveBeenCalled()
  expect(onSaved).not.toHaveBeenCalled()
})

test('saving: the button checks the fields, then gets the SetupIntent, has Stripe confirm it, then calls onSaved with the method', async () => {
  const createSetupIntent = vi.fn(async () => {
    calls.push('createSetupIntent')
    return 'seti_1_secret_x'
  })
  const onSaved = vi.fn(async (id: string) => void calls.push(`onSaved ${id}`))
  render(<StripeSaveMethod publishableKey="pk_test_1" createSetupIntent={createSetupIntent} onSaved={onSaved} submitLabel="Place bid" note="Only charged if you win." />)
  await press(await ready('Place bid'))
  expect(calls).toEqual(['submit', 'createSetupIntent', 'confirmSetup seti_1_secret_x', 'onSaved pm_1'])
  expect(confirmSetup.mock.calls[0][0]).toMatchObject({ redirect: 'if_required', confirmParams: { return_url: window.location.href } })
  expect(screen.getByText('Only charged if you win.')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('saving: Stripe refusing the method is said; the payer can try again', async () => {
  const createSetupIntent = vi.fn(() => Promise.resolve('seti_1_secret_x'))
  const onSaved = vi.fn(() => Promise.resolve())
  confirmSetup.mockResolvedValueOnce({ error: { type: 'card_error', message: 'Your card was declined.' } })
  render(<StripeSaveMethod publishableKey="pk_test_1" createSetupIntent={createSetupIntent} onSaved={onSaved} submitLabel="Place bid" />)
  const button = await ready('Place bid')
  await press(button)
  expect(screen.getByRole('alert').textContent).toBe('Your card was declined.')
  expect(onSaved).not.toHaveBeenCalled()
  await press(button)
  expect(createSetupIntent).toHaveBeenCalledTimes(2)
  expect(onSaved).toHaveBeenCalledWith('pm_1')
})

test('saving: the app refusing (onSaved throws) is said; again uses the same method, until the payer changes the fields', async () => {
  const createSetupIntent = vi.fn(() => Promise.resolve('seti_1_secret_x'))
  const onSaved = vi.fn<(id: string) => Promise<void>>().mockRejectedValueOnce(new ConvexError('Your bid must be at least $50.00')).mockResolvedValue()
  render(<StripeSaveMethod publishableKey="pk_test_1" createSetupIntent={createSetupIntent} onSaved={onSaved} submitLabel="Place bid" />)
  const button = await ready('Place bid')
  await press(button)
  expect(screen.getByRole('alert').textContent).toBe('Your bid must be at least $50.00')
  await press(button)
  expect(createSetupIntent).toHaveBeenCalledTimes(1)
  expect(onSaved).toHaveBeenNthCalledWith(2, 'pm_1')

  act(() => made[0].handlers.change?.({}))
  await press(button)
  expect(createSetupIntent).toHaveBeenCalledTimes(2)
})

test('saving: a new appearance restyles the form in place; new methods mount it again', async () => {
  const props = { publishableKey: 'pk_test_1', createSetupIntent: () => Promise.resolve('s'), onSaved: () => Promise.resolve(), submitLabel: 'Place bid' }
  const { rerender } = render(<StripeSaveMethod {...props} methods={['card', 'ach']} appearance={{ theme: 'stripe' }} />)
  await ready('Place bid')
  rerender(<StripeSaveMethod {...props} methods={['card', 'ach']} appearance={{ theme: 'stripe' }} />)
  rerender(<StripeSaveMethod {...props} methods={['card', 'ach']} appearance={night} />)
  expect(made).toHaveLength(1)
  expect(made[0].updates).toEqual([{ appearance: night }])

  rerender(<StripeSaveMethod {...props} methods={['ach']} appearance={night} />)
  await waitFor(() => expect(made).toHaveLength(2))
  expect(made[0].destroyed).toBe(true)
  expect(made[1].options).toMatchObject({ allowedPaymentMethodTypes: ['us_bank_account'], appearance: night })
})

test('saving: Stripe.js not loading says so and leaves the button off', async () => {
  render(<StripeSaveMethod publishableKey="pk_test_1" createSetupIntent={() => Promise.resolve('s')} onSaved={() => Promise.resolve()} submitLabel="Place bid" />)
  await finishScript('error')
  expect((await screen.findByRole('alert')).textContent).toMatch(/didn’t load/)
  expect(screen.getByRole('button', { name: 'Place bid' }).hasAttribute('disabled')).toBe(true)
})

test('retry: the form shows for the amount with no PaymentIntent; Pay checks the fields, gets it, confirms, and reports paid', async () => {
  const createPayment = vi.fn(async () => {
    calls.push('createPayment')
    return 'pi_1_secret_x'
  })
  const onPaid = vi.fn()
  render(<StripeRetryPayment publishableKey="pk_test_1" amountCents={12_000} createPayment={createPayment} onPaid={onPaid} submitLabel="Pay $120.00" />)
  const button = await ready('Pay $120.00')
  expect(made[0].options).toEqual(retryPaymentElementsOptions(12_000, {}))
  expect(createPayment).not.toHaveBeenCalled()

  fieldsError = { message: 'Your card number is incomplete.' }
  await press(button)
  expect(createPayment).not.toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toBe('Your card number is incomplete.')

  fieldsError = undefined
  await press(button)
  expect(calls).toEqual(['submit', 'submit', 'createPayment', 'confirmPayment pi_1_secret_x'])
  expect(onPaid).toHaveBeenCalledWith('succeeded')
  expect(button.hasAttribute('disabled')).toBe(true)
})

test('retry: with the payer given, Stripe doesn’t ask their name and email again, and they go on the method that pays', async () => {
  const onPaid = vi.fn()
  render(
    <StripeRetryPayment
      publishableKey="pk_test_1"
      amountCents={500}
      payer={{ name: 'Ada Lovelace', email: 'ada@example.org' }}
      createPayment={() => Promise.resolve('pi_1_secret_x')}
      onPaid={onPaid}
      submitLabel="Pay"
    />,
  )
  const button = await ready('Pay')
  expect(made[0].element).toMatchObject({ fields: { billingDetails: { name: 'never', email: 'never' } }, defaultValues: { billingDetails: { name: 'Ada Lovelace', email: 'ada@example.org' } } })
  await press(button)
  expect(confirmPayment.mock.calls[0][0].confirmParams).toEqual({ return_url: window.location.href, payment_method_data: { billing_details: { name: 'Ada Lovelace', email: 'ada@example.org' } } })
  expect(onPaid).toHaveBeenCalledWith('succeeded')
})

test('retry: a bank payment on its way is reported as processing; a decline is said and can be tried again', async () => {
  const onPaid = vi.fn()
  confirmPayment.mockResolvedValueOnce({ error: { type: 'card_error', message: 'Your card was declined.' } }).mockResolvedValueOnce({ paymentIntent: { status: 'processing' } })
  render(<StripeRetryPayment publishableKey="pk_test_1" amountCents={500} createPayment={() => Promise.resolve('pi_1_secret_x')} onPaid={onPaid} submitLabel="Pay" />)
  const button = await ready('Pay')
  await press(button)
  expect(screen.getByRole('alert').textContent).toBe('Your card was declined.')
  await press(button)
  expect(onPaid).toHaveBeenCalledWith('processing')
})

test('retry: the form leaves a redirect’s return to the page (checkoutReturnToken), reporting nothing itself', async () => {
  window.history.replaceState(null, '', '/pay?payment_intent=pi_1&payment_intent_client_secret=pi_1_secret_x&redirect_status=succeeded')
  const onPaid = vi.fn()
  render(<StripeRetryPayment publishableKey="pk_test_1" amountCents={500} createPayment={() => Promise.resolve('pi_1_secret_x')} onPaid={onPaid} submitLabel="Pay" />)
  await ready('Pay')
  expect(onPaid).not.toHaveBeenCalled()
})

test('retry: a lost connection is not a decline: the payer goes to the return page with the PaymentIntent, and no press pays again', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // As Stripe.js answers when it couldn't reach Stripe: no response, so no payment_intent.
  confirmPayment.mockResolvedValueOnce({ error: { type: 'api_connection_error', message: 'Network error' } })
  const onPaid = vi.fn()
  const navigate = vi.fn()
  const createPayment = vi.fn(() => Promise.resolve('pi_1_secret_x'))
  render(
    <StripeRetryPayment publishableKey="pk_test_1" amountCents={500} createPayment={createPayment} onPaid={onPaid} returnUrl="https://app.example.org/bids/b1" navigate={navigate} submitLabel="Pay" />,
  )
  const button = await ready('Pay')
  await press(button)
  expect(navigate).toHaveBeenCalledWith('https://app.example.org/bids/b1?payment_intent=pi_1')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(onPaid).not.toHaveBeenCalled()
  await press(button)
  expect(createPayment).toHaveBeenCalledTimes(1)
})

/** How Stripe.js answers a 3-D Secure check the payer failed or closed: not a card_error, and the PaymentIntent asks for a method again. */
const failed3ds: StripeError = {
  type: 'invalid_request_error',
  code: 'payment_intent_authentication_failure',
  message: 'We are unable to authenticate your payment method.',
}

test.each([
  ['by its code', failed3ds],
  ['by the PaymentIntent asking for a method again', { ...failed3ds, code: undefined, payment_intent: { id: 'pi_1', status: 'requires_payment_method' } }],
])('retry: a failed 3-D Secure check (%s) is the payer’s to fix: Stripe’s sentence is said and they can pay again', async (_how, error) => {
  confirmPayment.mockResolvedValueOnce({ error })
  const onPaid = vi.fn()
  const navigate = vi.fn()
  render(
    <StripeRetryPayment
      publishableKey="pk_test_1"
      amountCents={500}
      createPayment={() => Promise.resolve('pi_1_secret_x')}
      onPaid={onPaid}
      returnUrl="https://app.example.org/bids/b1"
      navigate={navigate}
      submitLabel="Pay"
    />,
  )
  const button = await ready('Pay')
  await press(button)
  expect(screen.getByRole('alert').textContent).toBe('We are unable to authenticate your payment method.')
  expect(navigate).not.toHaveBeenCalled()
  await press(button)
  expect(onPaid).toHaveBeenCalledWith('succeeded')
})

test('retry: with no returnUrl, a payment whose outcome isn’t known loads this page again with the PaymentIntent', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
  confirmPayment.mockResolvedValueOnce({ error: { type: 'api_connection_error', message: 'Network error' } })
  const navigate = vi.fn()
  window.history.replaceState(null, '', '/bids/b1?tab=pay')
  render(<StripeRetryPayment publishableKey="pk_test_1" amountCents={500} createPayment={() => Promise.resolve('pi_1_secret_x')} onPaid={() => {}} navigate={navigate} submitLabel="Pay" />)
  await press(await ready('Pay'))
  expect(assign).toHaveBeenCalledTimes(1)
  const to = new URL(String(assign.mock.calls[0][0]))
  expect(to.pathname + to.search).toBe('/bids/b1?tab=pay&payment_intent=pi_1')
  // The app's router might change only the address, which this page read when it loaded.
  expect(navigate).not.toHaveBeenCalled()
})

test('retry: a bank account typed in, waiting on micro-deposits, goes to the return page: neither paid nor refused', async () => {
  confirmPayment.mockResolvedValueOnce({ paymentIntent: { id: 'pi_1', status: 'requires_action', next_action: { type: 'verify_with_microdeposits' } } })
  const onPaid = vi.fn()
  const navigate = vi.fn()
  render(
    <StripeRetryPayment
      publishableKey="pk_test_1"
      amountCents={500}
      createPayment={() => Promise.resolve('pi_1_secret_x')}
      onPaid={onPaid}
      returnUrl="https://app.example.org/bids/b1"
      navigate={navigate}
      submitLabel="Pay"
    />,
  )
  const button = await ready('Pay')
  await press(button)
  expect(navigate).toHaveBeenCalledWith('https://app.example.org/bids/b1?payment_intent=pi_1')
  expect(onPaid).not.toHaveBeenCalled()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(button.hasAttribute('disabled')).toBe(true)
})

const stripeOnPage = (n: number): OnPagePayment => ({ processor: 'stripe', clientSecret: `pi_${n}_secret_x`, returnUrl: 'https://app.example.org/donate/thanks' })

test('on-page: the form shows for the amount with nothing started, the payer’s name and email not asked for again', async () => {
  const start = vi.fn(() => Promise.resolve(stripeOnPage(1)))
  render(<StripeOnPagePayment publishableKey="pk_test_1" amountCents={2_500} payer={{ name: 'Ada Lovelace', email: 'ada@example.org' }} start={start} submitLabel="Give $25" appearance={night} />)
  await ready('Give $25')
  expect(made).toHaveLength(1)
  expect(made[0].options).toEqual(onPagePaymentElementsOptions(2_500, {}, night))
  expect(made[0].options).not.toHaveProperty('setupFutureUsage')
  expect(made[0].element).toEqual({
    paymentMethodOrder: ['card', 'us_bank_account'],
    layout: { type: 'accordion', defaultCollapsed: false },
    fields: { billingDetails: { name: 'never', email: 'never' } },
    defaultValues: { billingDetails: { name: 'Ada Lovelace', email: 'ada@example.org' } },
  })
  expect(start).not.toHaveBeenCalled()
  expect(confirmPayment).not.toHaveBeenCalled()
})

test('on-page: a new name or email for the payer goes into Link’s and Stripe’s defaults in place, keeping what the payer typed', async () => {
  const props = { publishableKey: 'pk_test_1', amountCents: 2_500, start: () => Promise.resolve(stripeOnPage(1)), submitLabel: 'Give $25' }
  const { rerender } = render(<StripeOnPagePayment {...props} payer={{ name: 'Ada Lovelace', email: 'ada@example.org' }} />)
  await ready('Give $25')
  rerender(<StripeOnPagePayment {...props} payer={{ name: 'Ada Lovelace', email: 'ada@example.org' }} />)
  rerender(<StripeOnPagePayment {...props} payer={{ name: 'Ada King', email: 'ada@example.com' }} />)
  expect(made).toHaveLength(1)
  expect(made[0].elementUpdates).toEqual([{ defaultValues: { billingDetails: { name: 'Ada King', email: 'ada@example.com' } } }])
})

test('on-page: a schedule’s first payment saves the method; a new amount is shown in place, keeping what the payer typed', async () => {
  const props = { publishableKey: 'pk_test_1', start: () => Promise.resolve(stripeOnPage(1)), submitLabel: 'Give monthly' }
  const { rerender } = render(<StripeOnPagePayment {...props} amountCents={2_500} saveForLater />)
  await ready('Give monthly')
  expect(made[0].options).toEqual(onPagePaymentElementsOptions(2_500, { saveForLater: true }, {}))
  expect(made[0].options).toMatchObject({ mode: 'payment', amount: 2_500, setupFutureUsage: 'off_session', allowedPaymentMethodTypes: [...SAVED_METHOD_TYPES] })
  rerender(<StripeOnPagePayment {...props} amountCents={5_000} saveForLater />)
  expect(made).toHaveLength(1)
  expect(made[0].updates).toEqual([{ amount: 5_000 }])
})

test('on-page: switching between one-off and monthly, or between methods, changes the form in place, keeping what the payer typed', async () => {
  const props = { publishableKey: 'pk_test_1', amountCents: 2_500, start: () => Promise.resolve(stripeOnPage(1)), submitLabel: 'Give $25' }
  const { rerender } = render(<StripeOnPagePayment {...props} />)
  await ready('Give $25')
  rerender(<StripeOnPagePayment {...props} saveForLater />)
  rerender(<StripeOnPagePayment {...props} />)
  rerender(<StripeOnPagePayment {...props} methods={['ach']} />)
  expect(made).toHaveLength(1)
  expect(made[0].destroyed).toBe(false)
  expect(made[0].updates).toEqual([
    { setupFutureUsage: 'off_session', allowedPaymentMethodTypes: [...SAVED_METHOD_TYPES], paymentMethodOptions: SAVED_METHOD_OPTIONS },
    { setupFutureUsage: null, allowedPaymentMethodTypes: [...SAVED_METHOD_TYPES], paymentMethodOptions: SAVED_METHOD_OPTIONS },
    { setupFutureUsage: null, allowedPaymentMethodTypes: ['us_bank_account'], paymentMethodOptions: SAVED_METHOD_OPTIONS },
  ])
})

test('on-page: a frequency chosen during a press waits for it, and the press waits for a change Stripe is still applying', async () => {
  let finishUpdate = () => {}
  updateWith = () =>
    new Promise<void>((resolve) => {
      finishUpdate = () => {
        calls.push('updated')
        resolve()
      }
    })
  let answer: (p: OnPagePayment) => void = () => {}
  const start = vi.fn(() => {
    calls.push('start')
    return new Promise<OnPagePayment>((resolve) => (answer = resolve))
  })
  confirmPayment.mockImplementation(async (o) => {
    calls.push(`confirmPayment ${o.clientSecret}`)
    return { error: { type: 'card_error', message: 'Your card was declined.' } }
  })
  const props = { publishableKey: 'pk_test_1', amountCents: 2_500, start, submitLabel: 'Give $25' }
  const { rerender } = render(<StripeOnPagePayment {...props} />)
  const button = await ready('Give $25')
  await press(button)
  rerender(<StripeOnPagePayment {...props} saveForLater />)
  expect(made[0].updates).toEqual([])
  await act(async () => answer(stripeOnPage(1)))
  await screen.findByText('Your card was declined.')
  await waitFor(() => expect(made[0].updates).toHaveLength(1))
  expect(made[0].updates[0]).toMatchObject({ setupFutureUsage: 'off_session' })

  calls = []
  await press(screen.getByRole('button', { name: 'Give $25' }))
  expect(calls).toEqual([])
  await act(async () => finishUpdate())
  await waitFor(() => expect(calls).toEqual(['updated', 'submit', 'start']))
  expect(made).toHaveLength(1)
})

test('on-page: a change Stripe.js refuses to make in place mounts the form again with it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  updateWith = () => Promise.reject(new Error('Unsupported update'))
  const props = { publishableKey: 'pk_test_1', amountCents: 2_500, start: () => Promise.resolve(stripeOnPage(1)), submitLabel: 'Give $25' }
  const { rerender } = render(<StripeOnPagePayment {...props} />)
  await ready('Give $25')
  rerender(<StripeOnPagePayment {...props} saveForLater />)
  await waitFor(() => expect(made).toHaveLength(2))
  expect(made[0].destroyed).toBe(true)
  expect(made[1].options).toEqual(onPagePaymentElementsOptions(2_500, { saveForLater: true }, {}))
})

test('on-page: a frequency chosen while Stripe.js loads is in the form it mounts', async () => {
  const props = { publishableKey: 'pk_test_1', amountCents: 2_500, start: () => Promise.resolve(stripeOnPage(1)), submitLabel: 'Give $25' }
  const { rerender } = render(<StripeOnPagePayment {...props} />)
  rerender(<StripeOnPagePayment {...props} saveForLater />)
  await ready('Give $25')
  expect(made).toHaveLength(1)
  expect(made[0].options).toEqual(onPagePaymentElementsOptions(2_500, { saveForLater: true }, {}))
})

test('on-page: methods narrows the form to what start asks for, as the PaymentIntent is made', async () => {
  render(<StripeOnPagePayment publishableKey="pk_test_1" amountCents={2_500} methods={['ach']} start={() => Promise.resolve(stripeOnPage(1))} submitLabel="Give $25" />)
  await ready('Give $25')
  expect(made[0].options).toEqual(onPagePaymentElementsOptions(2_500, { methods: ['ach'] }, {}))
  expect(made[0].options).toMatchObject({ allowedPaymentMethodTypes: ['us_bank_account'], paymentMethodOptions: SAVED_METHOD_OPTIONS })
  expect(onPagePaymentElementsOptions(2_500, { methods: ['card'] })).toMatchObject({ allowedPaymentMethodTypes: ['card'], paymentMethodOptions: {} })
})

test('on-page: no amount yet shows no form until there is one; an amount that isn’t one leaves the form as it is with the button off', async () => {
  const props = { publishableKey: 'pk_test_1', start: () => Promise.resolve(stripeOnPage(1)), submitLabel: 'Give' }
  const { rerender } = render(<StripeOnPagePayment {...props} amountCents={0} />)
  await act(() => new Promise((r) => setTimeout(r, 10)))
  expect(scripts).toHaveLength(0)
  expect(made).toHaveLength(0)
  rerender(<StripeOnPagePayment {...props} amountCents={2_500} />)
  const button = await ready('Give')
  expect(made[0].options).toMatchObject({ amount: 2_500 })
  rerender(<StripeOnPagePayment {...props} amountCents={Number.NaN} />)
  expect(button.hasAttribute('disabled')).toBe(true)
  rerender(<StripeOnPagePayment {...props} amountCents={3_000} />)
  expect(made).toHaveLength(1)
  expect(made[0].updates).toEqual([{ amount: 3_000 }])
  expect(button.hasAttribute('disabled')).toBe(false)
})

test('on-page: the press checks the fields first; incomplete fields start nothing', async () => {
  const start = vi.fn(() => Promise.resolve(stripeOnPage(1)))
  render(<StripeOnPagePayment publishableKey="pk_test_1" amountCents={2_500} start={start} submitLabel="Give $25" />)
  const button = await ready('Give $25')
  fieldsError = { message: 'Your card number is incomplete.' }
  await press(button)
  expect(screen.getByRole('alert').textContent).toBe('Your card number is incomplete.')
  expect(calls).toEqual(['submit'])
  expect(start).not.toHaveBeenCalled()
})

test('on-page: a decline is said; the next press starts again and pays, then goes to the return page with the PaymentIntent', async () => {
  let n = 0
  const start = vi.fn(async () => {
    calls.push('start')
    return stripeOnPage(++n)
  })
  const navigate = vi.fn()
  confirmPayment.mockImplementationOnce(async (o) => {
    calls.push(`confirmPayment ${o.clientSecret}`)
    return { error: { type: 'card_error', message: 'Your card was declined.' } }
  })
  confirmPayment.mockImplementationOnce(async (o) => {
    calls.push(`confirmPayment ${o.clientSecret}`)
    return { paymentIntent: { id: 'pi_2', status: 'succeeded' } }
  })
  render(<StripeOnPagePayment publishableKey="pk_test_1" amountCents={2_500} payer={{ name: 'Ada Lovelace', email: 'ada@example.org' }} start={start} submitLabel="Give $25" navigate={navigate} />)
  const button = await ready('Give $25')
  await press(button)
  expect(screen.getByRole('alert').textContent).toBe('Your card was declined.')
  expect(navigate).not.toHaveBeenCalled()
  await press(button)
  expect(calls).toEqual(['submit', 'start', 'confirmPayment pi_1_secret_x', 'submit', 'start', 'confirmPayment pi_2_secret_x'])
  expect(confirmPayment.mock.calls[1][0]).toMatchObject({
    redirect: 'if_required',
    confirmParams: { return_url: 'https://app.example.org/donate/thanks', payment_method_data: { billing_details: { name: 'Ada Lovelace', email: 'ada@example.org' } } },
  })
  expect(navigate).toHaveBeenCalledWith('https://app.example.org/donate/thanks?payment_intent=pi_2')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(button.hasAttribute('disabled')).toBe(true)
})

test('on-page: the app refusing to start (a ConvexError) is said in its words, and nothing is confirmed', async () => {
  const start = vi
    .fn()
    .mockRejectedValueOnce(new ConvexError({ code: 'too_small', message: 'Give at least $5.' }))
    .mockResolvedValue(stripeOnPage(1))
  render(<StripeOnPagePayment publishableKey="pk_test_1" amountCents={400} start={start} submitLabel="Give" navigate={() => {}} />)
  const button = await ready('Give')
  await press(button)
  expect(screen.getByRole('alert').textContent).toBe('Give at least $5.')
  expect(confirmPayment).not.toHaveBeenCalled()
})

test('on-page: any other error from start is the form’s own sentence, never Convex’s wire text; the error goes to the console', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const wire = new Error('[CONVEX A(donations:start)] [Request ID: 5f] Server Error\nUncaught Error: Checkout co_1 was closed while it started.\n  at x')
  render(<StripeOnPagePayment publishableKey="pk_test_1" amountCents={400} start={() => Promise.reject(wire)} submitLabel="Give" navigate={() => {}} />)
  await press(await ready('Give'))
  expect(screen.getByRole('alert').textContent).toBe('The payment couldn’t be started. Please try again.')
  expect(warn).toHaveBeenCalledWith('payments:', wire)
  expect(confirmPayment).not.toHaveBeenCalled()
})

test('on-page: a confirm error that isn’t the payer’s to fix (a lost connection) goes to the return page, which asks how it stands', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  confirmPayment.mockResolvedValueOnce({ error: { type: 'api_connection_error', message: 'Network error', payment_intent: { id: 'pi_1', status: 'requires_confirmation' } } })
  const navigate = vi.fn()
  const start = vi.fn(() => Promise.resolve(stripeOnPage(1)))
  render(<StripeOnPagePayment publishableKey="pk_test_1" amountCents={2_500} start={start} submitLabel="Give $25" navigate={navigate} />)
  const button = await ready('Give $25')
  await press(button)
  expect(navigate).toHaveBeenCalledWith('https://app.example.org/donate/thanks?payment_intent=pi_1')
  expect(screen.queryByRole('alert')).toBeNull()
  await press(button)
  expect(start).toHaveBeenCalledTimes(1)
})

test.each([
  ['by its code', failed3ds],
  ['by the PaymentIntent asking for a method again', { ...failed3ds, code: undefined, payment_intent: { id: 'pi_1', status: 'requires_payment_method' } }],
])('on-page: a failed 3-D Secure check (%s) is the payer’s to fix: Stripe’s sentence is said and they can pay again', async (_how, error) => {
  confirmPayment.mockResolvedValueOnce({ error })
  const navigate = vi.fn()
  const start = vi.fn(() => Promise.resolve(stripeOnPage(1)))
  render(<StripeOnPagePayment publishableKey="pk_test_1" amountCents={2_500} start={start} submitLabel="Give $25" navigate={navigate} />)
  const button = await ready('Give $25')
  await press(button)
  expect(screen.getByRole('alert').textContent).toBe('We are unable to authenticate your payment method.')
  expect(navigate).not.toHaveBeenCalled()
  await press(button)
  expect(start).toHaveBeenCalledTimes(2)
})

test('a confirm error is logged by its type, code and message only: the PaymentIntent in it carries its client secret', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  confirmPayment.mockResolvedValueOnce({
    error: { type: 'invalid_request_error', code: 'payment_intent_unexpected_state', message: 'Already paid.', payment_intent: { id: 'pi_1', status: 'succeeded', client_secret: 'pi_1_secret_x' } },
  })
  render(<StripeOnPagePayment publishableKey="pk_test_1" amountCents={2_500} start={() => Promise.resolve(stripeOnPage(1))} submitLabel="Give $25" navigate={() => {}} />)
  await press(await ready('Give $25'))
  expect(warn).toHaveBeenCalledWith(expect.any(String), { type: 'invalid_request_error', code: 'payment_intent_unexpected_state', message: 'Already paid.' })
  expect(JSON.stringify(warn.mock.calls)).not.toContain('secret')
})

test('on-page: a lost connection whose error names no PaymentIntent still reaches the return page with it, from the client secret', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  confirmPayment.mockResolvedValueOnce({ error: { type: 'api_connection_error', message: 'Network error' } })
  const navigate = vi.fn()
  render(<StripeOnPagePayment publishableKey="pk_test_1" amountCents={2_500} start={() => Promise.resolve(stripeOnPage(7))} submitLabel="Give $25" navigate={navigate} />)
  await press(await ready('Give $25'))
  expect(navigate).toHaveBeenCalledWith('https://app.example.org/donate/thanks?payment_intent=pi_7')
})

test('on-page: an amount changed during a press waits for it, so the form stays what the payment was made for', async () => {
  let confirmed: (r: { error?: StripeError }) => void = () => {}
  confirmPayment.mockImplementation(() => new Promise((resolve) => (confirmed = resolve)))
  const props = { publishableKey: 'pk_test_1', start: () => Promise.resolve(stripeOnPage(1)), submitLabel: 'Give' }
  const { rerender } = render(<StripeOnPagePayment {...props} amountCents={2_500} />)
  await press(await ready('Give'))
  rerender(<StripeOnPagePayment {...props} amountCents={5_000} />)
  expect(made[0].updates).toEqual([])
  await act(async () => confirmed({ error: { type: 'card_error', message: 'Your card was declined.' } }))
  expect(made[0].updates).toEqual([{ amount: 5_000 }])
})

test('on-page: a form taken away during a press says it is over (onBusy false) only once Stripe has answered', async () => {
  let confirmed: (r: { error?: StripeError }) => void = () => {}
  confirmPayment.mockImplementation(() => new Promise((resolve) => (confirmed = resolve)))
  const onBusy = vi.fn()
  const { unmount } = render(<StripeOnPagePayment publishableKey="pk_test_1" amountCents={2_500} start={() => Promise.resolve(stripeOnPage(1))} submitLabel="Give $25" onBusy={onBusy} />)
  await press(await ready('Give $25'))
  unmount()
  await act(async () => {})
  expect(onBusy).toHaveBeenLastCalledWith(true)
  await act(async () => confirmed({ error: { type: 'card_error', message: 'Your card was declined.' } }))
  expect(onBusy).toHaveBeenLastCalledWith(false)
})

test('on-page: a start that made the payment for PayPal is refused before Stripe confirms anything', async () => {
  const start = vi.fn(() => Promise.resolve<OnPagePayment>({ processor: 'paypal', orderId: 'ORDER1', clientId: 'client-1', returnUrl: 'https://app.example.org/donate/thanks' }))
  render(<StripeOnPagePayment publishableKey="pk_test_1" amountCents={2_500} start={start} submitLabel="Give $25" navigate={vi.fn()} />)
  await press(await ready('Give $25'))
  expect(screen.getByRole('alert').textContent).toBe(WRONG_PROCESSOR)
  expect(confirmPayment).not.toHaveBeenCalled()
})

test('on-page: a press starts the payment the form had when pressed, though the app’s start changes while the fields are checked', async () => {
  let checked: () => void = () => {}
  const first = vi.fn(() => Promise.resolve(stripeOnPage(1)))
  const second = vi.fn(() => Promise.resolve(stripeOnPage(2)))
  const props = { publishableKey: 'pk_test_1', amountCents: 2_500, submitLabel: 'Give $25', navigate: vi.fn() }
  const { rerender } = render(<StripeOnPagePayment {...props} start={first} />)
  const button = await ready('Give $25')
  pendingSubmit = new Promise<void>((resolve) => (checked = resolve))
  fireEvent.click(button)
  rerender(<StripeOnPagePayment {...props} start={second} />)
  await act(async () => checked())
  await waitFor(() => expect(confirmPayment).toHaveBeenCalled())
  expect(first).toHaveBeenCalledTimes(1)
  expect(second).not.toHaveBeenCalled()
})

test('on-page: with no amount yet the form says what it waits for, and is never slow (no other way to pay is offered)', async () => {
  vi.useFakeTimers()
  const onLoad = vi.fn()
  render(<StripeOnPagePayment publishableKey="pk_test_1" amountCents={0} start={() => Promise.resolve(stripeOnPage(1))} submitLabel="Give" onLoad={onLoad} />)
  expect(screen.getByText(NO_AMOUNT_NOTE)).toBeTruthy()
  await act(async () => void vi.advanceTimersByTime(20_000))
  expect(onLoad).not.toHaveBeenCalledWith('slow')
  expect(scripts).toHaveLength(0)
})

test('setup return: not back from a redirect is none, and loads nothing', () => {
  const { result } = renderHook(() => useStripeSetupReturn('pk_test_1', '?foo=1'))
  expect(result.current).toEqual({ state: 'none' })
  expect(scripts).toHaveLength(0)
})

test('setup return: the SetupIntent in the address is asked about; saved gives its method', async () => {
  retrieveSetupIntent.mockResolvedValue({ setupIntent: { status: 'succeeded', payment_method: 'pm_9' } })
  const { result } = renderHook(() => useStripeSetupReturn('pk_test_1', '?setup_intent=seti_1&setup_intent_client_secret=seti_1_secret_x&redirect_status=succeeded'))
  expect(result.current).toEqual({ state: 'checking' })
  await finishScript()
  await waitFor(() => expect(result.current).toEqual({ state: 'saved', paymentMethodId: 'pm_9' }))
  expect(retrieveSetupIntent).toHaveBeenCalledWith('seti_1_secret_x')
})

test('setup return: without search, the address is read from window.location, after a hydrating render that matches the server’s', async () => {
  window.history.replaceState(null, '', '/item?setup_intent_client_secret=seti_1_secret_x')
  retrieveSetupIntent.mockResolvedValue({ setupIntent: { status: 'succeeded', payment_method: 'pm_9' } })
  const seen: string[] = []
  const { result } = renderHook(
    () => {
      const r = useStripeSetupReturn('pk_test_1')
      seen.push(r.state)
      return r
    },
    { hydrate: true },
  )
  expect(seen[0]).toBe('none')
  await finishScript()
  await waitFor(() => expect(result.current).toEqual({ state: 'saved', paymentMethodId: 'pm_9' }))
})

test('setup return: follows search as it changes, back to none once the app clears it', async () => {
  retrieveSetupIntent.mockResolvedValue({ setupIntent: { status: 'succeeded', payment_method: 'pm_9' } })
  const { result, rerender } = renderHook(({ search }) => useStripeSetupReturn('pk_test_1', search), { initialProps: { search: '?setup_intent_client_secret=seti_1_secret_x' } })
  await finishScript()
  await waitFor(() => expect(result.current.state).toBe('saved'))
  rerender({ search: '' })
  expect(result.current).toEqual({ state: 'none' })
})

test('setup return: not finished is failed, still confirming is processing; Stripe erring or not loading is unknown, not failed', async () => {
  const answerFor = async (answer: Awaited<ReturnType<typeof retrieveSetupIntent>> | 'no-script', secret: string) => {
    cleanup()
    forgetScripts()
    scripts.length = 0
    if (answer !== 'no-script') retrieveSetupIntent.mockResolvedValueOnce(answer)
    const { result } = renderHook(() => useStripeSetupReturn('pk_test_1', `?setup_intent_client_secret=${secret}`))
    await finishScript(answer === 'no-script' ? 'error' : 'load')
    await waitFor(() => expect(result.current.state).not.toBe('checking'))
    return result.current
  }
  expect(await answerFor({ setupIntent: { status: 'requires_payment_method', payment_method: null } }, 'a')).toEqual({ state: 'failed' })
  expect(await answerFor({ setupIntent: { status: 'processing', payment_method: 'pm_9' } }, 'b')).toEqual({ state: 'processing' })
  expect(await answerFor({ error: { message: 'No such setupintent' } }, 'c')).toEqual({ state: 'unknown' })
  expect(await answerFor('no-script', 'd')).toEqual({ state: 'unknown' })
})

test('the payer’s phone goes to Stripe as E.164 when it plainly is a number (US numbers as +1…), else as typed; blank is none', () => {
  expect(phoneForStripe('(413) 555-0123')).toBe('+14135550123')
  expect(phoneForStripe('1-413-555-0123')).toBe('+14135550123')
  expect(phoneForStripe(' +44 20 7946 0958 ')).toBe('+442079460958')
  expect(phoneForStripe('555-0123')).toBe('555-0123')
  expect(phoneForStripe('+1 23')).toBe('+1 23')
  expect(phoneForStripe('  ')).toBeUndefined()
  expect(phoneForStripe(undefined)).toBeUndefined()
})

test('on-page: the payer’s phone fills in Link’s mobile number; it isn’t added to the billing details sent at the confirm', async () => {
  const payer = { name: 'Ada Lovelace', email: 'ada@example.org', phone: '413.555.0123' }
  render(<StripeOnPagePayment publishableKey="pk_test_1" amountCents={2_500} payer={payer} start={() => Promise.resolve(stripeOnPage(1))} submitLabel="Give $25" navigate={vi.fn()} />)
  const button = await ready('Give $25')
  expect(made[0].element).toMatchObject({ defaultValues: { billingDetails: { name: 'Ada Lovelace', email: 'ada@example.org', phone: '+14135550123' } } })
  await press(button)
  expect(confirmPayment.mock.calls[0][0].confirmParams).toMatchObject({ payment_method_data: { billing_details: { name: 'Ada Lovelace', email: 'ada@example.org' } } })
  expect(confirmPayment.mock.calls[0][0].confirmParams).not.toHaveProperty('payment_method_data.billing_details.phone')
})

test('link false hides Link on each Stripe form (wallets.link never), with the same Elements options as the intents', async () => {
  const save = render(
    <StripeSaveMethod publishableKey="pk_test_1" link={false} createSetupIntent={() => Promise.resolve('seti_1_secret_x')} onSaved={() => Promise.resolve()} submitLabel="Place bid" />,
  )
  await ready('Place bid')
  expect(made[0].element).toEqual({ paymentMethodOrder: ['card', 'us_bank_account'], layout: { type: 'accordion', defaultCollapsed: false }, wallets: { link: 'never' } })
  expect(made[0].options).toEqual({ ...saveMethodElementsOptions([]), appearance: {} })
  save.unmount()
  const retry = render(<StripeRetryPayment publishableKey="pk_test_1" link={false} amountCents={1_000} createPayment={() => Promise.resolve('pi_1_secret_x')} onPaid={vi.fn()} submitLabel="Pay $10" />)
  await ready('Pay $10')
  expect(made[1].element).toEqual({ paymentMethodOrder: ['card', 'us_bank_account'], layout: { type: 'accordion', defaultCollapsed: false }, wallets: { link: 'never' } })
  retry.unmount()
  const payer = { name: 'Ada Lovelace', email: 'ada@example.org' }
  const props = { publishableKey: 'pk_test_1', amountCents: 2_500, methods: ['card'] as const, payer, start: () => Promise.resolve(stripeOnPage(1)), submitLabel: 'Give $25' }
  const { rerender } = render(<StripeOnPagePayment {...props} link={false} />)
  await ready('Give $25')
  expect(made[2].element).toMatchObject({ wallets: { link: 'never' }, fields: { billingDetails: { name: 'never', email: 'never' } } })
  expect(made[2].options).toEqual({ ...onPagePaymentElementsOptions(2_500, { methods: ['card'] }), appearance: {} })
  rerender(<StripeOnPagePayment {...props} />)
  await waitFor(() => expect(made).toHaveLength(4))
  expect(made[3].element).not.toHaveProperty('wallets')
})
