// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { OnPagePayment as OnPage, StartedOnPage } from '../client/index.js'
import { DEFAULT_FEE_RATES, feeRates, type QuoteInputs } from '../core/fees.js'
import { forgetScripts, paypalSdkUrl, STRIPE_JS } from './embedded.js'
import { NO_CARD_HERE, OnPagePayment, type OnPagePaymentTab, type OnPageStartArgs, type RetryStarted } from './onPagePayment.js'
import type { CompleteReturnRef, QuoteInputsRef } from './types.js'
import { PAYPAL_DECLINED_NOTE } from './paypalButtons.js'
import { WRONG_PROCESSOR } from './stripe.js'
import { PAYPAL_CARD_PAY_NAMESPACE, paypalCardPaySdkUrl } from './vault.js'

const capture = vi.fn<(a: unknown) => Promise<{ status: string; declined?: true; reordered?: true } | null>>()
const served: { inputs: QuoteInputs | undefined } = { inputs: undefined }
vi.mock('convex/react', () => ({ useAction: () => capture, useQuery: () => served.inputs }))

type StripeError = { message: string; type?: string; payment_intent?: { id: string; status: string } }
type Made = { options: Record<string, unknown>; element: Record<string, unknown> | null; updates: unknown[]; handlers: Record<string, (e: unknown) => void>; destroyed: boolean }
type ButtonOptions = {
  fundingSource?: string
  createOrder: () => Promise<string>
  onApprove: (d: { orderID: string }, actions: { restart?: () => Promise<void> }) => Promise<void>
  onCancel: () => void
  onError: (err: unknown) => void
}
type CardOptions = { createOrder: () => Promise<string>; onApprove: (d: { orderID: string }) => Promise<void> }

let scripts: HTMLScriptElement[]
let made: Made[]
let buttons: ButtonOptions[]
let cardFields: CardOptions[]
let calls: string[]
const confirmPayment = vi.fn<(o: { clientSecret: string }) => Promise<{ error?: StripeError; paymentIntent?: { id?: string; status: string; next_action?: { type?: string } } }>>()
const completeReturn = 'completeReturn' as unknown as CompleteReturnRef
const quoteInputs = 'quoteInputs' as unknown as QuoteInputsRef
const win = () => window as unknown as Record<string, unknown>

beforeEach(() => {
  forgetScripts()
  scripts = []
  made = []
  buttons = []
  cardFields = []
  calls = []
  capture.mockReset()
  served.inputs = { fees: feeRates(FEES), cardProcessors: ['stripe', 'paypal'] }
  vi.spyOn(document.head, 'appendChild').mockImplementation(<T extends Node>(node: T): T => {
    if (node instanceof HTMLScriptElement) scripts.push(node)
    return node
  })
  confirmPayment.mockReset().mockImplementation(async (o) => {
    calls.push(`confirmPayment ${o.clientSecret}`)
    return { paymentIntent: { id: 'pi_1', status: 'succeeded' } }
  })
  win().Stripe = () => ({
    elements: (options: Record<string, unknown>) => {
      const m: Made = { options, element: null, updates: [], handlers: {}, destroyed: false }
      made.push(m)
      return {
        create: (_type: string, o: Record<string, unknown>) => ({
          ...((m.element = o), {}),
          on: (event: string, handler: (e: unknown) => void) => {
            m.handlers[event] = handler
          },
          mount: () => setTimeout(() => act(() => m.handlers.ready?.({}))),
          destroy: () => {
            m.destroyed = true
          },
        }),
        submit: async () => {
          calls.push('submit')
          return {}
        },
        update: (o: unknown) => void m.updates.push(o),
      }
    },
    confirmPayment,
  })
  win().paypal = {
    FUNDING: { PAYPAL: 'paypal' },
    Buttons: (o: ButtonOptions) => {
      buttons.push(o)
      return { render: () => Promise.resolve(), close: () => Promise.resolve() }
    },
  }
  const field = () => ({ render: () => Promise.resolve(), close: () => Promise.resolve() })
  win()[PAYPAL_CARD_PAY_NAMESPACE] = {
    CardFields: (o: CardOptions) => {
      cardFields.push(o)
      return { isEligible: () => true, NameField: field, NumberField: field, ExpiryField: field, CVVField: field, submit: async () => await o.onApprove({ orderID: await o.createOrder() }) }
    },
  }
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete win().Stripe
  delete win().paypal
  delete win()[PAYPAL_CARD_PAY_NAMESPACE]
})

async function finish(src: string, outcome: 'load' | 'error' = 'load') {
  const el = await waitFor(() => {
    const found = scripts.find((s) => s.src === src)
    if (!found) throw new Error(`no script ${src}`)
    return found
  })
  act(() => void el.dispatchEvent(new Event(outcome)))
}

async function enabled(name: string) {
  const button = await screen.findByRole('button', { name })
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false))
  return button
}

const press = (button: HTMLElement) =>
  act(async () => {
    fireEvent.click(button)
  })

const TABS: OnPagePaymentTab[] = [
  { method: 'card', label: 'Card', submitLabel: 'Give $25' },
  { method: 'ach', label: 'Bank', submitLabel: 'Give $25 by bank', hint: 'Save $0.53 with bank' },
  { method: 'paypal', label: 'PayPal', submitLabel: 'Give $25 with PayPal' },
]
/** The server's rates (publicApi().quoteInputs): PayPal's card rate cheaper than Stripe's above about $21 (1.99% + 49¢ against 2.9% + 30¢). */
const FEES = { paypal: { card: { basisPoints: 199, fixedCents: 49, capCents: null } } }
const stripeStarted = (n: number): StartedOnPage => ({
  checkoutId: `co_${n}`,
  reused: false,
  onPage: { processor: 'stripe', clientSecret: `pi_${n}_secret_x`, returnUrl: 'https://app.example.org/thanks' },
})
const paypalOnPage = (orderId: string): OnPage => ({ processor: 'paypal', orderId, clientId: 'client-1', returnUrl: `https://app.example.org/thanks?token=${orderId}` })
const paypalStarted = (n: number): StartedOnPage => ({ checkoutId: `co_${n}`, reused: false, onPage: paypalOnPage(`ORDER${n}`) })

const props = (start: (a: OnPageStartArgs) => Promise<StartedOnPage>) => ({
  stripePublishableKey: 'pk_test_1',
  paypalClientId: 'client-1',
  completeReturn,
  quoteInputs,
  start,
})

test('picker: only the tabs the app allows show, in its words, and only for processors it has keys for', () => {
  const start = vi.fn<(a: OnPageStartArgs) => Promise<StartedOnPage>>()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { rerender } = render(<OnPagePayment {...props(start)} amountCents={2_500} tabs={[TABS[0], TABS[2]]} />)
  expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Card', 'PayPal'])
  rerender(<OnPagePayment {...props(start)} paypalClientId={undefined} amountCents={2_500} tabs={TABS} />)
  expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Card', 'BankSave $0.53 with bank'])
  expect(screen.getByRole('tab', { name: /Card/ }).getAttribute('aria-selected')).toBe('true')
})

test('picker: a card the server gives a processor the page has no key for says so, not fields the server would refuse', async () => {
  const start = vi.fn<(a: OnPageStartArgs) => Promise<StartedOnPage>>()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  render(<OnPagePayment {...props(start)} paypalClientId={undefined} amountCents={5_000} tabs={TABS} />)
  expect((await screen.findByRole('alert')).textContent).toBe(NO_CARD_HERE)
  await act(async () => {})
  expect(scripts.some((s) => s.src === STRIPE_JS)).toBe(false)
  fireEvent.click(screen.getByRole('tab', { name: /Bank/ }))
  await finish(STRIPE_JS)
  await enabled('Give $25 by bank')
  expect(start).not.toHaveBeenCalled()
})

test('picker: the card fields are the quoted processor’s, swapped at the price line, which clears a half-typed card', async () => {
  const start = vi.fn<(a: OnPageStartArgs) => Promise<StartedOnPage>>()
  const { rerender } = render(<OnPagePayment {...props(start)} amountCents={1_000} tabs={TABS} />)
  await finish(STRIPE_JS)
  await enabled('Give $25')
  expect(made).toHaveLength(1)
  expect(made[0].options).toMatchObject({ amount: 1_000, allowedPaymentMethodTypes: ['card'] })
  rerender(<OnPagePayment {...props(start)} amountCents={5_000} tabs={TABS} />)
  await finish(paypalCardPaySdkUrl('client-1'))
  await waitFor(() => expect(cardFields).toHaveLength(1))
  expect(made[0].destroyed).toBe(true)
  rerender(<OnPagePayment {...props(start)} amountCents={1_200} tabs={TABS} />)
  await waitFor(() => expect(made).toHaveLength(2))
  expect(made[1].options).toMatchObject({ amount: 1_200 })
  rerender(<OnPagePayment {...props(start)} amountCents={1_200} coverFee tabs={TABS} />)
  expect(made[1].updates).toContainEqual({ amount: 1_267 })
  expect(start).not.toHaveBeenCalled()
})

test('picker: an amount being retyped (none for a moment) keeps the card fields shown, so a half-typed card stays', async () => {
  const start = vi.fn<(a: OnPageStartArgs) => Promise<StartedOnPage>>()
  const { rerender } = render(<OnPagePayment {...props(start)} amountCents={5_000} tabs={TABS} />)
  await finish(paypalCardPaySdkUrl('client-1'))
  await waitFor(() => expect(cardFields).toHaveLength(1))
  rerender(<OnPagePayment {...props(start)} amountCents={0} tabs={TABS} />)
  rerender(<OnPagePayment {...props(start)} amountCents={5_500} tabs={TABS} />)
  await act(async () => {})
  expect(cardFields).toHaveLength(1)
  expect(scripts.some((s) => s.src === STRIPE_JS)).toBe(false)
})

test('picker: the bank tab keeps Stripe’s form, changed in place to a bank account at the bank’s total', async () => {
  const start = vi.fn<(a: OnPageStartArgs) => Promise<StartedOnPage>>()
  render(<OnPagePayment {...props(start)} amountCents={1_000} coverFee tabs={TABS} />)
  await finish(STRIPE_JS)
  await enabled('Give $25')
  fireEvent.click(screen.getByRole('tab', { name: /Bank/ }))
  await enabled('Give $25 by bank')
  expect(made).toHaveLength(1)
  expect(made[0].updates).toContainEqual(expect.objectContaining({ allowedPaymentMethodTypes: ['us_bank_account'] }))
  expect(made[0].updates).toContainEqual({ amount: 1_009 })
})

test('picker: nothing is started before a press, the PayPal button included; its press starts the PayPal payment', async () => {
  const start = vi.fn((a: OnPageStartArgs) => {
    calls.push(`start ${a.method} ${a.processor} ${a.replaces ?? '-'}`)
    return Promise.resolve(paypalStarted(1))
  })
  const onMethodChange = vi.fn()
  render(<OnPagePayment {...props(start)} amountCents={2_500} tabs={TABS} saveForLater onMethodChange={onMethodChange} />)
  fireEvent.click(screen.getByRole('tab', { name: 'PayPal' }))
  expect(onMethodChange).toHaveBeenCalledWith('paypal')
  await finish(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  expect(buttons[0].fundingSource).toBe('paypal')
  expect(start).not.toHaveBeenCalled()
  await act(async () => expect(await buttons[0].createOrder()).toBe('ORDER1'))
  expect(calls).toEqual(['start paypal paypal -'])
})

test('picker: a decline is said, and the next press passes the checkout the last one started as replaces', async () => {
  let n = 0
  const start = vi.fn((a: OnPageStartArgs) => {
    calls.push(`start ${a.method} ${a.processor} ${a.replaces ?? '-'}`)
    return Promise.resolve(stripeStarted(++n))
  })
  confirmPayment.mockImplementationOnce(async (o) => {
    calls.push(`confirmPayment ${o.clientSecret}`)
    return { error: { type: 'card_error', message: 'Your card was declined.' } }
  })
  const navigate = vi.fn()
  render(<OnPagePayment {...props(start)} amountCents={1_000} tabs={TABS} navigate={navigate} />)
  await finish(STRIPE_JS)
  const button = await enabled('Give $25')
  await press(button)
  expect(screen.getByRole('alert').textContent).toBe('Your card was declined.')
  await press(button)
  expect(calls).toEqual(['submit', 'start card stripe -', 'confirmPayment pi_1_secret_x', 'submit', 'start card stripe co_1', 'confirmPayment pi_2_secret_x'])
  expect(navigate).toHaveBeenCalledWith('https://app.example.org/thanks?payment_intent=pi_1')
})

test('picker: a bank account typed in, waiting on micro-deposits (requires_action), goes to the return page rather than reading as a decline', async () => {
  const start = vi.fn(() => Promise.resolve(stripeStarted(1)))
  confirmPayment.mockImplementationOnce(async () => ({ paymentIntent: { id: 'pi_1', status: 'requires_action', next_action: { type: 'verify_with_microdeposits' } } }))
  const navigate = vi.fn()
  render(<OnPagePayment {...props(start)} amountCents={1_000} tabs={TABS} navigate={navigate} />)
  await finish(STRIPE_JS)
  await press(await enabled('Give $25'))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(navigate).toHaveBeenCalledWith('https://app.example.org/thanks?payment_intent=pi_1')
})

test('picker: a PayPal decline (declined and reordered) is said; the next press starts again with replaces', async () => {
  let n = 0
  const start = vi.fn((a: OnPageStartArgs) => {
    calls.push(`start ${a.method} ${a.processor} ${a.replaces ?? '-'}`)
    return Promise.resolve(paypalStarted(++n))
  })
  capture.mockResolvedValueOnce({ status: 'pending', declined: true, reordered: true }).mockResolvedValueOnce({ status: 'paid' })
  const navigate = vi.fn()
  render(<OnPagePayment {...props(start)} amountCents={2_500} tabs={TABS} method="paypal" navigate={navigate} />)
  await finish(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(async () => buttons[0].onApprove({ orderID: await buttons[0].createOrder() }, {}))
  expect(screen.getByRole('alert').textContent).toBe('PayPal couldn’t take that payment. Try again, or choose another way to pay.')
  expect(navigate).not.toHaveBeenCalled()
  await act(async () => buttons[0].onApprove({ orderID: await buttons[0].createOrder() }, {}))
  expect(calls).toEqual(['start paypal paypal -', 'start paypal paypal co_1'])
  expect(capture).toHaveBeenLastCalledWith({ processor: 'paypal', token: 'ORDER2' })
  expect(navigate).toHaveBeenCalledWith('https://app.example.org/thanks?token=ORDER2')
  expect(screen.queryByRole('alert')).toBeNull()
})

test('picker: the app refusing to start the PayPal payment is said in its words', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const start = vi.fn(() => Promise.reject(new ConvexError('Too many tries. Wait a minute.')))
  render(<OnPagePayment {...props(start)} amountCents={2_500} tabs={TABS} method="paypal" />)
  await finish(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(async () => {
    await buttons[0].createOrder().catch((err: unknown) => buttons[0].onError(err))
  })
  expect(screen.getByRole('alert').textContent).toBe('Too many tries. Wait a minute.')
})

test('picker: a press on PayPal’s button while its capture is under way starts nothing, says “Paying…”, and holds the tabs', async () => {
  const start = vi.fn((a: OnPageStartArgs) => {
    calls.push(`start ${a.method} ${a.processor} ${a.replaces ?? '-'}`)
    return Promise.resolve(paypalStarted(calls.length))
  })
  let answer: (r: { status: string; declined?: true }) => void = () => {}
  capture.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
  render(<OnPagePayment {...props(start)} amountCents={2_500} tabs={TABS} method="paypal" navigate={vi.fn()} />)
  await finish(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  const orderId = await act(async () => await buttons[0].createOrder())
  let approving: Promise<void> = Promise.resolve()
  act(() => void (approving = buttons[0].onApprove({ orderID: orderId }, {})))
  expect(await screen.findByText('Paying…')).toBeTruthy()
  expect(screen.getAllByRole('tab').every((t) => t.hasAttribute('disabled'))).toBe(true)
  await act(async () => {
    await expect(buttons[0].createOrder()).rejects.toThrow('This payment can’t be started now.')
  })
  await act(async () => {
    answer({ status: 'pending', declined: true })
    await approving
  })
  expect(screen.getByRole('alert').textContent).toBe(PAYPAL_DECLINED_NOTE)
  expect(screen.queryByText('Paying…')).toBeNull()
  expect(screen.getAllByRole('tab').some((t) => t.hasAttribute('disabled'))).toBe(false)
  await act(async () => void (await buttons[0].createOrder()))
  expect(calls).toEqual(['start paypal paypal -', 'start paypal paypal co_1'])
})

test('picker: a capture on PayPal’s button that answers failed is said like a decline, and the next press starts again', async () => {
  const start = vi.fn((a: OnPageStartArgs) => {
    calls.push(`start ${a.method} ${a.processor} ${a.replaces ?? '-'}`)
    return Promise.resolve(paypalStarted(calls.length))
  })
  capture.mockResolvedValueOnce({ status: 'failed' })
  const navigate = vi.fn()
  render(<OnPagePayment {...props(start)} amountCents={2_500} tabs={TABS} method="paypal" navigate={navigate} />)
  await finish(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(async () => buttons[0].onApprove({ orderID: await buttons[0].createOrder() }, {}))
  expect(screen.getByRole('alert').textContent).toBe(PAYPAL_DECLINED_NOTE)
  expect(navigate).not.toHaveBeenCalled()
  await act(async () => void (await buttons[0].createOrder()))
  expect(calls).toEqual(['start paypal paypal -', 'start paypal paypal co_1'])
})

test('picker: a PayPal press the app started for another processor (or PayPal app) is refused before PayPal sees it', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const start = vi.fn(() => Promise.resolve(stripeStarted(1)))
  render(<OnPagePayment {...props(start)} amountCents={2_500} tabs={TABS} method="paypal" />)
  await finish(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(async () => {
    await buttons[0].createOrder().catch((err: unknown) => buttons[0].onError(err))
  })
  expect(screen.getByRole('alert').textContent).toBe(WRONG_PROCESSOR)
  expect(capture).not.toHaveBeenCalled()
})

test('picker: while a Stripe press is under way the tabs are held, so the press stays the tab pressed', async () => {
  let answer: (s: StartedOnPage) => void = () => {}
  const start = vi.fn(() => new Promise<StartedOnPage>((resolve) => (answer = resolve)))
  confirmPayment.mockImplementation(async () => ({ error: { type: 'card_error', message: 'Your card was declined.' } }))
  render(<OnPagePayment {...props(start)} amountCents={1_000} tabs={TABS} />)
  await finish(STRIPE_JS)
  await press(await enabled('Give $25'))
  expect(screen.getAllByRole('tab').every((t) => t.hasAttribute('disabled'))).toBe(true)
  await act(async () => answer(stripeStarted(1)))
  await screen.findByText('Your card was declined.')
  expect(screen.getAllByRole('tab').some((t) => t.hasAttribute('disabled'))).toBe(false)
})

test('picker: what one form reported (failed to load) isn’t read for another that reports nothing, so no fallback is offered for it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const start = vi.fn<(a: OnPageStartArgs) => Promise<StartedOnPage>>()
  const startRedirect = vi.fn<(a: OnPageStartArgs) => Promise<{ checkoutId: string; redirectUrl: string }>>()
  const p = { ...props(start), paypalClientId: undefined, amountCents: 5_000, tabs: TABS, startRedirect }
  const { rerender } = render(<OnPagePayment {...p} method="ach" />)
  await finish(STRIPE_JS, 'error')
  expect(await screen.findByRole('button', { name: 'Pay on Stripe’s site instead' })).toBeTruthy()
  rerender(<OnPagePayment {...p} method="card" />)
  expect((await screen.findByRole('alert')).textContent).toBe(NO_CARD_HERE)
  expect(screen.queryByRole('button', { name: /instead/ })).toBeNull()
})

test('picker: a tab’s button and hint may be words from its quote, the same total the press sends as shown', async () => {
  const args: OnPageStartArgs[] = []
  const start = vi.fn((a: OnPageStartArgs) => {
    args.push(a)
    return Promise.resolve(stripeStarted(1))
  })
  const cents = (n: number) => `$${(n / 100).toFixed(2)}`
  const tabs: OnPagePaymentTab[] = [
    { method: 'card', label: 'Card', submitLabel: (q) => `Give ${cents(q.totalCents)} (${q.processor}, fee ${cents(q.feeCents)})` },
    { method: 'ach', label: 'Bank', submitLabel: 'Give by bank', hint: (q) => `Total ${cents(q.totalCents)}` },
  ]
  render(<OnPagePayment {...props(start)} amountCents={1_000} coverFee tabs={tabs} />)
  expect(screen.getByRole('tab', { name: /Bank/ }).textContent).toBe('BankTotal $10.09')
  await finish(STRIPE_JS)
  await press(await enabled('Give $10.61 (stripe, fee $0.61)'))
  expect(args[0]).toMatchObject({ method: 'card', processor: 'stripe', totalCents: 1_061 })
})

test('picker: a script that won’t load offers the processor’s page; its press starts a redirect and goes there', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const start = vi.fn<(a: OnPageStartArgs) => Promise<StartedOnPage>>()
  const startRedirect = vi.fn((a: OnPageStartArgs) => {
    calls.push(`redirect ${a.method} ${a.processor} ${a.replaces ?? '-'}`)
    return Promise.resolve({ checkoutId: 'co_9', redirectUrl: 'https://checkout.stripe.com/c/pay/cs_1' })
  })
  const leave = vi.fn()
  render(<OnPagePayment {...props(start)} amountCents={1_000} tabs={TABS} startRedirect={startRedirect} leave={leave} />)
  await finish(STRIPE_JS, 'error')
  const fallback = await screen.findByRole('button', { name: 'Pay on Stripe’s site instead' })
  expect(startRedirect).not.toHaveBeenCalled()
  await press(fallback)
  expect(calls).toEqual(['redirect card stripe -'])
  expect(leave).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_1')
  expect(start).not.toHaveBeenCalled()
})

test('picker: retry mode pays the checkout’s amount with Stripe’s form or PayPal’s button, each started at its press', async () => {
  const retryStart = vi.fn(async (a: { method: string }): Promise<RetryStarted> => {
    calls.push(`retry ${a.method}`)
    return a.method === 'paypal'
      ? { checkoutId: 'co_3', embedded: { processor: 'paypal', orderId: 'ORDER3', clientId: 'client-1', returnUrl: 'https://app.example.org/thanks?token=ORDER3' } }
      : { checkoutId: 'co_2', clientSecret: 'pi_2_secret_x' }
  })
  const onPaid = vi.fn()
  const navigate = vi.fn()
  capture.mockResolvedValue({ status: 'paid' })
  render(
    <OnPagePayment
      stripePublishableKey="pk_test_1"
      paypalClientId="client-1"
      completeReturn={completeReturn}
      navigate={navigate}
      tabs={[
        { method: 'card', label: 'Card or bank', submitLabel: 'Pay $120' },
        { method: 'ach', label: 'Bank', submitLabel: 'Pay $120 by bank' },
        { method: 'paypal', label: 'PayPal', submitLabel: 'Pay $120' },
      ]}
      retry={{ amountCents: 12_000, start: retryStart, onPaid }}
    />,
  )
  expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Card or bank', 'PayPal'])
  await finish(STRIPE_JS)
  const button = await enabled('Pay $120')
  expect(made[0].options).toMatchObject({ amount: 12_000, allowedPaymentMethodTypes: ['card', 'us_bank_account'] })
  expect(retryStart).not.toHaveBeenCalled()
  await press(button)
  expect(onPaid).toHaveBeenCalledWith('succeeded')
  cleanup()
  onPaid.mockReset()
  render(
    <OnPagePayment
      paypalClientId="client-1"
      completeReturn={completeReturn}
      navigate={navigate}
      method="paypal"
      tabs={[{ method: 'paypal', label: 'PayPal', submitLabel: 'Pay $120' }]}
      retry={{ amountCents: 12_000, start: retryStart, onPaid }}
    />,
  )
  await finish(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(async () => buttons[0].onApprove({ orderID: await buttons[0].createOrder() }, {}))
  expect(calls).toEqual(['submit', 'retry card', 'confirmPayment pi_2_secret_x', 'retry paypal'])
  expect(navigate).toHaveBeenCalledWith('https://app.example.org/thanks?token=ORDER3')
})

test('picker: a PayPal capture that throws goes to the return page, which asks how it stands, and no later press starts another payment', async () => {
  const start = vi.fn((a: OnPageStartArgs) => {
    calls.push(`start ${a.method} ${a.processor} ${a.replaces ?? '-'}`)
    return Promise.resolve(paypalStarted(1))
  })
  capture.mockRejectedValueOnce(new Error('[CONVEX A(payments:completeReturn)] Connection lost while action was in flight'))
  const navigate = vi.fn()
  render(<OnPagePayment {...props(start)} amountCents={2_500} tabs={TABS} method="paypal" navigate={navigate} />)
  await finish(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(async () => buttons[0].onApprove({ orderID: await buttons[0].createOrder() }, {}))
  expect(navigate).toHaveBeenCalledWith('https://app.example.org/thanks?token=ORDER1')
  expect(screen.queryByRole('alert')).toBeNull()
  await act(async () => {
    await expect(buttons[0].createOrder()).rejects.toThrow('This payment can’t be started now.')
  })
  expect(calls).toEqual(['start paypal paypal -'])
})

test('picker: once paid, a press on PayPal’s button or Stripe’s starts nothing more', async () => {
  const paypalStart = vi.fn((a: OnPageStartArgs) => {
    calls.push(`start ${a.method} ${a.processor} ${a.replaces ?? '-'}`)
    return Promise.resolve(paypalStarted(1))
  })
  capture.mockResolvedValueOnce({ status: 'paid' })
  const navigate = vi.fn()
  render(<OnPagePayment {...props(paypalStart)} amountCents={2_500} tabs={TABS} method="paypal" navigate={navigate} />)
  await finish(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(async () => buttons[0].onApprove({ orderID: await buttons[0].createOrder() }, {}))
  expect(navigate).toHaveBeenCalledTimes(1)
  await act(async () => {
    await expect(buttons[0].createOrder()).rejects.toThrow('This payment can’t be started now.')
  })
  expect(paypalStart).toHaveBeenCalledTimes(1)
  cleanup()

  const stripeStart = vi.fn((a: OnPageStartArgs) => {
    calls.push(`start ${a.method} ${a.processor} ${a.replaces ?? '-'}`)
    return Promise.resolve(stripeStarted(2))
  })
  render(<OnPagePayment {...props(stripeStart)} amountCents={1_000} tabs={TABS} navigate={navigate} />)
  await finish(STRIPE_JS)
  const button = await enabled('Give $25')
  await press(button)
  expect(navigate).toHaveBeenLastCalledWith('https://app.example.org/thanks?payment_intent=pi_1')
  expect(button.hasAttribute('disabled')).toBe(true)
  await press(button)
  expect(stripeStart).toHaveBeenCalledTimes(1)
  expect(calls).toEqual(['start paypal paypal -', 'submit', 'start card stripe -', 'confirmPayment pi_2_secret_x'])
})

test('picker: while the app says disabled, the tabs, Stripe’s button and PayPal’s button start nothing', async () => {
  const start = vi.fn((a: OnPageStartArgs) => {
    calls.push(`start ${a.method} ${a.processor} ${a.replaces ?? '-'}`)
    return Promise.resolve(a.method === 'paypal' ? paypalStarted(1) : stripeStarted(1))
  })
  const { rerender } = render(<OnPagePayment {...props(start)} amountCents={1_000} tabs={TABS} disabled />)
  await finish(STRIPE_JS)
  await waitFor(() => expect(made).toHaveLength(1))
  await act(async () => {})
  expect(screen.getAllByRole('tab').every((t) => t.hasAttribute('disabled'))).toBe(true)
  const button = screen.getByRole('button', { name: 'Give $25' })
  expect(button.hasAttribute('disabled')).toBe(true)
  await press(button)
  rerender(<OnPagePayment {...props(start)} amountCents={1_000} tabs={TABS} method="paypal" disabled />)
  await finish(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(async () => {
    await expect(buttons[0].createOrder()).rejects.toThrow('This payment can’t be started now.')
  })
  expect(start).not.toHaveBeenCalled()
  rerender(<OnPagePayment {...props(start)} amountCents={1_000} tabs={TABS} method="paypal" />)
  await act(async () => expect(await buttons[0].createOrder()).toBe('ORDER1'))
  expect(calls).toEqual(['start paypal paypal -'])
})

test('picker: a press on another tab after a decline passes the checkout the last press started as replaces', async () => {
  let n = 0
  const start = vi.fn((a: OnPageStartArgs) => {
    calls.push(`start ${a.method} ${a.processor} ${a.replaces ?? '-'}`)
    n++
    return Promise.resolve(a.method === 'paypal' ? paypalStarted(n) : stripeStarted(n))
  })
  confirmPayment.mockImplementation(async (o) => {
    calls.push(`confirmPayment ${o.clientSecret}`)
    return { error: { type: 'card_error', message: 'Your card was declined.' } }
  })
  render(<OnPagePayment {...props(start)} amountCents={1_000} tabs={TABS} />)
  await finish(STRIPE_JS)
  await press(await enabled('Give $25'))
  fireEvent.click(screen.getByRole('tab', { name: /Bank/ }))
  await press(await enabled('Give $25 by bank'))
  fireEvent.click(screen.getByRole('tab', { name: 'PayPal' }))
  await finish(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(async () => expect(await buttons[0].createOrder()).toBe('ORDER3'))
  expect(calls.filter((c) => c.startsWith('start'))).toEqual(['start card stripe -', 'start ach stripe co_1', 'start paypal paypal co_2'])
})

test('picker: the page quotes with the server’s rates (quoteInputs): no fields before they come, and new rates move the card fields', async () => {
  const start = vi.fn<(a: OnPageStartArgs) => Promise<StartedOnPage>>()
  served.inputs = undefined
  const { rerender } = render(<OnPagePayment {...props(start)} amountCents={5_000} tabs={TABS} />)
  await act(async () => {})
  expect(screen.getByText('Loading…')).toBeTruthy()
  expect(scripts).toHaveLength(0)
  served.inputs = { fees: feeRates(FEES), cardProcessors: ['stripe', 'paypal'] }
  rerender(<OnPagePayment {...props(start)} amountCents={5_000} tabs={TABS} />)
  await finish(paypalCardPaySdkUrl('client-1'))
  await waitFor(() => expect(cardFields).toHaveLength(1))
  served.inputs = { fees: DEFAULT_FEE_RATES, cardProcessors: ['stripe', 'paypal'] }
  rerender(<OnPagePayment {...props(start)} amountCents={5_000} tabs={TABS} />)
  await finish(STRIPE_JS)
  await waitFor(() => expect(made).toHaveLength(1))
  expect(made[0].options).toMatchObject({ amount: 5_000 })
  served.inputs = { fees: feeRates(FEES), cardProcessors: ['stripe'] }
  rerender(<OnPagePayment {...props(start)} amountCents={5_000} tabs={TABS} />)
  await act(async () => {})
  expect(made).toHaveLength(1)
  expect(cardFields).toHaveLength(1)
})

test('picker: each press tells the app’s start the total the page showed and whose fields, for the server to check; the fallback’s too', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const args: OnPageStartArgs[] = []
  const start = vi.fn((a: OnPageStartArgs) => {
    args.push(a)
    return Promise.resolve(a.method === 'paypal' ? paypalStarted(args.length) : stripeStarted(args.length))
  })
  const startRedirect = vi.fn((a: OnPageStartArgs) => {
    args.push(a)
    return Promise.resolve({ checkoutId: 'co_9', redirectUrl: 'https://www.paypal.com/checkoutnow?token=ORDER9' })
  })
  confirmPayment.mockImplementation(async () => ({ error: { type: 'card_error', message: 'Your card was declined.' } }))
  render(<OnPagePayment {...props(start)} amountCents={1_000} coverFee tabs={TABS} startRedirect={startRedirect} leave={vi.fn()} />)
  await finish(STRIPE_JS)
  await press(await enabled('Give $25'))
  fireEvent.click(screen.getByRole('tab', { name: /Bank/ }))
  await press(await enabled('Give $25 by bank'))
  fireEvent.click(screen.getByRole('tab', { name: 'PayPal' }))
  await finish(paypalSdkUrl('client-1'), 'error')
  await press(await screen.findByRole('button', { name: 'Pay on PayPal’s site instead' }))
  expect(args).toEqual([
    { method: 'card', processor: 'stripe', totalCents: 1_061, replaces: undefined },
    { method: 'ach', processor: 'stripe', totalCents: 1_009, replaces: 'co_1' },
    { method: 'paypal', processor: 'paypal', totalCents: 1_061, replaces: 'co_2' },
  ])
})

test('picker: onBusy is true from a Stripe press through the app’s start and Stripe’s confirm, and false once a decline settles it', async () => {
  let started: (s: StartedOnPage) => void = () => {}
  let confirmed: (r: { error?: StripeError }) => void = () => {}
  const start = vi.fn(() => new Promise<StartedOnPage>((resolve) => (started = resolve)))
  confirmPayment.mockImplementation(() => new Promise((resolve) => (confirmed = resolve)))
  const busy: boolean[] = []
  render(<OnPagePayment {...props(start)} amountCents={1_000} tabs={TABS} onBusy={(b) => busy.push(b)} />)
  await finish(STRIPE_JS)
  await press(await enabled('Give $25'))
  expect(busy.at(-1)).toBe(true)
  await act(async () => started(stripeStarted(1)))
  await waitFor(() => expect(confirmPayment).toHaveBeenCalled())
  expect(busy.at(-1)).toBe(true)
  await act(async () => confirmed({ error: { type: 'card_error', message: 'Your card was declined.' } }))
  await screen.findByText('Your card was declined.')
  expect(busy.at(-1)).toBe(false)
  expect(busy.filter((b, i) => b !== busy[i - 1])).toEqual([false, true, false])
})

test('picker: onBusy is true from a PayPal press (the order made, PayPal’s window, the capture) until PayPal’s window closes or the capture settles', async () => {
  const start = vi.fn(() => Promise.resolve(paypalStarted(1)))
  let answer: (r: { status: string; declined?: true }) => void = () => {}
  capture.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
  const busy: boolean[] = []
  render(<OnPagePayment {...props(start)} amountCents={2_500} tabs={TABS} method="paypal" navigate={vi.fn()} onBusy={(b) => busy.push(b)} />)
  await finish(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(async () => void (await buttons[0].createOrder()))
  expect(busy.at(-1)).toBe(true)
  expect(screen.getAllByRole('tab').every((t) => t.hasAttribute('disabled'))).toBe(true)
  act(() => buttons[0].onCancel())
  expect(busy.at(-1)).toBe(false)
  const orderId = await act(async () => await buttons[0].createOrder())
  let approving: Promise<void> = Promise.resolve()
  act(() => void (approving = buttons[0].onApprove({ orderID: orderId }, {})))
  expect(busy.at(-1)).toBe(true)
  await act(async () => {
    answer({ status: 'pending', declined: true })
    await approving
  })
  expect(busy.at(-1)).toBe(false)
  expect(busy.filter((b, i) => b !== busy[i - 1])).toEqual([false, true, false, true, false])
})

test('picker: a start the app refuses ends the PayPal press, so onBusy goes back to false', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  let refuse: (err: unknown) => void = () => {}
  const start = vi.fn(() => new Promise<StartedOnPage>((_resolve, reject) => (refuse = reject)))
  const busy: boolean[] = []
  render(<OnPagePayment {...props(start)} amountCents={2_500} tabs={TABS} method="paypal" onBusy={(b) => busy.push(b)} />)
  await finish(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  let pressed: Promise<unknown> = Promise.resolve()
  act(() => void (pressed = buttons[0].createOrder().catch((err: unknown) => buttons[0].onError(err))))
  await waitFor(() => expect(busy.at(-1)).toBe(true))
  await act(async () => {
    refuse(new ConvexError('That gift is closed.'))
    await pressed
  })
  expect(screen.getByRole('alert').textContent).toBe('That gift is closed.')
  expect(busy.filter((b, i) => b !== busy[i - 1])).toEqual([false, true, false])
  expect(screen.getAllByRole('tab').some((t) => t.hasAttribute('disabled'))).toBe(false)
})

test('picker: link false hides Link on Stripe’s form, and the payer’s phone fills in Link’s mobile number, the intents’ options unchanged', async () => {
  const start = vi.fn(() => Promise.resolve(stripeStarted(1)))
  const payer = { name: 'Ada Lovelace', email: 'ada@example.org', phone: '(413) 555-0123' }
  const { rerender } = render(<OnPagePayment {...props(start)} amountCents={1_000} tabs={TABS} payer={payer} />)
  await finish(STRIPE_JS)
  await enabled('Give $25')
  expect(made[0].element).toMatchObject({ defaultValues: { billingDetails: { name: 'Ada Lovelace', email: 'ada@example.org', phone: '+14135550123' } } })
  expect(made[0].element).not.toHaveProperty('wallets')
  rerender(<OnPagePayment {...props(start)} amountCents={1_000} tabs={TABS} payer={payer} link={false} />)
  await waitFor(() => expect(made).toHaveLength(2))
  expect(made[1].element).toMatchObject({ wallets: { link: 'never' }, fields: { billingDetails: { name: 'never', email: 'never' } } })
  expect(made[1].options).toEqual(made[0].options)
})

test('picker: a retry whose PayPal card was declined (reordered) asks the app again at the next press, and pays the new order', async () => {
  let n = 0
  const retryStart = vi.fn(async (): Promise<RetryStarted> => {
    const orderId = `ORDER${++n}`
    return { checkoutId: 'co_3', embedded: { processor: 'paypal', orderId, clientId: 'client-1', returnUrl: `https://app.example.org/thanks?token=${orderId}` } }
  })
  capture.mockResolvedValueOnce({ status: 'pending', declined: true, reordered: true }).mockResolvedValueOnce({ status: 'paid' })
  const navigate = vi.fn()
  const restart = vi.fn(() => Promise.resolve())
  render(<OnPagePayment paypalClientId="client-1" completeReturn={completeReturn} navigate={navigate} tabs={[TABS[2]]} retry={{ amountCents: 12_000, start: retryStart, onPaid: vi.fn() }} />)
  await finish(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(async () => buttons[0].onApprove({ orderID: await buttons[0].createOrder() }, { restart }))
  expect(screen.getByRole('alert').textContent).toBe(PAYPAL_DECLINED_NOTE)
  expect(restart).not.toHaveBeenCalled()
  expect(navigate).not.toHaveBeenCalled()
  await act(async () => buttons[0].onApprove({ orderID: await buttons[0].createOrder() }, { restart }))
  expect(capture.mock.calls.map(([a]) => a)).toEqual([
    { processor: 'paypal', token: 'ORDER1' },
    { processor: 'paypal', token: 'ORDER2' },
  ])
  expect(navigate).toHaveBeenCalledWith('https://app.example.org/thanks?token=ORDER2')
})

test('picker: an amount that changes during a press, past the price line, neither takes the form away nor moves the card to the other processor until it ends', async () => {
  let confirmed: (r: { error?: StripeError }) => void = () => {}
  confirmPayment.mockImplementation(() => new Promise((resolve) => (confirmed = resolve)))
  const start = vi.fn(() => Promise.resolve(stripeStarted(1)))
  const busy: boolean[] = []
  const onBusy = (b: boolean) => void busy.push(b)
  const { rerender } = render(<OnPagePayment {...props(start)} amountCents={1_000} tabs={TABS} onBusy={onBusy} />)
  await finish(STRIPE_JS)
  await press(await enabled('Give $25'))
  rerender(<OnPagePayment {...props(start)} amountCents={5_000} tabs={TABS} method="paypal" onBusy={onBusy} />)
  await act(async () => {})
  expect(made[0].destroyed).toBe(false)
  expect(made[0].updates).toEqual([])
  expect(busy.at(-1)).toBe(true)
  rerender(<OnPagePayment {...props(start)} amountCents={5_000} tabs={TABS} onBusy={onBusy} />)
  await act(async () => confirmed({ error: { type: 'card_error', message: 'Your card was declined.' } }))
  expect(busy.at(-1)).toBe(false)
  await finish(paypalCardPaySdkUrl('client-1'))
  await waitFor(() => expect(cardFields).toHaveLength(1))
  expect(made[0].destroyed).toBe(true)
})

test('picker: taken away while PayPal’s window is open, it says the press is over; while a capture is under way, only once that has answered', async () => {
  const start = vi.fn(() => Promise.resolve(paypalStarted(1)))
  const busy: boolean[] = []
  const show = async (load: () => Promise<void> = () => Promise.resolve()) => {
    buttons = []
    const shown = render(<OnPagePayment {...props(start)} amountCents={2_500} tabs={TABS} method="paypal" navigate={vi.fn()} onBusy={(b) => busy.push(b)} />)
    await load()
    await waitFor(() => expect(buttons).toHaveLength(1))
    return shown
  }
  const first = await show(() => finish(paypalSdkUrl('client-1')))
  await act(async () => void (await buttons[0].createOrder()))
  expect(busy.at(-1)).toBe(true)
  first.unmount()
  await act(async () => {})
  expect(busy.at(-1)).toBe(false)

  let answer: (r: { status: string }) => void = () => {}
  capture.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
  const second = await show()
  const orderId = await act(async () => await buttons[0].createOrder())
  act(() => void buttons[0].onApprove({ orderID: orderId }, {}))
  second.unmount()
  await act(async () => {})
  expect(busy.at(-1)).toBe(true)
  await act(async () => answer({ status: 'paid' }))
  expect(busy.at(-1)).toBe(false)
})

test('picker: a retry’s lost connection goes to the page that shows the outcome, not to a decline', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  confirmPayment.mockResolvedValueOnce({ error: { type: 'api_connection_error', message: 'Network error' } })
  const navigate = vi.fn()
  const onPaid = vi.fn()
  render(
    <OnPagePayment
      stripePublishableKey="pk_test_1"
      completeReturn={completeReturn}
      navigate={navigate}
      tabs={[TABS[0]]}
      retry={{ amountCents: 12_000, start: () => Promise.resolve({ checkoutId: 'co_2', clientSecret: 'pi_2_secret_x' }), onPaid, returnUrl: 'https://app.example.org/bids/b1' }}
    />,
  )
  await finish(STRIPE_JS)
  await press(await enabled('Give $25'))
  expect(navigate).toHaveBeenCalledWith('https://app.example.org/bids/b1?payment_intent=pi_2')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(onPaid).not.toHaveBeenCalled()
})
