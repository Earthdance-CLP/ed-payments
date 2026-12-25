import { ConvexError, type Value } from 'convex/values'
import { dollars } from '../core/money.js'
import { ProcessorError, type Payer, type Processor } from '../core/types.js'

/** What a PayPal checkout's lastError says once PayPal declined what the buyer chose (paypalDeclinedAt marks it; capturePaypal). */
export const PAYPAL_DECLINED = 'PayPal declined the card or account the buyer chose; waiting for them to choose another.'

/** A payer as recorded: the email and name trimmed, an empty name left out. */
export const cleanPayer = (p: Payer): Payer => ({ email: p.email.trim(), ...(p.name?.trim() ? { name: p.name.trim() } : {}) })

/** `url` with one more query parameter. Not encoded: Stripe's {CHECKOUT_SESSION_ID} must reach Stripe as it is, and PayPal's ids are letters and digits. */
export const withParam = (url: string, name: string, value: string) => `${url}${url.includes('?') ? '&' : '?'}${name}=${value}`

/** What the payer's page showed at the press: OnPagePayment's start args (the processor whose fields it showed, and the total). */
export interface Shown {
  processor: Processor
  totalCents: number
}

/**
 * Refuses, with code 'quote_changed', a start whose processor or amount isn't what the payer's page showed (`shown`), so
 * no one is charged a total they weren't shown. Called before anything is counted or asked of a processor.
 */
export function refuseChangedQuote(a: { amountCents: number; processor: Processor; shown?: Shown }) {
  const s = a.shown
  if (!s) return
  const name = (x: Processor) => (x === 'stripe' ? 'Stripe' : 'PayPal')
  const changed =
    s.processor !== a.processor
      ? `this payment now goes to ${name(a.processor)}, not ${name(s.processor)}`
      : s.totalCents !== a.amountCents
        ? `the total is now ${dollars(a.amountCents)}, not the ${dollars(s.totalCents)} shown`
        : null
  if (changed) throw new ConvexError({ code: 'quote_changed', message: `The price changed: ${changed}. Reload the page to see it, then pay again.` })
}

/**
 * Refuses with a sentence the payer reads: the payment components show only a ConvexError's words (its string, or its
 * data's `message`), anything else as their own fallback sentence. `data` (e.g. { code: 'sold_out' }) goes beside the
 * message for the app's own page to act on. Use it in `start`, `onSaved`, a setup token's action, anywhere a payer's
 * press reaches the server.
 */
export function refuse(message: string, data?: Record<string, Value>): never {
  throw new ConvexError(data ? { ...data, message } : message)
}

/**
 * A thrown error as a sentence, for the server's records and logs (lastError, an issue's detail, console) and an app's own
 * catch around a library call. A payer's page shows only payerMessage's (react), an admin page adminMessage's.
 */
export const serverErrorText = (err: unknown) => (err instanceof ConvexError ? dataText(err.data) : err instanceof Error ? err.message : String(err))

/** A ConvexError's data as a sentence: its message when it carries a code beside it (refuseChangedQuote's). */
const dataText = (data: unknown) => (typeof data === 'object' && data !== null && 'message' in data && typeof data.message === 'string' ? data.message : String(data))

/** @deprecated Use serverErrorText. remove-after: 2027-03-01 once ed-schedule and ed-market import serverErrorText. */
export const errorText = serverErrorText

/** The caller's own key among a call's rate limits (Payments.limits), not the one everyone shares. */
export function ownLimit(limits: { key: string; windowMs: number }[] | undefined) {
  const own = limits?.find((l) => !l.key.endsWith(':all'))
  return own && { key: own.key, windowMs: own.windowMs }
}

/** A 4xx that says the request is wrong, not that the app's token, too many requests or the network is. */
export const refusesRequest = (err: unknown): err is ProcessorError => err instanceof ProcessorError && err.status >= 400 && err.status < 500 && ![401, 403, 408, 429].includes(err.status)

export type RefundState = 'done' | 'pending' | 'failed'

/** Stripe's refund status in the ledger's words. */
export const stripeRefundState = (status: string | null): RefundState => (status === 'succeeded' ? 'done' : status === 'failed' || status === 'canceled' ? 'failed' : 'pending')

/** PayPal's refund status in the ledger's words. */
export const paypalRefundState = (status: string): RefundState => (status === 'COMPLETED' ? 'done' : status === 'FAILED' || status === 'CANCELLED' ? 'failed' : 'pending')
