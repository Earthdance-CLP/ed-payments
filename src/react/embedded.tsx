// The payment itself on the app's own page, instead of sending the buyer to PayPal's or Stripe's:
// PayPal's buttons (its JS SDK) and Stripe's embedded Checkout (Stripe.js). Both pay a checkout the
// app started with `payments.start(ctx, { ..., ui: 'embedded' })`, whose `embedded` is passed here,
// and both end on the app's return page, as a redirect would. The processors' scripts are loaded from
// their own sites, as both require. If a script doesn't load (an ad blocker, a bad connection), the
// buyer is offered `onFallback`: the app starts the same payment as a redirect.
import { type RefObject, useEffect, useRef, useState } from 'react'
import type { EmbeddedPayment } from '../client/index.js'
import type { Processor } from '../core/types.js'
import { useLatest } from './hooks.js'
import { Button, cn, ErrorNote } from './ui.js'

type StripePayment = Extract<EmbeddedPayment, { processor: 'stripe' }>

/** Stripe.js for the API version the library calls (2026-10-28.endive); Stripe versions its script by name. */
export const STRIPE_JS = 'https://js.stripe.com/endive/stripe.js'
/** How long a processor's script may take before the buyer is offered the redirect. */
const SLOW_MS = 8000
/**
 * How long a script or Stripe's embedded Checkout may take before it is given up as failed, so one
 * that never answers can't hold up the next (a reload isn't needed to try again).
 */
export const GIVE_UP_MS = 30_000

/** PayPal's JS SDK for one REST app: buttons only, card and PayPal, no Venmo or Pay Later. */
export function paypalSdkUrl(clientId: string): string {
  return `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(clientId)}&currency=USD&intent=capture&components=buttons&disable-funding=venmo,paylater`
}

const loading = new Map<string, Promise<void>>()

/** @internal For tests: forget every script loaded so far, and the embedded Checkout. */
export function forgetScripts() {
  loading.clear()
  lastStripePage = Promise.resolve(null)
}

/**
 * Loads a script once per address (every mount shares it); resolves once it has run and set `global`
 * on window. A failed load, one with no answer after GIVE_UP_MS, or one that ran without setting
 * `global` (a blocker that stubs the script out) is forgotten, so a later mount tries again.
 */
export function loadScript(src: string, global: string, attributes: Record<string, string> = {}): Promise<void> {
  const known = loading.get(src)
  if (known) return known
  const p = new Promise<void>((resolve, reject) => {
    const el = document.createElement('script')
    for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value)
    const fail = (why = `Couldn’t load ${new URL(src).host}.`) => {
      clearTimeout(timer)
      el.remove()
      reject(new Error(why))
    }
    const timer = setTimeout(fail, GIVE_UP_MS)
    el.src = src
    el.async = true
    el.addEventListener('load', () => {
      if (!(global in window)) return fail(`${new URL(src).host} loaded without ${global}.`)
      clearTimeout(timer)
      resolve()
    })
    el.addEventListener('error', () => fail())
    document.head.appendChild(el)
  })
  loading.set(src, p)
  // Here, not in `fail`: a script can fail while it is being added, before `p` is kept.
  p.catch(() => {
    if (loading.get(src) === p) loading.delete(src)
  })
  return p
}

// The few parts of the processors' browser objects used here.
interface StripeEmbeddedPage {
  mount(el: HTMLElement): void
  destroy?(): void
}
interface StripeJs {
  createEmbeddedCheckoutPage(o: { fetchClientSecret: () => Promise<string> }): Promise<StripeEmbeddedPage>
}
const stripeGlobal = () => (window as unknown as { Stripe?: (publishableKey: string) => StripeJs }).Stripe

/** The page's embedded Checkout, made or being made (null: none). */
let lastStripePage: Promise<StripeEmbeddedPage | null> = Promise.resolve(null)
const destroyed = new WeakSet<StripeEmbeddedPage>()

/** Destroys an embedded Checkout once; Stripe may throw for a second destroy. */
function destroyPage(page: StripeEmbeddedPage | null) {
  if (!page || destroyed.has(page)) return
  destroyed.add(page)
  try {
    page.destroy?.()
  } catch {
    // Already gone.
  }
}

export type Load = 'loading' | 'slow' | 'ready' | 'failed'

const SITE: Record<Processor, string> = { stripe: 'Stripe’s site', paypal: 'PayPal’s site' }

/**
 * "Having trouble?" with the processor's own page, shown when its script is slow or failed: the one fallback of every
 * form on the page (the embedded ones, OnPagePayment's). `error` is what the press got back, when the caller starts the redirect itself.
 */
export function Fallback(a: { load: Load; processor: Processor; onFallback?: () => void; disabled?: boolean; error?: string | null; className?: string }) {
  if (!a.onFallback || (a.load !== 'slow' && a.load !== 'failed')) return null
  return (
    <div className={cn('flex flex-col gap-1', a.className)}>
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        {a.load === 'failed' ? 'The payment form didn’t load.' : 'Having trouble?'}
        <Button variant="outline" disabled={a.disabled} onClick={a.onFallback}>
          Pay on {SITE[a.processor]} instead
        </Button>
      </p>
      <ErrorNote error={a.error} />
    </div>
  )
}

/** Tells the app how a processor's form is loading (onLoad), e.g. so it can offer the processor's own page when it fails. */
export function useReportLoad(load: Load, onLoad: ((load: Load) => void) | undefined) {
  const latest = useLatest(onLoad)
  useEffect(() => {
    latest.current?.(load)
  }, [load, latest])
}

/** Tells the app (OnPagePayment) whether a press is under way on a form, so it can hold what would change the form under it. */
export function useReportBusy(busy: boolean, onBusy: ((busy: boolean) => void) | undefined) {
  const latest = useLatest(onBusy)
  useEffect(() => {
    latest.current?.(busy)
  }, [busy, latest])
}

/**
 * useReportBusy for the form that has the press. A form taken off the page during a press reports false itself, as its
 * state no longer can: at once when nothing is in flight (PayPal's window closed with its button), else when `inFlight`
 * (the payment being confirmed or captured) has settled, so the app never hears that a payment under way is over.
 */
export function useReportPress(busy: boolean, onBusy: ((busy: boolean) => void) | undefined, inFlight: RefObject<Promise<unknown> | null>) {
  useReportBusy(busy, onBusy)
  const latest = useLatest(onBusy)
  const told = useRef(false)
  useEffect(() => {
    told.current = busy
  }, [busy])
  useEffect(
    () => () => {
      if (!told.current) return
      const over = () => latest.current?.(false)
      if (inFlight.current) void inFlight.current.then(over, over)
      else over()
    },
    [latest, inFlight],
  )
}

/** Marks the load slow after SLOW_MS unless it settled first, or while `waiting` (nothing is being loaded yet). */
export function useSlow(load: Load, setLoad: (l: Load) => void, waiting = false) {
  useEffect(() => {
    if (load !== 'loading' || waiting) return undefined
    const t = setTimeout(() => setLoad('slow'), SLOW_MS)
    return () => clearTimeout(t)
  }, [load, setLoad, waiting])
}

export interface StripeEmbeddedCheckoutProps {
  payment: StripePayment
  /** The app's Stripe publishable key (pk_test_… / pk_live_…), the same account as its secret key. */
  publishableKey: string
  /** Starts the same payment as a redirect and sends the buyer there; offered if Stripe.js doesn't load. */
  onFallback?: () => void
  className?: string
}

/**
 * Stripe's embedded Checkout for an embedded Stripe checkout (a card or a bank account, whichever the
 * checkout was started for). Stripe sends the buyer to the return page when they have paid.
 */
export function StripeEmbeddedCheckout({ payment, publishableKey, onFallback, className }: StripeEmbeddedCheckoutProps) {
  const box = useRef<HTMLDivElement>(null)
  const [load, setLoad] = useState<Load>('loading')
  useSlow(load, setLoad)
  // A test key with a live session (or the other way round) can't work; say so instead of a blank box.
  const mismatch = publishableKey.startsWith('pk_live_') !== payment.clientSecret.startsWith('cs_live_')

  const { clientSecret } = payment
  useEffect(() => {
    if (mismatch) return undefined
    let live = true
    // Stripe allows one embedded Checkout per page and refuses a second while one exists, so each
    // waits for the one before it to be made and destroys it first (StrictMode mounts twice at once).
    const making = lastStripePage.then(async (before) => {
      destroyPage(before)
      await loadScript(STRIPE_JS, 'Stripe')
      const make = stripeGlobal()
      if (!make) throw new Error('Stripe.js loaded without Stripe.')
      if (!live) return null
      return await make(publishableKey).createEmbeddedCheckoutPage({ fetchClientSecret: () => Promise.resolve(clientSecret) })
    })
    // Given up after GIVE_UP_MS, so a Stripe.js that never answers doesn't hold up the next one; a
    // page that turns up after that is destroyed at once, leaving the page free for another.
    const made = new Promise<StripeEmbeddedPage | null>((resolve, reject) => {
      let gaveUp = false
      const timer = setTimeout(() => {
        gaveUp = true
        reject(new Error(`Stripe’s embedded Checkout didn’t answer in ${GIVE_UP_MS / 1000} seconds.`))
      }, GIVE_UP_MS)
      making.then(
        (page) => {
          clearTimeout(timer)
          if (gaveUp) destroyPage(page)
          else resolve(page)
        },
        (err: unknown) => {
          clearTimeout(timer)
          reject(err)
        },
      )
    })
    lastStripePage = made.catch(() => null)
    made.then(
      (page) => {
        if (!page) return
        if (!live || !box.current) return destroyPage(page)
        page.mount(box.current)
        setLoad('ready')
      },
      (err: unknown) => {
        console.error('payments: Stripe’s embedded Checkout didn’t load:', err)
        if (live) setLoad('failed')
      },
    )
    return () => {
      live = false
      void made.then(destroyPage, () => {})
    }
  }, [clientSecret, publishableKey, mismatch])

  if (mismatch) return <ErrorNote error="This payment can’t be shown: the app’s Stripe keys are from different modes (test and live)." className={className} />
  return (
    <div className={cn('flex flex-col gap-3', className)}>
      {load !== 'ready' && load !== 'failed' && <p className="text-sm text-muted-foreground">Loading the payment form…</p>}
      <div ref={box} />
      <Fallback load={load} processor="stripe" onFallback={onFallback} />
    </div>
  )
}
