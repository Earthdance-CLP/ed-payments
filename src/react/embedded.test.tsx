// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { forgetScripts, GIVE_UP_MS, loadScript, paypalSdkUrl, STRIPE_JS, StripeEmbeddedCheckout } from './embedded.js'
import { PaypalButtons, PaypalCaptureButton } from './paypalButtons.js'
import type { CompleteReturnRef } from './types.js'

type Answer = { status: string; purpose: string; ref: { type: string; id: string }; declined?: true; reordered?: true } | null
const completeReturn = vi.fn<(a: { processor: string; token: string }) => Promise<Answer>>()
vi.mock('convex/react', () => ({ useAction: () => completeReturn }))
const ref = 'payments:completeReturn' as unknown as CompleteReturnRef
const paid: Answer = { status: 'paid', purpose: 'order', ref: { type: 'offering', id: 'o1' } }

type Approve = (data: { orderID: string }, actions: { restart?: () => Promise<void> }) => Promise<void>
type ButtonsOptions = { createOrder: () => Promise<string>; onApprove: Approve; onError: (err: unknown) => void; style: Record<string, string | number> }
type Win = Window & { paypal?: unknown; Stripe?: unknown }

let buttons: ButtonsOptions[]
let closed: number
let stripeMounts: { key: string; secret: string; destroyed: boolean; mounted: boolean }[]
let making = false
/** The script tags the components added, kept out of the document so happy-dom doesn't try to load them. */
let scripts: HTMLScriptElement[]

/** The script tag the component added for `src` (once it has), told it loaded (or failed). */
async function finishScript(src: string, outcome: 'load' | 'error' = 'load') {
  const el = await waitFor(() => {
    const found = scripts.find((s) => s.src === src)
    if (!found) throw new Error(`no script ${src} (have ${scripts.map((x) => x.src).join(', ')})`)
    return found
  })
  act(() => {
    el.dispatchEvent(new Event(outcome))
  })
}

beforeEach(() => {
  forgetScripts()
  scripts = []
  vi.spyOn(document.head, 'appendChild').mockImplementation(<T extends Node>(node: T): T => {
    if (node instanceof HTMLScriptElement) scripts.push(node)
    return node
  })
  buttons = []
  closed = 0
  stripeMounts = []
  making = false
  const w = window as Win
  w.paypal = {
    Buttons: (o: ButtonsOptions) => {
      buttons.push(o)
      return { render: () => Promise.resolve(), close: () => Promise.resolve(void closed++) }
    },
  }
  w.Stripe = (key: string) => ({
    createEmbeddedCheckoutPage: async (o: { fetchClientSecret: () => Promise<string> }) => {
      // As Stripe.js does: a second embedded Checkout while one exists (made or being made) is refused.
      if (stripeMounts.some((x) => !x.destroyed) || making) throw new Error('You cannot have multiple embedded checkout items.')
      making = true
      const m = { key, secret: await o.fetchClientSecret(), destroyed: false, mounted: false }
      making = false
      stripeMounts.push(m)
      return {
        mount: () => {
          m.mounted = true
        },
        destroy: () => {
          m.destroyed = true
        },
      }
    },
  })
})
afterEach(() => {
  cleanup()
  completeReturn.mockReset()
  vi.restoreAllMocks()
  const w = window as Win
  delete w.paypal
  delete w.Stripe
  vi.useRealTimers()
})

const paypalPayment = { processor: 'paypal' as const, orderId: 'ORDER1', clientId: 'client-1', returnUrl: 'https://app.example.org/back?token=ORDER1' }

test('PayPal: loads the SDK for the app’s client id with card and PayPal only, pays the started order, and goes to the return page once captured', async () => {
  const navigate = vi.fn()
  completeReturn.mockResolvedValue(paid)
  render(<PaypalButtons payment={paypalPayment} completeReturn={ref} navigate={navigate} />)
  expect(paypalSdkUrl('client-1')).toBe('https://www.paypal.com/sdk/js?client-id=client-1&currency=USD&intent=capture&components=buttons&disable-funding=venmo,paylater')
  await finishScript(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  expect(await buttons[0].createOrder()).toBe('ORDER1')
  await act(() => buttons[0].onApprove({ orderID: 'ORDER1' }, {}))
  expect(completeReturn).toHaveBeenCalledWith({ processor: 'paypal', token: 'ORDER1' })
  expect(navigate).toHaveBeenCalledWith('https://app.example.org/back?token=ORDER1')
})

test('PayPal: a declined card is said and the buttons restarted, without leaving the page', async () => {
  const navigate = vi.fn()
  const restart = vi.fn(() => Promise.resolve())
  completeReturn.mockResolvedValue({ status: 'pending', purpose: 'order', ref: { type: 'offering', id: 'o1' }, declined: true })
  render(<PaypalButtons payment={paypalPayment} completeReturn={ref} navigate={navigate} />)
  await finishScript(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(() => buttons[0].onApprove({ orderID: 'ORDER1' }, { restart }))
  expect(restart).toHaveBeenCalled()
  expect(navigate).not.toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toMatch(/couldn’t take that payment/)
})

test('PayPal: a decline’s note stays when PayPal’s restart asks for the order again, as its own test window does, and the next press clears it', async () => {
  completeReturn.mockResolvedValue({ status: 'pending', purpose: 'order', ref: { type: 'offering', id: 'o1' }, declined: true })
  render(<PaypalButtons payment={paypalPayment} completeReturn={ref} navigate={vi.fn()} />)
  await finishScript(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  const restart = vi.fn(async () => void (await buttons[0].createOrder()))
  await act(() => buttons[0].onApprove({ orderID: 'ORDER1' }, { restart }))
  expect(restart).toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toMatch(/couldn’t take that payment/)
  await act(() => buttons[0].createOrder())
  expect(screen.queryByRole('alert')).toBeNull()
})

test('PayPal: a restart that doesn’t ask for the order again leaves the next press to clear the decline’s note', async () => {
  completeReturn.mockResolvedValue({ status: 'pending', purpose: 'order', ref: { type: 'offering', id: 'o1' }, declined: true })
  render(<PaypalButtons payment={paypalPayment} completeReturn={ref} navigate={vi.fn()} />)
  await finishScript(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(() => buttons[0].onApprove({ orderID: 'ORDER1' }, { restart: () => Promise.resolve() }))
  expect(screen.getByRole('alert').textContent).toMatch(/couldn’t take that payment/)
  await act(() => buttons[0].createOrder())
  expect(screen.queryByRole('alert')).toBeNull()
})

test('PayPal: a declined order PayPal can’t restart (no actions.restart) goes to the return page, which says how it stands', async () => {
  const navigate = vi.fn()
  completeReturn.mockResolvedValue({ status: 'pending', purpose: 'order', ref: { type: 'offering', id: 'o1' }, declined: true })
  render(<PaypalButtons payment={paypalPayment} completeReturn={ref} navigate={navigate} />)
  await finishScript(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(() => buttons[0].onApprove({ orderID: 'ORDER1' }, {}))
  expect(navigate).toHaveBeenCalledWith(paypalPayment.returnUrl)
  await expect(buttons[0].createOrder()).rejects.toThrow('This payment can’t be started now.')
})

test('PayPal: a decline that moved the payment to a new order (a retry’s) never presses the old one again: the return page lets the buyer start again', async () => {
  const navigate = vi.fn()
  const restart = vi.fn(() => Promise.resolve())
  completeReturn.mockResolvedValue({ status: 'pending', purpose: 'bid', ref: { type: 'bid', id: 'b1' }, declined: true, reordered: true })
  render(<PaypalButtons payment={paypalPayment} completeReturn={ref} navigate={navigate} />)
  await finishScript(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(() => buttons[0].onApprove({ orderID: 'ORDER1' }, { restart }))
  expect(restart).not.toHaveBeenCalled()
  expect(navigate).toHaveBeenCalledWith(paypalPayment.returnUrl)
  await expect(buttons[0].createOrder()).rejects.toThrow('This payment can’t be started now.')
})

test('PayPal: a button drawn again during a press ends that press, whose window closed with it', async () => {
  const onBusy = vi.fn()
  const props = { clientId: 'client-1', order: () => Promise.resolve({ orderId: 'ORDER1', returnUrl: 'https://app.example.org/back' }), completeReturn: ref, paypalOnly: true, onBusy }
  const { rerender } = render(<PaypalCaptureButton {...props} />)
  await finishScript(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(async () => void (await buttons[0].createOrder()))
  expect(onBusy).toHaveBeenLastCalledWith(true)
  rerender(<PaypalCaptureButton {...props} style={{ color: 'black' }} />)
  await waitFor(() => expect(buttons).toHaveLength(2))
  expect(onBusy).toHaveBeenLastCalledWith(false)
})

test('PayPal: if capturing fails, the buyer still goes to the return page, which asks again', async () => {
  const navigate = vi.fn()
  completeReturn.mockRejectedValue(new Error('network'))
  render(<PaypalButtons payment={paypalPayment} completeReturn={ref} navigate={navigate} />)
  await finishScript(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(() => buttons[0].onApprove({ orderID: 'ORDER1' }, {}))
  expect(navigate).toHaveBeenCalledWith(paypalPayment.returnUrl)
})

test('PayPal: a script that doesn’t load offers the redirect', async () => {
  const onFallback = vi.fn()
  render(<PaypalButtons payment={{ ...paypalPayment, clientId: 'client-blocked' }} completeReturn={ref} onFallback={onFallback} />)
  await finishScript(paypalSdkUrl('client-blocked'), 'error')
  fireEvent.click(await screen.findByRole('button', { name: 'Pay on PayPal’s site instead' }))
  expect(onFallback).toHaveBeenCalled()
})

test('PayPal: a slow script offers the redirect after a few seconds; the buttons are closed on unmount', async () => {
  vi.useFakeTimers()
  const { unmount } = render(<PaypalButtons payment={{ ...paypalPayment, clientId: 'client-slow' }} completeReturn={ref} onFallback={() => {}} />)
  expect(screen.queryByRole('button', { name: /instead/ })).toBeNull()
  act(() => {
    vi.advanceTimersByTime(8000)
  })
  expect(screen.getByRole('button', { name: 'Pay on PayPal’s site instead' })).toBeTruthy()
  vi.useRealTimers()
  await finishScript(paypalSdkUrl('client-slow'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  unmount()
  expect(closed).toBe(1)
})

test('Stripe: Stripe.js for the library’s API version mounts one embedded Checkout with the session’s secret, even under StrictMode', async () => {
  render(
    <StrictMode>
      <StripeEmbeddedCheckout payment={{ processor: 'stripe', clientSecret: 'cs_test_1_secret' }} publishableKey="pk_test_1" />
    </StrictMode>,
  )
  await finishScript(STRIPE_JS)
  await waitFor(() => expect(stripeMounts.filter((m) => m.mounted && !m.destroyed)).toHaveLength(1))
  expect(stripeMounts.find((m) => !m.destroyed)).toMatchObject({ key: 'pk_test_1', secret: 'cs_test_1_secret', mounted: true })
  expect(screen.queryByRole('button', { name: /instead/ })).toBeNull()
  expect(STRIPE_JS).toBe('https://js.stripe.com/endive/stripe.js')
})

test('Stripe: an embedded Checkout that never answers is given up, with the redirect offered, and the next one still loads', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const w = window as Win
  const working = w.Stripe
  let lateAnswer: (page: { mount: () => void; destroy: () => void }) => void = () => {}
  const late = { destroyed: false }
  w.Stripe = () => ({ createEmbeddedCheckoutPage: () => new Promise((resolve) => (lateAnswer = resolve)) })
  const first = render(<StripeEmbeddedCheckout payment={{ processor: 'stripe', clientSecret: 'cs_test_3_secret' }} publishableKey="pk_test_1" onFallback={() => {}} />)
  await act(async () => {})
  act(() => {
    scripts.find((s) => s.src === STRIPE_JS)?.dispatchEvent(new Event('load'))
  })
  await act(async () => {
    vi.advanceTimersByTime(GIVE_UP_MS)
  })
  expect(screen.getByText('The payment form didn’t load.')).toBeTruthy()
  // Stripe answering after all: that page is destroyed, not left in the way.
  lateAnswer({ mount: () => {}, destroy: () => void (late.destroyed = true) })
  await act(async () => {})
  expect(late.destroyed).toBe(true)
  first.unmount()

  vi.useRealTimers()
  w.Stripe = working
  render(<StripeEmbeddedCheckout payment={{ processor: 'stripe', clientSecret: 'cs_test_4_secret' }} publishableKey="pk_test_1" />)
  await waitFor(() => expect(stripeMounts.filter((m) => m.mounted && !m.destroyed)).toMatchObject([{ secret: 'cs_test_4_secret' }]))
})

test('a script with no answer is given up and tried afresh by the next mount', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const onFallback = vi.fn()
  const first = render(<PaypalButtons payment={{ ...paypalPayment, clientId: 'client-silent' }} completeReturn={ref} onFallback={onFallback} />)
  await act(async () => {
    vi.advanceTimersByTime(GIVE_UP_MS)
  })
  expect(screen.getByText('The payment form didn’t load.')).toBeTruthy()
  first.unmount()
  vi.useRealTimers()
  render(<PaypalButtons payment={{ ...paypalPayment, clientId: 'client-silent' }} completeReturn={ref} onFallback={onFallback} />)
  await waitFor(() => expect(scripts.filter((s) => s.src === paypalSdkUrl('client-silent'))).toHaveLength(2))
})

test('Stripe: keys from different modes are said, not shown as a blank box; a failed Stripe.js offers the redirect', async () => {
  const { unmount } = render(<StripeEmbeddedCheckout payment={{ processor: 'stripe', clientSecret: 'cs_live_1_secret' }} publishableKey="pk_test_1" />)
  expect(screen.getByRole('alert').textContent).toMatch(/different modes/)
  unmount()
  const onFallback = vi.fn()
  render(<StripeEmbeddedCheckout payment={{ processor: 'stripe', clientSecret: 'cs_test_2_secret' }} publishableKey="pk_test_1" onFallback={onFallback} />)
  await finishScript(STRIPE_JS, 'error')
  fireEvent.click(await screen.findByRole('button', { name: 'Pay on Stripe’s site instead' }))
  expect(onFallback).toHaveBeenCalled()
})

test('a script that loads without its global (a blocker stubbing it out) is forgotten, so the next mount loads it afresh', async () => {
  const w = window as Win
  const working = w.paypal
  delete w.paypal
  const first = render(<PaypalButtons payment={{ ...paypalPayment, clientId: 'client-stubbed' }} completeReturn={ref} onFallback={() => {}} />)
  await finishScript(paypalSdkUrl('client-stubbed'))
  expect(await screen.findByText('The payment form didn’t load.')).toBeTruthy()
  first.unmount()
  w.paypal = working
  render(<PaypalButtons payment={{ ...paypalPayment, clientId: 'client-stubbed' }} completeReturn={ref} />)
  await waitFor(() => expect(scripts.filter((s) => s.src === paypalSdkUrl('client-stubbed'))).toHaveLength(2))
  act(() => void scripts.filter((s) => s.src === paypalSdkUrl('client-stubbed'))[1].dispatchEvent(new Event('load')))
  await waitFor(() => expect(buttons).toHaveLength(1))
})

test('PayPal: an error inside PayPal’s buttons is said in plain words, and the buyer can choose again', async () => {
  render(<PaypalButtons payment={paypalPayment} completeReturn={ref} />)
  await finishScript(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  act(() => buttons[0].onError(new Error('Window closed before response')))
  expect(screen.getByRole('alert').textContent).toBe('PayPal had a problem just now. Try again, or choose another way to pay.')
})

test('Stripe: unmounted while Stripe.js is still loading, nothing is left mounted and the next one loads', async () => {
  const first = render(<StripeEmbeddedCheckout payment={{ processor: 'stripe', clientSecret: 'cs_test_5_secret' }} publishableKey="pk_test_1" />)
  await waitFor(() => expect(scripts.some((s) => s.src === STRIPE_JS)).toBe(true))
  first.unmount()
  await finishScript(STRIPE_JS)
  await act(async () => {})
  expect(stripeMounts.filter((m) => m.mounted && !m.destroyed)).toHaveLength(0)
  render(<StripeEmbeddedCheckout payment={{ processor: 'stripe', clientSecret: 'cs_test_6_secret' }} publishableKey="pk_test_1" />)
  await waitFor(() => expect(stripeMounts.filter((m) => m.mounted && !m.destroyed)).toMatchObject([{ secret: 'cs_test_6_secret' }]))
})

test('PayPal: a script that doesn’t load says so even with no fallback offered, not an empty box', async () => {
  render(<PaypalButtons payment={{ ...paypalPayment, clientId: 'client-down' }} completeReturn={ref} />)
  await finishScript(paypalSdkUrl('client-down'), 'error')
  expect((await screen.findByRole('alert')).textContent).toBe('PayPal didn’t load. Reload the page, or use another way to pay.')
})

test('PayPal: a new order given to the same buttons after one was paid can be paid', async () => {
  const navigate = vi.fn()
  completeReturn.mockResolvedValue(paid)
  const { rerender } = render(<PaypalButtons payment={paypalPayment} completeReturn={ref} navigate={navigate} />)
  await finishScript(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(async () => buttons[0].onApprove({ orderID: await buttons[0].createOrder() }, {}))
  rerender(<PaypalButtons payment={{ ...paypalPayment, orderId: 'ORDER2' }} completeReturn={ref} navigate={navigate} />)
  await waitFor(() => expect(buttons).toHaveLength(2))
  await expect(buttons[1].createOrder()).resolves.toBe('ORDER2')
})

test('PayPal: once captured and gone to the return page, a press on the buttons starts nothing', async () => {
  const navigate = vi.fn()
  completeReturn.mockResolvedValue(paid)
  render(<PaypalButtons payment={paypalPayment} completeReturn={ref} navigate={navigate} />)
  await finishScript(paypalSdkUrl('client-1'))
  await waitFor(() => expect(buttons).toHaveLength(1))
  await act(async () => buttons[0].onApprove({ orderID: await buttons[0].createOrder() }, {}))
  expect(navigate).toHaveBeenCalledTimes(1)
  await expect(buttons[0].createOrder()).rejects.toThrow()
})

test('a script that fails while it is being added rejects as any other failure, and the next load tries afresh', async () => {
  const src = 'https://scripts.example/blocked.js'
  vi.spyOn(document.head, 'appendChild').mockImplementationOnce((node) => {
    node.dispatchEvent(new Event('error'))
    return node
  })
  await expect(loadScript(src, 'Blocked')).rejects.toThrow('Couldn’t load scripts.example.')

  const again = loadScript(src, 'document')
  scripts.find((s) => s.src === src)?.dispatchEvent(new Event('load'))
  await expect(again).resolves.toBeUndefined()
})
