// Stripe's Payment Element mounted in a box on the app's page, kept in step with the form's props: what can change
// in place does (elements.update keeps what the payer typed), anything else mounts the element again.
import { useEffect, useRef, useState, type RefObject } from 'react'
import { loadScript, STRIPE_JS, useSlow, type Load } from './embedded.js'
import { useHeld, useLatest } from './hooks.js'
import {
  defaultValuesFor,
  ELEMENT_OPTIONS,
  stripeJs,
  type DefaultValues,
  type ElementOptions,
  type Elements,
  type Form,
  type InPlace,
  type Payer,
  type PaymentElement,
  type StripeAppearance,
  type StripeElementsOptions,
} from './stripeElements.js'

export interface PaymentElementProps {
  publishableKey: string
  options: Omit<StripeElementsOptions, 'appearance'>
  appearance?: StripeAppearance
  /** The payer changed the fields. */
  onChange?: () => void
  /** The Payment Element's own options: its tabs' order, the billing details it doesn't ask for. */
  element?: ElementOptions
  /** A new payment's form, whose intent isn't made yet: new methods or setupFutureUsage are applied in place. */
  inPlace?: boolean
  /** A press is under way: changes in place wait, so the form stays what the intent is made for. */
  hold?: boolean
  /** The payer's name and email, filled in for Link and any field Stripe still shows; a new one is filled in in place. */
  payer?: Payer
}

/**
 * Loads Stripe.js and mounts a Payment Element in `box` for these options. Changing the options mounts
 * it again; changing only the appearance or the amount updates it in place, keeping what the payer typed, as does
 * changing the methods or setupFutureUsage when `inPlace` (a new payment's form, whose intent isn't made yet): held
 * while `hold` (a press under way, so the form stays what the intent is made for), mounted again if Stripe.js refuses
 * it, and `updated()` waits for one Stripe is still applying. A
 * payment form waits for an amount Stripe takes (a whole number of cents above zero) before it mounts, and an amount
 * that isn't one later leaves the form at the last one; `amountOk` says whether the current one is.
 */
export function usePaymentElement({
  publishableKey,
  options: { amount: amountNow, ...options },
  appearance,
  onChange = () => {},
  element = ELEMENT_OPTIONS,
  inPlace = false,
  hold = false,
  payer,
}: PaymentElementProps) {
  // The payment being confirmed was made for the amount the form had at the press.
  const amount = useHeld(amountNow, hold)
  // Set as soon as they are made, so a new appearance reaches a form still loading.
  const elementsRef = useRef<Elements | null>(null)
  const elementRef = useRef<PaymentElement | null>(null)
  // The settings a form was mounted with or last updated to, so the in-place effect leaves a new form alone.
  const shownRef = useRef<string | null>(null)
  const { amountOk, lastAmount, mountable } = useAmountToMount(amount)
  // Strings, so objects made fresh on every render don't mount the element again.
  const { setupFutureUsage, allowedPaymentMethodTypes, paymentMethodOptions, ...fixed } = options
  const changing: InPlace = { setupFutureUsage: setupFutureUsage ?? null, allowedPaymentMethodTypes, paymentMethodOptions }
  const appearanceKey = JSON.stringify(appearance ?? {})
  useRestyle(elementsRef, appearanceKey, amountOk ? amount : undefined)
  const { refusedChange, updated } = useChangeInPlace(elementsRef, shownRef, JSON.stringify(inPlace ? changing : null), hold)
  const defaultsKey = JSON.stringify(payer ? defaultValuesFor(payer) : null)
  const defaultsShownRef = useFillIn(elementRef, defaultsKey)
  const latest = useLatest<Now>({ appearanceKey, defaultsKey, lastAmount, onChange, changing })
  const mount: Mount = { publishableKey, optionsKey: JSON.stringify({ mount: inPlace ? fixed : options, refusedChange }), elementKey: JSON.stringify(element), inPlace, mountable }
  const { box, form, load } = useMountedElement(mount, { elementsRef, elementRef, shownRef, defaultsShownRef }, latest)
  return { box, form, load, amountOk, updated, waiting: !mountable }
}

/**
 * Whether `amount` is one Stripe takes (none, for a setup form, or a whole number of cents above zero), the last one
 * that was, and whether the form may mount: once there has been an amount, it stays mounted through a moment without one
 * (a field being retyped). Remembered while rendering, as React suggests for state that follows a prop
 * (https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes).
 */
function useAmountToMount(amount: number | undefined) {
  const amountOk = amount === undefined || (Number.isInteger(amount) && amount > 0)
  const [before, setBefore] = useState({ ok: amountOk, amount })
  if (amountOk && !(before.ok && before.amount === amount)) setBefore({ ok: true, amount })
  return { amountOk, lastAmount: amountOk ? amount : before.amount, mountable: amountOk || before.ok }
}

/** A new appearance or amount, applied to the form in place (an amount only when Stripe takes it). */
function useRestyle(elementsRef: RefObject<Elements | null>, appearanceKey: string, amount: number | undefined) {
  useEffect(() => {
    void elementsRef.current?.update({ appearance: JSON.parse(appearanceKey) as StripeAppearance })
  }, [elementsRef, appearanceKey])

  useEffect(() => {
    if (amount !== undefined) void elementsRef.current?.update({ amount })
  }, [elementsRef, amount])
}

/** A new payer filled in on the mounted element; the ref holds the defaults a form was made with, so a new form isn't updated to what it already has. */
function useFillIn(elementRef: RefObject<PaymentElement | null>, defaultsKey: string) {
  const defaultsShownRef = useRef<string | null>(null)
  useEffect(() => {
    const element = elementRef.current
    if (!element || defaultsKey === 'null' || defaultsShownRef.current === defaultsKey) return
    defaultsShownRef.current = defaultsKey
    element.update({ defaultValues: JSON.parse(defaultsKey) as DefaultValues })
  }, [elementRef, defaultsKey])
  return defaultsShownRef
}

/**
 * New methods or setupFutureUsage applied in place (changingKey 'null': not an in-place form), held while `hold`.
 * A change Stripe.js refuses becomes `refusedChange`, part of the mount key, so the form is made again with it;
 * `updated()` waits for a change Stripe is still applying.
 */
function useChangeInPlace(elementsRef: RefObject<Elements | null>, shownRef: RefObject<string | null>, changingKey: string, hold: boolean) {
  const [refusedChange, setRefusedChange] = useState<string | null>(null)
  const updating = useRef<Promise<unknown> | null>(null)
  useEffect(() => {
    const elements = elementsRef.current
    if (hold || !elements || changingKey === 'null' || shownRef.current === null || shownRef.current === changingKey) return
    shownRef.current = changingKey
    const refused = (err: unknown) => {
      console.error('payments: Stripe’s payment form couldn’t change in place, so it is made again:', err)
      if (elementsRef.current === elements) setRefusedChange(changingKey)
    }
    try {
      updating.current = Promise.resolve(elements.update(JSON.parse(changingKey) as InPlace)).catch(refused)
    } catch (err) {
      refused(err)
    }
  }, [elementsRef, shownRef, changingKey, hold])
  return { refusedChange, updated: () => updating.current }
}

/** What mounts the element again when it changes (as strings, so objects made fresh on every render don't). */
type Mount = { publishableKey: string; optionsKey: string; elementKey: string; inPlace: boolean; mountable: boolean }
/** What a mount reads as it is when Stripe.js has loaded, without mounting again when it changes. */
type Now = { appearanceKey: string; defaultsKey: string; lastAmount: number | undefined; onChange: () => void; changing: InPlace }

/** The Elements options for a mount: its own, with the in-place settings, amount and appearance as they are now. */
function elementsOptionsNow(optionsKey: string, inPlace: boolean, now: Now): StripeElementsOptions {
  const { setupFutureUsage: saveNow, ...typesNow } = now.changing
  return {
    ...(JSON.parse(optionsKey) as { mount: StripeElementsOptions }).mount,
    ...(inPlace ? { ...typesNow, ...(saveNow ? { setupFutureUsage: saveNow } : {}) } : {}),
    ...(now.lastAmount === undefined ? {} : { amount: now.lastAmount }),
    appearance: JSON.parse(now.appearanceKey) as StripeAppearance,
  }
}

/** The refs a mount sets: the Elements and element made, the in-place settings and the defaults they were made with. */
type MountRefs = {
  elementsRef: RefObject<Elements | null>
  elementRef: RefObject<PaymentElement | null>
  shownRef: RefObject<string | null>
  defaultsShownRef: RefObject<string | null>
}

/** Loads Stripe.js and mounts the element in `box` while `mountable`; `form` is set once Stripe says it is ready. */
function useMountedElement(mount: Mount, refs: MountRefs, latest: RefObject<Now>) {
  const { elementsRef, elementRef, shownRef, defaultsShownRef } = refs
  const box = useRef<HTMLDivElement>(null)
  const form = useRef<Form | null>(null)
  const [load, setLoad] = useState<Load>('loading')
  const { publishableKey, optionsKey, elementKey, inPlace, mountable } = mount
  // Nothing loads before there is an amount, so the wait for one is never slow (which would offer the processor's page).
  useSlow(load, setLoad, !mountable)

  useEffect(() => {
    if (!mountable) return undefined
    let live = true
    let element: PaymentElement | null = null
    const failed = (err: unknown) => {
      console.error('payments: Stripe’s payment form didn’t load:', err)
      if (live) setLoad('failed')
    }
    loadScript(STRIPE_JS, 'Stripe').then(() => {
      const make = stripeJs()
      if (!live || !box.current) return
      if (!make) return failed(new Error('Stripe.js loaded without Stripe.'))
      try {
        const stripe = make(publishableKey)
        const elements = stripe.elements(elementsOptionsNow(optionsKey, inPlace, latest.current))
        elementsRef.current = elements
        if (inPlace) shownRef.current = JSON.stringify(latest.current.changing)
        const defaults = JSON.parse(latest.current.defaultsKey) as DefaultValues | null
        const made = elements.create('payment', { ...(JSON.parse(elementKey) as ElementOptions), ...(defaults ? { defaultValues: defaults } : {}) })
        defaultsShownRef.current = latest.current.defaultsKey
        element = made
        elementRef.current = made
        made.on('ready', () => {
          if (!live) return
          form.current = { stripe, elements }
          setLoad('ready')
        })
        made.on('change', () => latest.current.onChange())
        made.on('loaderror', (e) => failed(e.error?.message ?? e))
        made.mount(box.current)
      } catch (err) {
        failed(err)
      }
    }, failed)
    return () => {
      live = false
      form.current = null
      elementsRef.current = null
      elementRef.current = null
      element?.destroy()
    }
  }, [publishableKey, optionsKey, elementKey, latest, mountable, inPlace, elementsRef, elementRef, shownRef, defaultsShownRef])

  return { box, form, load }
}
