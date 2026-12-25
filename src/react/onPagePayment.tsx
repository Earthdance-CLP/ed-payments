// The payment step of an app's own form, whole: the method tabs the app allows (card, bank account, PayPal), the card
// fields of the processor the library's quote gives for the amount (swapped at the price line), PayPal's own button,
// the fallback to the processor's page when a script won't load, and the checkout the last press started, passed as
// `replaces` to the next. Nothing is started before a press on any tab: the app's start (around payments.startOnPage)
// runs at the press, and a press after a decline goes on the same chain of presses, which the library pays once.
//
// The app gives the words (each tab's label, button and note, a hint such as what a bank account saves) and the look
// (classNames over the library's defaults, the processors' frames styled from usePageTheme).
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useQuery } from 'convex/react'
import { ConvexError } from 'convex/values'
import { quote, type QuoteInputs } from '../core/fees.js'
import type { Method, Processor } from '../core/types.js'
import type { BankVerification } from '../core/savedMethods.js'
import type { OnPagePayment as OnPage, RetryStarted, StartedOnPage, StartedRedirect } from '../client/index.js'
import { Fallback, useReportBusy, type Load } from './embedded.js'
import { payerMessage } from './errors.js'
import { navigateTo, useHeld, useLatest, useOneAtATime } from './hooks.js'
import { PaypalCaptureButton } from './paypalButtons.js'
import { StripeOnPagePayment, StripeRetryPayment, WRONG_PROCESSOR, type RetryPaymentOutcome } from './stripe.js'
import type { Payer, StripeAppearance } from './stripeElements.js'
import type { CompleteReturnRef, QuoteInputsRef } from './types.js'
import { cn, ErrorNote } from './ui.js'
import { PaypalOnPagePayment, type PaypalFieldStyle } from './vault.js'

/**
 * What the page charges with a tab: the quote's total (what goes to start as `totalCents`, and to the server as `shown`),
 * the processor's fee on it (the gross-up when the payer covers it) and the processor whose fields it shows. A retry's is
 * the checkout's amount, with no fee.
 */
export interface OnPageQuote {
  totalCents: number
  feeCents: number
  processor: Processor
}

/** Words for a tab, or a function of its quote, so the amount the payer reads is the one the page charges. */
export type QuotedWords = ReactNode | ((q: OnPageQuote) => ReactNode)

/** One tab: its method and the app's words for it. */
export interface OnPagePaymentTab {
  method: Method
  label: ReactNode
  /**
   * The button's words, e.g. "Give $25", or a function of the tab's quote (`({ totalCents }) => \`Give \${dollars(totalCents)}\``),
   * fed from the same total the press sends as `shown`. PayPal's tab has PayPal's own button, so it is unused there.
   */
  submitLabel: string | ((q: OnPageQuote) => ReactNode)
  /** Said under the fields, e.g. "Charged every month until you cancel." */
  note?: string
  /** Shown in the tab under its label, e.g. "Save $0.53 with bank", or a function of the tab's quote (shown once the rates have come). */
  hint?: QuotedWords
}

/**
 * What the app's start is told at a press: the tab, the processor whose fields the page shows (the quote's for a card),
 * the total it showed, and the checkout the last press started. Pass processor and totalCents to startOnPage as `shown`
 * (the server refuses a price that isn't the one shown); `onPageStartArgs` from '@earthdance/payments' validates them.
 */
export interface OnPageStartArgs {
  method: Method
  processor: Processor
  totalCents: number
  replaces?: string
}

/** What the app's retry start returns: payments.retryOnSession's answer for Stripe, payments.retryWithPaypal's for PayPal (also from '@earthdance/payments'). */
export type { RetryStarted }

/** Classes added to the library's own (a class passed in is added, not swapped for a conflicting one). */
export interface OnPagePaymentClassNames {
  root?: string
  tabList?: string
  tab?: string
  selectedTab?: string
  hint?: string
  panel?: string
  fallback?: string
}

interface Shared {
  /** The tabs the app allows, in order. A tab whose processor has no key here isn't shown. */
  tabs: readonly OnPagePaymentTab[]
  /** The app's Stripe publishable key; without it there is no bank tab and cards go to PayPal. */
  stripePublishableKey?: string
  /** The PayPal REST app's client id; without it there is no PayPal tab and cards go to Stripe. */
  paypalClientId?: string
  /** The app's `completeReturn` (from payments.publicApi()): captures a PayPal payment. */
  completeReturn: CompleteReturnRef
  /** The tab shown, when the app keeps it (else the first allowed, then the payer's choice). */
  method?: Method
  onMethodChange?: (method: Method) => void
  /** Goes to the app's return page once paid. Default: a full page load. */
  navigate?: (url: string) => void
  /** Goes to the processor's own page (the fallback). Default: a full page load. */
  leave?: (url: string) => void
  disabled?: boolean
  /** Stripe's Appearance API (usePageTheme's stripe). */
  appearance?: StripeAppearance
  /** PayPal's card fields (usePageTheme's paypal). */
  paypalStyle?: PaypalFieldStyle
  /** PayPal's button style (https://developer.paypal.com/sdk/js/reference/#style), over a gold rectangle. */
  paypalButtonStyle?: Record<string, string | number>
  /**
   * The payer's name and email from the app's form (the same payer its start passes), not asked again: Stripe's fields
   * leave them out and Link's email box has the email; PayPal's card fields leave out the name, which the library puts on the order.
   */
  payer?: Payer
  /**
   * false hides Link (Stripe's saved-details wallet, with its bank payments on the card tab) on Stripe's forms. Default:
   * Link shows where Stripe offers it. The intents need nothing to match.
   */
  link?: boolean
  /**
   * True from a press until it settles (the app's start, then Stripe's confirm or PayPal's approval and capture), false
   * after: the app holds what would change the payment under it (the amount, the frequency) as the tabs are held. What
   * it changes anyway (the amount, the tab, the rates) shows once the press ends, so the fields being paid with stay.
   */
  onBusy?: (busy: boolean) => void
  classNames?: OnPagePaymentClassNames
}

/** A new payment: payments.startOnPage at the press. */
export interface NewOnPagePaymentProps extends Shared {
  retry?: undefined
  /** What is paid for, before a fee the payer covers; the fields show the quote's total. */
  amountCents: number
  coverFee?: boolean
  /**
   * The app's `quoteInputs` (from payments.publicApi()): the server's fee rates and card processors, so the page quotes
   * as payments.quote does from one copy of them. The fields show once they have come.
   */
  quoteInputs: QuoteInputsRef
  /** A schedule's first payment: the method is saved for the next ones. Switching keeps a typed Stripe card. */
  saveForLater?: boolean
  /** As the start's bankVerification for Stripe bank payments: microdeposits lets a payer type their account in. */
  bankVerification?: BankVerification
  /**
   * The app's action around payments.startOnPage, priced on the server with payments.quote for this method, passing the
   * processor and total the page showed as `shown`. Called only at a press, with the checkout the last press started as replaces.
   */
  start: (a: OnPageStartArgs) => Promise<StartedOnPage>
  /** The same payment as a redirect (payments.start), offered when a processor's script won't load or is slow. */
  startRedirect?: (a: OnPageStartArgs) => Promise<StartedRedirect>
}

/** Paying a declined off-session charge on the page (a bid's retry): the amount is the checkout's. */
export interface RetryOnPagePaymentProps extends Shared {
  retry: {
    amountCents: number
    /** card: payments.retryOnSession (Stripe's form takes a card or a bank account); paypal: payments.retryWithPaypal. Called at a press. */
    start: (a: { method: Method }) => Promise<RetryStarted>
    /** Stripe took it, or a bank payment is on its way. PayPal goes to the order's return page instead. */
    onPaid: (outcome: RetryPaymentOutcome) => void
    /** Where Stripe sends the payer back should a method need a redirect, or when it can't be told whether they paid (default: this page, loaded again). */
    returnUrl?: string
  }
}

export type OnPagePaymentProps = NewOnPagePaymentProps | RetryOnPagePaymentProps

/** Said on the card tab when the server gives a card to a processor whose key the page wasn't given (stripePublishableKey / paypalClientId). */
export const NO_CARD_HERE = 'A card can’t be taken on this page just now. Choose another way to pay.'

/** The tabs this page can show: a processor needs its key, and a retry's card tab is Stripe's form, bank accounts included. */
function allowedTabs(p: OnPagePaymentProps): OnPagePaymentTab[] {
  const stripe = !!p.stripePublishableKey
  const paypal = !!p.paypalClientId
  return p.tabs.filter((t) => {
    if (t.method === 'paypal') return paypal
    if (t.method === 'ach') return stripe && !p.retry
    return stripe || (paypal && !p.retry)
  })
}

/**
 * The card processor for the amount, as payments.quote gives it from the server's inputs (never narrowed to the keys the
 * page has, or the page would show fields the server refuses); an amount that isn't one yet keeps the last answer.
 */
function useCardProcessor(p: OnPagePaymentProps, inputs: QuoteInputs | null): Processor {
  const cardProcessors = inputs?.cardProcessors ?? []
  let now: Processor | null = null
  if (!p.retry && inputs && cardProcessors.length && Number.isInteger(p.amountCents) && p.amountCents > 0) {
    try {
      now = quote({ amountCents: p.amountCents, method: 'card', coverFee: !!p.coverFee }, inputs.fees, { cardProcessors }).processor
    } catch {
      now = null
    }
  }
  const [last, setLast] = useState<Processor>(now ?? cardProcessors[0] ?? 'stripe')
  if (now && now !== last) setLast(now)
  return p.retry ? 'stripe' : (now ?? last)
}

/** What the payer is charged with this method: the quote's total and fee (an amount that isn't one yet is itself, with no fee). */
function quoteFor(p: NewOnPagePaymentProps, inputs: QuoteInputs, method: Method, processor: Processor): OnPageQuote {
  try {
    const q = quote({ amountCents: p.amountCents, method, coverFee: !!p.coverFee }, inputs.fees, { cardProcessors: [processor] })
    return { totalCents: q.totalCents, feeCents: q.feeCents, processor }
  } catch {
    return { totalCents: p.amountCents, feeCents: 0, processor }
  }
}

/** A tab's quote, once there is one: a new payment's from the server's rates, a retry's the checkout's amount. */
function tabQuote(p: OnPagePaymentProps, inputs: QuoteInputs | null, method: Method, processor: Processor): OnPageQuote | null {
  if (p.retry) return { totalCents: p.retry.amountCents, feeCents: 0, processor }
  return inputs ? quoteFor(p, inputs, method, processor) : null
}

/** The app's words for a tab, called with its quote when they are a function of it (nothing until there is a quote). */
const wordsFor = (w: QuotedWords, q: OnPageQuote | null): ReactNode => (typeof w === 'function' ? (q ? w(q) : null) : w)

/** Which of the panel's forms shows (the React key it has), so what a form reported is read only while that form shows. */
const formOf = (method: Method, processor: Processor) => (method === 'paypal' ? 'paypal-button' : processor === 'paypal' ? 'paypal-card' : 'stripe')

/** How the form showing last said it loads. */
type Reported = { form: string; load: Load }

const TAB = 'flex flex-1 flex-col items-center gap-0.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50'

/**
 * The payment step of the app's own form: tabs for the methods it allows, each started only at its press. A card goes
 * to the processor the quote gives for the amount (its fields swap at the price line, clearing a half-typed card),
 * a bank account to Stripe, PayPal to PayPal's own button. A decline is said, and the next press passes the checkout
 * the last one started as `replaces`. If a script won't load, the payer is offered the processor's page (startRedirect).
 */
export function OnPagePayment(props: OnPagePaymentProps) {
  return props.retry ? <Picker props={props} inputs={null} /> : <NewPicker props={props} />
}

/** A new payment quotes with the server's inputs, fetched once and followed as they change. */
function NewPicker({ props }: { props: NewOnPagePaymentProps }) {
  const inputs = useQuery(props.quoteInputs, {})
  return <Picker props={props} inputs={inputs ?? null} />
}

function Picker({ props: now, inputs: inputsNow }: { props: OnPagePaymentProps; inputs: QuoteInputs | null }) {
  // The form whose press is under way. Its own, not whichever form shows: a payment in flight stays one.
  const [pressed, setPressed] = useState<string | null>(null)
  const busy = pressed !== null
  // A press keeps the payment it was made for: a new amount, tab or processor would take its form away mid-payment.
  const held = useHeld({ props: now, inputs: inputsNow }, busy)
  const { inputs } = held
  const props: OnPagePaymentProps = { ...held.props, disabled: now.disabled, navigate: now.navigate }
  const { classNames: c = {}, onMethodChange } = props
  const tabs = allowedTabs(props)
  const [chosen, setChosen] = useState<Method | undefined>(props.method)
  const wanted = props.method ?? chosen
  const tab = tabs.find((t) => t.method === wanted) ?? tabs[0]
  const cardProcessor = useCardProcessor(props, inputs)
  const lastRef = useRef<string | undefined>(undefined)
  const [reported, setReported] = useState<Reported | null>(null)
  const processorOf = (m: Method): Processor => (m === 'card' ? (props.retry ? 'stripe' : cardProcessor) : m === 'ach' ? 'stripe' : 'paypal')
  const form = tab ? formOf(tab.method, processorOf(tab.method)) : null
  // A form that never reported (a note in its place, a form not shown yet) is loading and idle, whatever the last one said.
  const load = reported?.form === form ? reported.load : 'loading'
  useReportBusy(busy, now.onBusy)
  // Taken off the page during a press, the picker has no state left to tell its end with: the form's word goes straight on.
  const gone = useRef(false)
  const onBusy = useLatest(now.onBusy)
  useLayoutEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
    }
  }, [])
  if (!tab || !form) return null
  const method = tab.method
  const processor = processorOf(method)
  const report = {
    onLoad: (l: Load) => setReported({ form, load: l }),
    onBusy: (b: boolean) => {
      setPressed((p) => (b ? form : p === form ? null : p))
      if (gone.current) onBusy.current?.(b)
    },
  }
  const quoted = tabQuote(props, inputs, method, processor)
  const choose = (m: Method) => {
    setChosen(m)
    onMethodChange?.(m)
  }

  return (
    <div className={cn('flex flex-col gap-3', c.root)}>
      {tabs.length > 1 && (
        <div role="tablist" className={cn('flex gap-1 rounded-lg bg-muted p-1', c.tabList)}>
          {tabs.map((t) => {
            const selected = t.method === method
            return (
              <button
                key={t.method}
                type="button"
                role="tab"
                aria-selected={selected}
                disabled={props.disabled || busy}
                className={cn(TAB, selected ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground', c.tab, selected && c.selectedTab)}
                onClick={() => choose(t.method)}
              >
                <span>{t.label}</span>
                <Hint words={t.hint} quote={t.hint === undefined ? null : tabQuote(props, inputs, t.method, processorOf(t.method))} className={c.hint} />
              </button>
            )
          })}
        </div>
      )}
      <div role={tabs.length > 1 ? 'tabpanel' : undefined} className={c.panel}>
        {props.retry ? (
          <RetryPanel p={props} tab={tab} label={wordsFor(tab.submitLabel, quoted)} {...report} />
        ) : inputs ? (
          <NewPanel p={props} inputs={inputs} tab={tab} label={wordsFor(tab.submitLabel, quoted)} processor={processor} lastRef={lastRef} {...report} />
        ) : (
          <p className="text-sm text-muted-foreground">Loading…</p>
        )}
      </div>
      {!props.retry && inputs && props.startRedirect && (load === 'slow' || load === 'failed') && (
        <RedirectFallback p={props} inputs={inputs} method={method} processor={processor} lastRef={lastRef} load={load} className={c.fallback} />
      )}
    </div>
  )
}

/** A tab's hint, in the app's words or from its quote; nothing when there are none (yet). */
function Hint({ words, quote: q, className }: { words: QuotedWords | undefined; quote: OnPageQuote | null; className?: string }) {
  const shown = words === undefined ? null : wordsFor(words, q)
  if (shown === null || shown === undefined || shown === false || shown === '') return null
  return <span className={cn('text-xs font-normal text-muted-foreground', className)}>{shown}</span>
}

/** What each panel tells the picker: how its form loads, and whether a press is under way (the tabs wait for it). */
interface Report {
  onLoad: (l: Load) => void
  onBusy: (busy: boolean) => void
}

function NewPanel({
  p,
  inputs,
  tab,
  label,
  processor,
  lastRef,
  onLoad,
  onBusy,
}: {
  p: NewOnPagePaymentProps
  inputs: QuoteInputs
  tab: OnPagePaymentTab
  label: ReactNode
  processor: Processor
  lastRef: RefObject<string | undefined>
} & Report) {
  const latest = useLatest(p.start)
  const { method } = tab
  const { totalCents } = quoteFor(p, inputs, method, processor)
  const start = async (): Promise<OnPage> => {
    const started = await latest.current({ method, processor, totalCents, replaces: lastRef.current })
    lastRef.current = started.checkoutId
    return started.onPage
  }
  if (method === 'paypal' && p.paypalClientId) {
    const order = async () => {
      const onPage = await start()
      if (onPage.processor !== 'paypal' || onPage.clientId !== p.paypalClientId) throw new ConvexError(WRONG_PROCESSOR)
      return onPage
    }
    return <PaypalCaptureButton key="paypal-button" clientId={p.paypalClientId} order={order} {...buttonProps(p, tab)} onLoad={onLoad} onBusy={onBusy} />
  }
  if (method === 'card' && !(processor === 'paypal' ? p.paypalClientId : p.stripePublishableKey)) return <NoCardHere processor={processor} />
  if (processor === 'paypal' && p.paypalClientId) {
    return (
      <PaypalOnPagePayment
        key="paypal-card"
        clientId={p.paypalClientId}
        start={start}
        completeReturn={p.completeReturn}
        submitLabel={label}
        note={tab.note}
        navigate={p.navigate}
        disabled={p.disabled}
        payer={p.payer}
        style={p.paypalStyle}
        onLoad={onLoad}
        onBusy={onBusy}
      />
    )
  }
  if (!p.stripePublishableKey) return null
  return (
    <StripeOnPagePayment
      key="stripe"
      publishableKey={p.stripePublishableKey}
      amountCents={totalCents}
      methods={[method === 'ach' ? 'ach' : 'card']}
      saveForLater={p.saveForLater}
      bankVerification={p.bankVerification}
      payer={p.payer}
      start={start}
      submitLabel={label}
      note={tab.note}
      navigate={p.navigate}
      disabled={p.disabled}
      appearance={p.appearance}
      link={p.link}
      onLoad={onLoad}
      onBusy={onBusy}
    />
  )
}

function NoCardHere({ processor }: { processor: Processor }) {
  useEffect(() => console.error(`payments: the server gives this card to ${processor}, but OnPagePayment has no ${processor === 'paypal' ? 'paypalClientId' : 'stripePublishableKey'}.`), [processor])
  return <ErrorNote error={NO_CARD_HERE} />
}

function RetryPanel({ p, tab, label, onLoad, onBusy }: { p: RetryOnPagePaymentProps; tab: OnPagePaymentTab; label: ReactNode } & Report) {
  const latest = useLatest(p.retry.start)
  if (tab.method === 'paypal' && p.paypalClientId) {
    const clientId = p.paypalClientId
    const order = async () => {
      const started = await latest.current({ method: 'paypal' })
      if (!('embedded' in started) || started.embedded.clientId !== clientId) throw new ConvexError(WRONG_PROCESSOR)
      return started.embedded
    }
    return <PaypalCaptureButton key="paypal-button" clientId={clientId} order={order} {...buttonProps(p, tab)} onLoad={onLoad} onBusy={onBusy} />
  }
  if (!p.stripePublishableKey) return null
  const createPayment = async () => {
    const started = await latest.current({ method: tab.method })
    if (!('clientSecret' in started)) throw new ConvexError(WRONG_PROCESSOR)
    return started.clientSecret
  }
  return (
    <StripeRetryPayment
      key="stripe"
      publishableKey={p.stripePublishableKey}
      amountCents={p.retry.amountCents}
      createPayment={createPayment}
      onPaid={p.retry.onPaid}
      submitLabel={label}
      note={tab.note}
      disabled={p.disabled}
      payer={p.payer}
      appearance={p.appearance}
      link={p.link}
      returnUrl={p.retry.returnUrl}
      navigate={p.navigate}
      onLoad={onLoad}
      onBusy={onBusy}
    />
  )
}

const buttonProps = (p: OnPagePaymentProps, tab: OnPagePaymentTab) => ({
  completeReturn: p.completeReturn,
  paypalOnly: true,
  navigate: p.navigate,
  disabled: p.disabled,
  style: p.paypalButtonStyle,
  note: tab.note,
})

/** The fallback that starts the same payment as a redirect (the app's startRedirect) and goes to the processor's page. */
function RedirectFallback({
  p,
  inputs,
  method,
  processor,
  lastRef,
  load,
  className,
}: {
  p: NewOnPagePaymentProps
  inputs: QuoteInputs
  method: Method
  processor: Processor
  lastRef: RefObject<string | undefined>
  load: Load
  className?: string
}) {
  const { busy, run } = useOneAtATime()
  const [error, setError] = useState<string | null>(null)
  const redirect = () =>
    run(async () => {
      if (!p.startRedirect) return
      setError(null)
      try {
        const started = await p.startRedirect({ method, processor, totalCents: quoteFor(p, inputs, method, processor).totalCents, replaces: lastRef.current })
        lastRef.current = started.checkoutId
        navigateTo(p.leave, started.redirectUrl)
      } catch (err) {
        setError(payerMessage(err, 'The payment couldn’t be started. Please try again.'))
      }
    })
  return <Fallback load={load} processor={processor} onFallback={() => void redirect()} disabled={busy || p.disabled} error={error} className={className} />
}
