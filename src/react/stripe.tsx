// Stripe's Payment Element on the app's own page: saving a card or bank account to charge later
// (StripeSaveMethod, the Stripe counterpart of PaypalCardFields) and paying an on-session retry after
// a declined charge (StripeRetryPayment). The form shows at once in Stripe's deferred-intent mode,
// with no SetupIntent or PaymentIntent yet. The intent is asked for (createSetupIntent / createPayment:
// the app's actions around payments.setupPaymentMethod / payments.retryOnSession) only when the payer
// presses the button and Stripe finds the fields complete: both are rate-limited, so merely opening
// forms must never use up a payer's tries.
//
// Coming back from a redirect is not these forms' job: the page Stripe returns to checks the address
// first (checkoutReturnToken with useCheckoutReturn for a payment, useStripeSetupReturn for a saved
// method) and shows the outcome instead of the form. A form that read the return itself would only
// see it if the page could still show the form, which a page for an already paid payment can't.
import { ConvexError } from 'convex/values'
import { type ReactNode, type RefObject, useRef, useState } from 'react'
import { useReportLoad, useReportPress, type Load } from './embedded.js'
import { payerMessage } from './errors.js'
import type { BankVerification } from '../core/savedMethods.js'
import { navigateTo, useLatest, useOneAtATime } from './hooks.js'
import {
  billingFor,
  elementOptionsFor,
  methodIdOf,
  onPagePaymentElementsOptions,
  retryPaymentElementsOptions,
  saveMethodElementsOptions,
  type Form,
  type Payer,
  type PaymentIntent,
  type StripeAppearance,
  type StripeError,
} from './stripeElements.js'
import { Button, cn, ErrorNote } from './ui.js'
import { usePaymentElement } from './usePaymentElement.js'
import type { SavedMethodKind } from '../core/types.js'
import type { OnPagePayment } from '../client/index.js'

/** Said in place of the form while there is no amount to pay yet (amountCents 0, or not a whole number of cents). */
export const NO_AMOUNT_NOTE = 'The payment form shows once there is an amount to pay.'

/** Loading and failure notes over the element, as PaypalCardFields has; `waiting`: no amount yet, so nothing is loading. */
function LoadNote({ load, waiting = false }: { load: Load; waiting?: boolean }) {
  if (load === 'failed') return <ErrorNote error="The payment form didn’t load. Reload the page, or use another way to pay." />
  if (load === 'ready') return null
  return <p className="text-sm text-muted-foreground">{waiting ? NO_AMOUNT_NOTE : 'Loading the payment form…'}</p>
}

/** Stripe's error types that are the payer's to fix on the form (https://docs.stripe.com/api/errors#errors-type). */
const PAYERS_TO_FIX: ReadonlySet<string> = new Set(['card_error', 'validation_error'])

/**
 * Whether the payer can put a confirm's error right and pay again here. A 3-D Secure check failed or closed is an
 * invalid_request_error, so its code tells it. A PaymentIntent back at requires_payment_method had its attempt fail
 * (https://docs.stripe.com/payments/paymentintents/lifecycle); one whose money is on its way is processing, never that.
 */
const payersToFix = (e: StripeError) => PAYERS_TO_FIX.has(e.type ?? '') || e.code === 'payment_intent_authentication_failure' || e.payment_intent?.status === 'requires_payment_method'

/** Stripe's message for a problem it reports, else `fallback`. */
class Refused extends Error {}
const refused = (error: StripeError | undefined, fallback: string): never => {
  throw new Refused(error?.message || fallback)
}

/**
 * One press at a time, and what it left to say under the form: Stripe's own words for a refusal (Refused), a
 * ConvexError's for the app's, else `fallback`. A press does nothing before the form is ready, when not `ready`, or once `done()`.
 */
function usePress(fallback: string, done: () => boolean = () => false) {
  const { busy, run, inFlight } = useOneAtATime()
  const [error, setError] = useState<string | null>(null)
  const press = (form: RefObject<Form | null>, act: (f: Form) => Promise<void>, ready = true) =>
    run(async () => {
      const f = form.current
      if (!f || done() || !ready) return
      setError(null)
      try {
        await act(f)
      } catch (err) {
        setError(err instanceof Refused ? err.message : payerMessage(err, fallback))
      }
    })
  return { busy, error, press, inFlight }
}

/** The element's box with its loading note, the app's note, the press's error and the one button. */
function StripeForm({
  box,
  load,
  waiting,
  note,
  error,
  disabled,
  busy,
  busyLabel,
  submitLabel,
  onSubmit,
  className,
}: {
  box: RefObject<HTMLDivElement | null>
  load: Load
  waiting?: boolean
  note?: string
  error: string | null
  disabled: boolean
  busy: boolean
  busyLabel: string
  submitLabel: ReactNode
  onSubmit: () => Promise<void>
  className?: string
}) {
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <LoadNote load={load} waiting={waiting} />
      <div ref={box} />
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      <ErrorNote error={error} />
      <Button variant="default" className="h-9" disabled={disabled} onClick={() => void onSubmit()}>
        {busy ? busyLabel : submitLabel}
      </Button>
    </div>
  )
}

/** Where Stripe sends the payer back if a method needs a redirect (cards and instant bank verification don't). */
const returnTo = (returnUrl: string | undefined) => returnUrl ?? window.location.href

export interface StripeSaveMethodProps {
  /** The app's Stripe publishable key (pk_test_… / pk_live_…), the same account as its secret key. */
  publishableKey: string
  /**
   * What the payer may save, as passed to payments.setupPaymentMethod: ['card', 'ach'] (the default),
   * or ['ach'] when cards go to PayPal. Must be what the SetupIntent is made for.
   */
  methods?: readonly SavedMethodKind[]
  /**
   * Calls the app's action that runs payments.setupPaymentMethod (with the same `methods`) and returns
   * its clientSecret. Called only when the payer presses the button and the fields are complete.
   */
  createSetupIntent: () => Promise<string>
  /**
   * Stripe saved the method: call the app's action that uses it (e.g. placing the bid, which checks
   * the method with payments.verifyMethodOwner). A throw is shown under the form; pressing the button
   * again calls onSaved again with the same method, unless the payer changed the fields.
   */
  onSaved: (paymentMethodId: string) => Promise<void>
  /** The button's words, e.g. "Place bid". */
  submitLabel: string
  disabled?: boolean
  /** Said under the form, e.g. "You're only charged if you win." */
  note?: string
  /**
   * The payer's name and email from the app's own form (the same payer as setupPaymentMethod's): Stripe's fields don't
   * ask for them again, Link's email box has the email (and its mobile number box the phone, if given), and they go on the method when it is saved. Without it Stripe
   * asks for what a method needs (a bank account's name and email). Giving or taking it away makes the form again; a
   * new name or email is filled in in place.
   */
  payer?: Payer
  /** Stripe's Appearance API; a new one restyles the form in place (e.g. the page switching to dark). */
  appearance?: StripeAppearance
  /**
   * false hides Link (Stripe's saved-details wallet, with its bank payments on the card form), as wallets.link 'never';
   * the intents need nothing to match. Default: Link shows where Stripe offers it. Changing it makes the form again.
   */
  link?: boolean
  /**
   * Where Stripe sends the payer back should a method need a redirect (default: this page), with
   * ?setup_intent_client_secret= added. That page shows the outcome with useStripeSetupReturn.
   */
  returnUrl?: string
  className?: string
}

/** Stripe's Payment Element (card or bank account) and one button that saves the method, then calls onSaved. */
export function StripeSaveMethod({ publishableKey, methods = [], createSetupIntent, onSaved, submitLabel, disabled, note, payer, appearance, link, returnUrl, className }: StripeSaveMethodProps) {
  // A method Stripe saved whose onSaved threw: used again rather than saving another, until the fields change.
  const saved = useRef<string | null>(null)
  const element = usePaymentElement({
    publishableKey,
    options: saveMethodElementsOptions(methods),
    appearance,
    onChange: () => (saved.current = null),
    element: elementOptionsFor(payer, link),
    payer,
  })
  const { busy, error, press } = usePress('The payment method couldn’t be saved. Please try again.')
  const latest = useLatest({ createSetupIntent, onSaved, payer })

  /** Checks the fields, then the SetupIntent, then Stripe confirms it (a bank login or 3-D Secure if needed). */
  const saveMethod = async ({ stripe, elements }: Form) => {
    const checked = await elements.submit()
    if (checked.error) refused(checked.error, 'Check the payment details.')
    const clientSecret = await latest.current.createSetupIntent()
    const { error: stripeError, setupIntent } = await stripe.confirmSetup({
      elements,
      clientSecret,
      redirect: 'if_required',
      confirmParams: { return_url: returnTo(returnUrl), ...billingFor(latest.current.payer) },
    })
    if (stripeError) refused(stripeError, 'Stripe couldn’t save it. Check the details and try again.')
    return methodIdOf(setupIntent) ?? refused(undefined, 'Stripe didn’t save the payment method. Please try again.')
  }

  const submit = () =>
    press(element.form, async (f) => {
      saved.current ??= await saveMethod(f)
      await latest.current.onSaved(saved.current)
    })

  return (
    <StripeForm
      box={element.box}
      load={element.load}
      note={note}
      error={error}
      disabled={!!disabled || busy || element.load !== 'ready'}
      busy={busy}
      busyLabel="Saving…"
      submitLabel={submitLabel}
      onSubmit={submit}
      className={className}
    />
  )
}

/** How a payment ended: paid, or a bank payment on its way (it takes a few business days to clear). */
export type RetryPaymentOutcome = 'succeeded' | 'processing'

const outcomeOf = (pi: PaymentIntent | undefined): RetryPaymentOutcome | null => (pi?.status === 'succeeded' || pi?.status === 'processing' ? pi.status : null)

/** A bank account typed in rather than connected: nothing is paid yet, and the return page says the payer has two small deposits to confirm. */
const waitsOnMicrodeposits = (pi: PaymentIntent | undefined) => pi?.status === 'requires_action' && pi.next_action?.type === 'verify_with_microdeposits'

/**
 * Confirms a payment with the fields as the payer filled them in: a new one or a retry, by one rule. Only the payer's own
 * problem (a declined card, a field Stripe refused, a failed 3-D Secure check) is Refused, keeping them here to try again. Anything else may have
 * reached Stripe (a lost connection, an intent already paid), so its outcome is null, as is one waiting on
 * micro-deposits: the return page asks the server how it stands. The id comes from the client secret
 * ("pi_…_secret_…") when Stripe names none: an error for a request that got no answer carries no PaymentIntent.
 */
async function confirmForm({ stripe, elements }: Form, clientSecret: string, returnUrl: string, billing: Payer | undefined): Promise<{ intentId: string; outcome: RetryPaymentOutcome | null }> {
  const { error, paymentIntent } = await stripe.confirmPayment({
    elements,
    clientSecret,
    redirect: 'if_required',
    confirmParams: { return_url: returnUrl, ...billingFor(billing) },
  })
  const outcome = outcomeOf(paymentIntent)
  if (error ? payersToFix(error) : !outcome && !waitsOnMicrodeposits(paymentIntent)) refused(error, 'The payment didn’t go through. Please try again.')
  // Not the whole error: the PaymentIntent in it carries its client secret.
  if (error) console.warn('payments: Stripe’s confirm answered an error that isn’t a decline; the return page asks how it stands:', { type: error.type, code: error.code, message: error.message })
  return { intentId: paymentIntent?.id ?? error?.payment_intent?.id ?? clientSecret.split('_secret_')[0], outcome }
}

/** Stripe's return address with the PaymentIntent added, as Stripe adds it after a redirect, so one return page serves both. */
const withPaymentIntent = (returnUrl: string, intentId: string) => {
  const url = new URL(returnUrl, window.location.href)
  url.searchParams.set('payment_intent', intentId)
  return url.toString()
}

export interface StripeRetryPaymentProps {
  /** The app's Stripe publishable key, the same account as its secret key. */
  publishableKey: string
  /** What the payment is for: the declined charge's amount, which payments.retryOnSession charges. */
  amountCents: number
  /**
   * Calls the app's action that runs payments.retryOnSession and returns its clientSecret (the same
   * PaymentIntent again while it waits). Called only when the buyer presses the button and the fields are complete.
   */
  createPayment: () => Promise<string>
  /** Stripe took the payment ('succeeded') or a bank payment is on its way ('processing'); the library's callbacks record it. */
  onPaid: (outcome: RetryPaymentOutcome) => void
  /** The button's words, e.g. "Pay $120.00". */
  submitLabel: ReactNode
  disabled?: boolean
  note?: string
  /** The payer's name and email, as for StripeSaveMethod: not asked again, Link's email filled in, put on the method that pays. */
  payer?: Payer
  /** Stripe's Appearance API; a new one restyles the form in place. */
  appearance?: StripeAppearance
  /**
   * false hides Link (Stripe's saved-details wallet, with its bank payments on the card form), as wallets.link 'never';
   * the intents need nothing to match. Default: Link shows where Stripe offers it. Changing it makes the form again.
   */
  link?: boolean
  /**
   * Where Stripe sends the buyer back should a method need a redirect (default: this page), with
   * ?payment_intent= added; the form goes there itself when it can't tell whether the payment went through (a lost
   * connection). That page shows the outcome with checkoutReturnToken and useCheckoutReturn,
   * not this form, which doesn't read the address.
   */
  returnUrl?: string
  /** Goes to `returnUrl`. Default, and always when no returnUrl is given: a full page load. */
  navigate?: (url: string) => void
  /** How Stripe.js and the form are loading ('slow' or 'failed': the payer may need another way to pay). */
  onLoad?: (load: Load) => void
  /** True while a press is under way. */
  onBusy?: (busy: boolean) => void
  className?: string
}

/** Stripe's Payment Element and one button that pays a declined charge on the page (payments.retryOnSession). */
export function StripeRetryPayment({
  publishableKey,
  amountCents,
  createPayment,
  onPaid,
  submitLabel,
  disabled,
  note,
  payer,
  appearance,
  link,
  returnUrl,
  navigate,
  onLoad,
  onBusy,
  className,
}: StripeRetryPaymentProps) {
  // A ref as well as state: a second press in the same tick must not pay again.
  const paidRef = useRef(false)
  const [paid, setPaid] = useState(false)
  const element = usePaymentElement({ publishableKey, options: retryPaymentElementsOptions(amountCents), appearance, element: elementOptionsFor(payer, link), payer })
  const { busy, error, press, inFlight } = usePress('The payment couldn’t be started. Please try again.', () => paidRef.current)
  useReportLoad(element.load, onLoad)
  useReportPress(busy, onBusy, inFlight)
  const latest = useLatest({ createPayment, onPaid, payer, navigate })

  const pay = async (f: Form) => {
    const checked = await f.elements.submit()
    if (checked.error) refused(checked.error, 'Check the payment details.')
    const clientSecret = await latest.current.createPayment()
    const back = returnTo(returnUrl)
    const { intentId, outcome } = await confirmForm(f, clientSecret, back, latest.current.payer)
    paidRef.current = true
    setPaid(true)
    if (outcome) return latest.current.onPaid(outcome)
    // Back to this same page the app's router may change only the address, and the page read it when it loaded.
    navigateTo(returnUrl ? latest.current.navigate : undefined, withPaymentIntent(back, intentId))
  }

  return (
    <StripeForm
      box={element.box}
      load={element.load}
      note={note}
      error={error}
      disabled={!!disabled || busy || paid || element.load !== 'ready'}
      busy={busy}
      busyLabel="Paying…"
      submitLabel={submitLabel}
      onSubmit={() => press(element.form, pay)}
      className={className}
    />
  )
}

export interface StripeOnPagePaymentProps {
  /** The app's Stripe publishable key, the same account as its secret key. */
  publishableKey: string
  /** What the payment will be, as the app's server will price it; a new amount is shown in place, keeping what the payer typed. */
  amountCents: number
  /**
   * What the payer may pay with, as start passes it (['card'] or ['ach'] when the app's own tabs choose; both by
   * default). Must be what the PaymentIntent is made for.
   */
  methods?: readonly SavedMethodKind[]
  /**
   * A schedule's first payment (payments.startScheduleCheckout): the method is saved for the next ones, and Stripe says
   * so under the fields. Must match what start makes; changing it updates the form in place, keeping what the payer typed.
   */
  saveForLater?: boolean
  /** As the start's bankVerification (the form and the PaymentIntent must agree): microdeposits lets a payer type a bank account in. */
  bankVerification?: BankVerification
  /**
   * The payer's name and email from the app's own form: Stripe's fields don't ask for them again, Link's email box has the
   * email (and its mobile number box the phone, if given), and they go on the payment method when it is confirmed. Without it Stripe asks for what a method needs (a bank
   * account's name and email). A new name or email is filled in in place.
   */
  payer?: Payer
  /**
   * Calls the app's action that prices the payment and runs payments.start (or startScheduleCheckout) with ui 'onPage',
   * returning its onPage. Called only when the payer presses the button and Stripe finds the fields complete; after a
   * decline the next press calls it again, and the app passes the checkoutId its last call returned as `replaces`.
   */
  start: () => Promise<OnPagePayment>
  /** The button's words, e.g. "Give $25". */
  submitLabel: ReactNode
  /**
   * Goes to the return page (onPage.returnUrl with ?payment_intent= added, as Stripe adds it after a redirect) once Stripe
   * took the payment or a bank payment is on its way. Default: a full page load. The page shows the outcome with
   * checkoutReturnToken and useCheckoutReturn.
   */
  navigate?: (url: string) => void
  disabled?: boolean
  note?: string
  /** Stripe's Appearance API (usePageTheme's stripe); a new one restyles the form in place. */
  appearance?: StripeAppearance
  /**
   * false hides Link (Stripe's saved-details wallet, with its bank payments on the card form), as wallets.link 'never';
   * the intents need nothing to match. Default: Link shows where Stripe offers it. Changing it makes the form again.
   */
  link?: boolean
  /** How Stripe.js and the form are loading ('slow' or 'failed': offer the processor's own page, as OnPagePayment does). */
  onLoad?: (load: Load) => void
  /** True while a press is under way (OnPagePayment holds its tabs then). */
  onBusy?: (busy: boolean) => void
  className?: string
}

/** Said when the app's start made the payment for the other processor's fields (the app's choice changed under the form). */
export const WRONG_PROCESSOR = 'This payment can’t be paid here. Reload the page and try again.'

/**
 * Stripe's Payment Element for a new payment on the app's own page, with one button. Nothing is made at Stripe until
 * the press: then the fields are checked, the app's start makes the PaymentIntent, and Stripe confirms it here (a
 * card's security check on the page). A decline is said under the fields, and the next press starts again.
 */
export function StripeOnPagePayment({
  publishableKey,
  amountCents,
  methods,
  saveForLater,
  bankVerification,
  payer,
  start,
  submitLabel,
  navigate,
  disabled,
  note,
  appearance,
  link,
  onLoad,
  onBusy,
  className,
}: StripeOnPagePaymentProps) {
  const paidRef = useRef(false)
  const [paid, setPaid] = useState(false)
  const { busy, error, press, inFlight } = usePress('The payment couldn’t be started. Please try again.', () => paidRef.current)
  const element = usePaymentElement({
    publishableKey,
    options: onPagePaymentElementsOptions(amountCents, { saveForLater, methods, bankVerification }),
    appearance,
    element: elementOptionsFor(payer, link),
    payer,
    inPlace: true,
    hold: busy,
  })
  useReportLoad(element.load, onLoad)
  useReportPress(busy, onBusy, inFlight)
  const latest = useLatest({ start, payer, navigate })

  const pay = async (f: Form) => {
    // The start of the press, read before anything is awaited: a change while the fields are checked doesn't make it another.
    const { start: startPressed, payer: billing } = latest.current
    await element.updated()
    const checked = await f.elements.submit()
    if (checked.error) refused(checked.error, 'Check the payment details.')
    const onPage = await startPressed()
    if (onPage.processor !== 'stripe') throw new ConvexError(WRONG_PROCESSOR)
    const { intentId } = await confirmForm(f, onPage.clientSecret, onPage.returnUrl, billing)
    paidRef.current = true
    setPaid(true)
    navigateTo(latest.current.navigate, withPaymentIntent(onPage.returnUrl, intentId))
  }

  return (
    <StripeForm
      box={element.box}
      load={element.load}
      waiting={element.waiting}
      note={note}
      error={error}
      disabled={!!disabled || busy || paid || !element.amountOk || element.load !== 'ready'}
      busy={busy}
      busyLabel="Paying…"
      submitLabel={submitLabel}
      onSubmit={() => press(element.form, pay, element.amountOk)}
      className={className}
    />
  )
}
