// PayPal's button on the app's page, written once for its three uses: paying an order made before the page showed
// (PaypalButtons, an embedded checkout), paying an order made at the press (OnPagePayment's PayPal tab, new or a
// retry), and saving a PayPal account to charge later (PaypalSaveButton). PaypalButton loads the script, renders the
// button again when what it is for changes, closes it on unmount, refuses a press while disabled, says the app's error
// in its words and PayPal's own in plain ones. PaypalCaptureButton adds the capture and its rule (captureOutcome);
// vault.tsx's PaypalSaveButton the setup token and the save.
import { useAction } from 'convex/react'
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'
import type { EmbeddedPayment } from '../client/index.js'
import { Fallback, loadScript, paypalSdkUrl, useReportLoad, useReportPress, useSlow, type Load } from './embedded.js'
import { payerMessage } from './errors.js'
import { navigateTo, useLatest } from './hooks.js'
import type { CompleteReturnRef } from './types.js'
import { cn, ErrorNote } from './ui.js'

/** Said when PayPal declined what the payer chose; the button stays, and its next press tries again. */
export const PAYPAL_DECLINED_NOTE = 'PayPal couldn’t take that payment. Try again, or choose another way to pay.'

export type PaypalButtonStyle = Record<string, string | number>

// The parts of PayPal's SDK the button uses (JS SDK v5, the buttons component), for an order or a vault setup token.
type Approval = { orderID?: string; vaultSetupToken?: string }
type ApproveActions = { restart?: () => Promise<void> }
interface Rendered {
  render(el: HTMLElement): Promise<void>
  close?(): Promise<void>
}
export interface PaypalButtonsSdk {
  FUNDING?: { PAYPAL?: string }
  Buttons(o: {
    fundingSource?: string
    style: PaypalButtonStyle
    createOrder?: () => Promise<string>
    createVaultSetupToken?: () => Promise<string>
    onApprove: (data: Approval, actions?: ApproveActions) => Promise<void>
    onCancel: () => void
    onError: (err: unknown) => void
  }): Rendered
}

/** The words of one use: a refused start without words of its own, PayPal's own error, and a script that didn't load. */
export interface ButtonWords {
  startFailed: string
  problem: string
  failed: string
}

const PAYING: ButtonWords = {
  startFailed: 'The payment couldn’t be started. Please try again.',
  problem: 'PayPal had a problem just now. Try again, or choose another way to pay.',
  failed: 'PayPal didn’t load. Reload the page, or use another way to pay.',
}

/** A press refused by the page itself (disabled, or already paid), not by the app or PayPal: nothing is said for it. */
const NOT_NOW = 'This payment can’t be started now.'

interface PaypalButtonProps {
  /** The button is rendered again when this changes (the client id, a fixed order, the style), and only then. */
  renderKey: string
  /** Loads PayPal's script and gives its global: window.paypal to pay, the vault's namespace to save. */
  sdk: () => Promise<PaypalButtonsSdk | undefined>
  /** What a press makes: an order to pay, or a vault setup token to save (PayPal names its callback after it). */
  makes: 'order' | 'setupToken'
  /** Makes it at the press, returning its id; a throw is said in the app's words. */
  create: () => Promise<string>
  /** PayPal approved the order or setup token with this id; `say` puts a note under the button. */
  approve: (id: string, actions: ApproveActions, say: (note: string) => void) => Promise<void>
  /** A press is refused while this says so (as while disabled), e.g. once paid. */
  refused?: () => boolean
  /** True from a press the page let through (its create) until it ends: create threw, PayPal's window closed or erred, or approve settled. */
  onPress?: (pressing: boolean) => void
  /** Only PayPal's own button, not its "Debit or Credit Card" as well. */
  paypalOnly: boolean
  style: PaypalButtonStyle
  words: ButtonWords
  disabled?: boolean
  note?: string
  onLoad?: (load: Load) => void
  className?: string
  /** Under the button, e.g. the fallback. */
  children?: ReactNode
}

/**
 * PayPal's button for one use. The callbacks it is given are read when PayPal calls them, so a fresh closure on every
 * render never renders the button again (which would lose a press under way); only a new `renderKey` does, from a fresh start.
 */
export function PaypalButton(a: PaypalButtonProps) {
  return <RenderedButton key={a.renderKey} {...a} />
}

function RenderedButton(a: PaypalButtonProps) {
  const box = useRef<HTMLDivElement>(null)
  const [load, setLoad] = useState<Load>('loading')
  const [error, setError] = useState<string | null>(null)
  useSlow(load, setLoad)
  useReportLoad(load, a.onLoad)
  const latest = useLatest(a)

  useEffect(() => {
    let live = true
    let rendered: Rendered | null = null
    const say = (note: string | null) => {
      if (live) setError(note)
    }
    const { sdk, makes, paypalOnly, style } = latest.current
    const { create, close, ...handlers } = pressCallbacks(latest, say)
    sdk().then(
      (paypal) => {
        if (!live || !box.current) return
        if (!paypal) return setLoad('failed')
        rendered = paypal.Buttons({
          ...(paypalOnly ? { fundingSource: paypal.FUNDING?.PAYPAL ?? 'paypal' } : {}),
          style,
          ...(makes === 'order' ? { createOrder: create } : { createVaultSetupToken: create }),
          ...handlers,
        })
        rendered.render(box.current).then(
          () => live && setLoad('ready'),
          () => live && setLoad('failed'),
        )
      },
      () => live && setLoad('failed'),
    )
    return () => {
      live = false
      close()
      void rendered?.close?.().catch(() => {})
    }
  }, [latest])

  return (
    <div className={cn('flex flex-col gap-2', a.disabled && 'pointer-events-none opacity-50', a.className)} aria-disabled={a.disabled || undefined}>
      {load !== 'ready' && load !== 'failed' && <p className="text-sm text-muted-foreground">Loading PayPal…</p>}
      {load === 'failed' && <ErrorNote error={a.words.failed} />}
      <div ref={box} />
      {a.note && <p className="text-xs text-muted-foreground">{a.note}</p>}
      <ErrorNote error={error} />
      {a.children}
    </div>
  )
}

/**
 * The callbacks PayPal's button calls for one rendering, read from the latest props when called, and what a press leaves
 * for the next callback: why its start threw, and whether PayPal is restarting after a decline. `say` sets the note under
 * the button. `close` ends a press the button is taken away in, as PayPal then calls nothing back.
 */
function pressCallbacks(latest: RefObject<PaypalButtonProps>, say: (note: string | null) => void) {
  // Why this press's start threw, if it did: refused by the page (nothing is said, the button shows it), or the app's
  // own error in its words, which PayPal then reports to onError as if it were its own.
  let pressFailed: { refused: true } | { said: string } | null = null
  // Set while PayPal restarts after a decline: its restart may ask for the order again, and the note under the button stays.
  let restarting = false
  let pressed = false
  let closed = false
  const pressing = (now: boolean) => {
    if (closed) return
    pressed = now
    latest.current.onPress?.(now)
  }
  const close = () => {
    if (pressed) pressing(false)
    closed = true
  }
  const create = async () => {
    pressFailed = null
    if (latest.current.disabled || latest.current.refused?.()) {
      pressFailed = { refused: true }
      throw new Error(NOT_NOW)
    }
    if (!restarting) say(null)
    restarting = false
    pressing(true)
    try {
      return await latest.current.create()
    } catch (err) {
      pressFailed = { said: payerMessage(err, latest.current.words.startFailed) }
      say(pressFailed.said)
      pressing(false)
      throw err
    }
  }
  const { makes } = latest.current
  const onApprove = async (data: Approval, actions?: ApproveActions) => {
    say(null)
    restarting = false
    const restart = actions?.restart
    const restartKeepingNote = restart
      ? () => {
          restarting = true
          return restart().finally(() => (restarting = false))
        }
      : undefined
    pressing(true)
    try {
      await latest.current.approve((makes === 'order' ? data.orderID : data.vaultSetupToken) ?? '', { restart: restartKeepingNote }, say)
    } finally {
      pressing(false)
    }
  }
  const onCancel = () => {
    restarting = false
    say(null)
    pressing(false)
  }
  const onError = (err: unknown) => {
    restarting = false
    // A press the page refused (one under way already) leaves that one's press as it is.
    if (!(pressFailed && 'refused' in pressFailed)) pressing(false)
    if (!pressFailed) {
      console.warn('payments: PayPal’s button:', err)
      say(latest.current.words.problem)
    } else if ('said' in pressFailed) say(pressFailed.said)
  }
  return { create, onApprove, onCancel, onError, close }
}

export type Capture = (a: { processor: 'paypal'; token: string }) => Promise<{ status: string; declined?: true; reordered?: true } | null>

/**
 * How a capture after PayPal's approval came out, for every PayPal payment on the page (the buttons and the card fields).
 * declined: PayPal declined what the payer chose, so they may try again here. reordered: declined too, and the checkout
 * has a new order, which the app's start gives at the next press: this one can't be paid any more. failed: the checkout failed (an order made at
 * the press is simply made again at the next one). unknown_or_paid: paid, an error or no answer, for the order's return
 * page, which asks the server how it stands: a capture whose answer was lost may well have taken the money, and a payer
 * told it failed would pay again.
 */
export type CaptureOutcome = 'declined' | 'reordered' | 'failed' | 'unknown_or_paid'

export async function captureOutcome(capture: Capture, orderId: string): Promise<CaptureOutcome> {
  let r: Awaited<ReturnType<Capture>> = null
  try {
    r = await capture({ processor: 'paypal', token: orderId })
  } catch {
    return 'unknown_or_paid'
  }
  if (r?.declined) return r.reordered ? 'reordered' : 'declined'
  return r?.status === 'failed' ? 'failed' : 'unknown_or_paid'
}

/** Said under PayPal's button while the payment it approved is being captured; a press then starts nothing. */
const PAYPAL_PAYING_NOTE = 'Paying…'

/** An order to pay and the return page it ends on. */
export type PaypalOrder = { orderId: string; returnUrl: string }

/**
 * PayPal's button paying an order, captured with the app's completeReturn on approval. The order is either made before
 * the page showed (an embedded checkout) or made at each press by the app's start. A decline is said and the payer stays:
 * a made order is restarted by PayPal on the same order (where PayPal can't, when the checkout moved to a new order, as a
 * retry's does, and when it failed, the payer goes to the return page, which lets them start again); an order made at the press is simply made again at the
 * next press, so a failed checkout is said like a decline. Once paid, or gone to the return page to find out, no press
 * starts another payment.
 */
export function PaypalCaptureButton(a: {
  clientId: string
  order: PaypalOrder | (() => Promise<PaypalOrder>)
  completeReturn: CompleteReturnRef
  /** Only PayPal's own button (an order made at the press, or one whose payment_source is PayPal), not its card button too. */
  paypalOnly: boolean
  navigate?: (url: string) => void
  disabled?: boolean
  style?: PaypalButtonStyle
  note?: string
  onLoad?: (load: Load) => void
  /** True from a press (the order made, PayPal's window, the capture) until it ends (OnPagePayment holds its tabs then). */
  onBusy?: (busy: boolean) => void
  onFallback?: () => void
  className?: string
}) {
  const capture = useAction(a.completeReturn)
  const [load, setLoad] = useState<Load>('loading')
  const done = useRef(false)
  // A ref as well as state: a press between the approval and the capture's answer must start nothing.
  const capturing = useRef(false)
  const [paying, setPaying] = useState(false)
  const [pressing, setPressing] = useState(false)
  const inFlight = useRef<Promise<CaptureOutcome> | null>(null)
  useReportPress(pressing || paying, a.onBusy, inFlight)
  const busy = (now: boolean) => {
    capturing.current = now
    setPaying(now)
  }
  const pressed = useRef<PaypalOrder | null>(null)
  const made = typeof a.order === 'function' ? null : a.order
  const { order, clientId } = a
  const onLoad = (l: Load) => {
    setLoad(l)
    a.onLoad?.(l)
  }

  return (
    <PaypalButton
      renderKey={JSON.stringify({ clientId, made, style: a.style ?? {}, only: a.paypalOnly })}
      sdk={async () => {
        await loadScript(paypalSdkUrl(clientId), 'paypal')
        return (window as unknown as { paypal?: PaypalButtonsSdk }).paypal
      }}
      makes="order"
      create={async () => {
        pressed.current = typeof order === 'function' ? await order() : order
        return pressed.current.orderId
      }}
      approve={async (orderId, actions, say) => {
        const paid = made ?? pressed.current
        busy(true)
        inFlight.current = captureOutcome(capture, orderId)
        const outcome = await inFlight.current
        inFlight.current = null
        busy(false)
        if (outcome !== 'unknown_or_paid') {
          if (!made) return say(PAYPAL_DECLINED_NOTE)
          if (outcome === 'declined' && actions.restart) {
            say(PAYPAL_DECLINED_NOTE)
            return await actions.restart()
          }
        }
        done.current = true
        if (paid) navigateTo(a.navigate, paid.returnUrl)
      }}
      refused={() => done.current || capturing.current}
      onPress={setPressing}
      paypalOnly={a.paypalOnly}
      style={{ layout: 'vertical', shape: 'rect', color: 'gold', label: 'paypal', ...a.style }}
      words={PAYING}
      disabled={a.disabled}
      note={paying ? PAYPAL_PAYING_NOTE : a.note}
      onLoad={onLoad}
      className={a.className}
    >
      <Fallback load={load} processor="paypal" onFallback={a.onFallback} />
    </PaypalButton>
  )
}

type PaypalPayment = Extract<EmbeddedPayment, { processor: 'paypal' }>

export interface PaypalButtonsProps {
  payment: PaypalPayment
  /** The app's `completeReturn` (from payments.publicApi()): captures the payment when the buyer approves. */
  completeReturn: CompleteReturnRef
  /** Starts the same payment as a redirect and sends the buyer there; offered if PayPal's script doesn't load. */
  onFallback?: () => void
  /** Goes to the return page once paid. Default: a full page load (the app's return page asks again). */
  navigate?: (url: string) => void
  className?: string
}

/**
 * PayPal's buttons for an embedded PayPal checkout: the PayPal button and "Debit or Credit Card"
 * (which opens PayPal's card form in the page). On approval the payment is captured at once; if
 * PayPal declines the card, the buyer is told and the buttons let them choose again. Then the buyer
 * goes to the return page with PayPal's token, which shows the outcome as after a redirect.
 */
export function PaypalButtons({ payment, completeReturn, onFallback, navigate, className }: PaypalButtonsProps) {
  const { orderId, clientId, returnUrl, only } = payment
  return (
    <PaypalCaptureButton
      key={orderId}
      clientId={clientId}
      order={{ orderId, returnUrl }}
      // An order that saves a PayPal account for a schedule names its payment_source: only PayPal's own button can pay it.
      paypalOnly={only === 'paypal'}
      completeReturn={completeReturn}
      navigate={navigate}
      onFallback={onFallback}
      className={className}
    />
  )
}
