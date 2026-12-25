// What the library's Stripe forms tell Stripe.js: the parts of Stripe.js they use, and the Elements options for each
// form. The options come from the same constants as the server's intents (core/savedMethods.ts), because Stripe refuses
// to confirm an intent whose method types or options differ from the form's.
import { SAVED_METHOD_TYPES, bankAccountOptions, stripeMethodType, type BankAccountOptions, type BankVerification, type SavedMethodType } from '../core/savedMethods.js'
import type { SavedMethodKind } from '../core/types.js'

/**
 * Stripe's Appearance API (https://docs.stripe.com/elements/appearance-api): a theme ('stripe',
 * 'night', 'flat'), variables and rules. Stripe's frames can't see the page's CSS or its theme, so
 * colors are literal; pass the dark ones when the page is dark.
 */
export interface StripeAppearance {
  theme?: 'stripe' | 'night' | 'flat'
  variables?: Record<string, string>
  rules?: Record<string, Record<string, string>>
  labels?: 'above' | 'floating'
}

/** The Elements options for a deferred intent (https://docs.stripe.com/payments/accept-a-payment-deferred). */
export interface StripeElementsOptions {
  mode: 'setup' | 'payment'
  currency: 'usd'
  amount?: number
  setupFutureUsage?: 'off_session'
  allowedPaymentMethodTypes: SavedMethodType[]
  paymentMethodOptions: { us_bank_account?: BankAccountOptions }
  appearance?: StripeAppearance
}

// The parts of Stripe.js used here (https://docs.stripe.com/js).
export interface StripeError {
  message?: string
  type?: string
  code?: string
  /** The PaymentIntent a confirm was refused for, when Stripe names it. */
  payment_intent?: { id?: string; status?: string }
}
/** The Payment Element's own options: the order of the tabs, the billing details it doesn't ask for, and Link hidden. */
export interface ElementOptions {
  paymentMethodOrder: string[]
  layout: { type: 'accordion'; defaultCollapsed: false }
  fields?: { billingDetails: { name: 'never'; email: 'never' } }
  wallets?: { link: 'never' }
}
/** What the Payment Element starts with (https://docs.stripe.com/js/elements_object/create_payment_element): Link's email box reads the email. */
export interface DefaultValues {
  billingDetails: { name: string; email: string; phone?: string }
}
export interface PaymentElement {
  mount(el: HTMLElement): void
  update(o: { defaultValues: DefaultValues }): void
  destroy(): void
  on(event: 'ready' | 'change' | 'loaderror', handler: (e: { error?: StripeError }) => void): void
}
export interface Elements {
  create(type: 'payment', o: ElementOptions & { defaultValues?: DefaultValues }): PaymentElement
  submit(): Promise<{ error?: StripeError }>
  /** Since Stripe.js dahlia, a Promise settled once every element has the change. */
  update(o: { appearance?: StripeAppearance; amount?: number } | InPlace): void | Promise<unknown>
}
interface Confirm {
  elements: Elements
  clientSecret: string
  redirect: 'if_required'
  confirmParams: { return_url: string; payment_method_data?: { billing_details: Payer } }
}
export type SetupIntent = { status: string; payment_method: string | { id: string } | null }
export type PaymentIntent = { id?: string; status: string; next_action?: { type?: string } | null }
export interface StripeJs {
  elements(o: StripeElementsOptions): Elements
  confirmSetup(o: Confirm): Promise<{ error?: StripeError; setupIntent?: SetupIntent }>
  confirmPayment(o: Confirm): Promise<{ error?: StripeError; paymentIntent?: PaymentIntent }>
  retrieveSetupIntent(clientSecret: string): Promise<{ error?: StripeError; setupIntent?: SetupIntent }>
}
export const stripeJs = () => (window as unknown as { Stripe?: (publishableKey: string) => StripeJs }).Stripe

/** Who is paying, as the app's own form already asked. */
export interface Payer {
  name: string
  email: string
  /**
   * Their phone number, as typed or in E.164 (+14135550123): it fills in the mobile number Link asks for when the payer
   * saves their details with Link. A US number of 10 digits (or 11 starting with 1) is sent as +1…, one starting with +
   * as + and its digits; anything else as typed.
   */
  phone?: string
}

/** The method options for these types only, e.g. none for a card alone; a bank account verified as the server's intent is (bankAccountOptions). */
const optionsFor = (types: readonly SavedMethodType[], verification?: BankVerification, saveForLater?: boolean) =>
  types.includes('us_bank_account') ? { us_bank_account: bankAccountOptions(verification, saveForLater) } : {}

/**
 * For saving a method of these kinds (all of them when empty), the same as the SetupIntent
 * payments.setupPaymentMethod makes for them: usage off_session, bank accounts verified at once.
 */
export function saveMethodElementsOptions(methods: readonly SavedMethodKind[], appearance?: StripeAppearance): StripeElementsOptions {
  const types = methods.length ? methods.map(stripeMethodType) : [...SAVED_METHOD_TYPES]
  return { mode: 'setup', currency: 'usd', setupFutureUsage: 'off_session', allowedPaymentMethodTypes: types, paymentMethodOptions: optionsFor(types), appearance }
}

/** For paying amountCents on the page, the same as the PaymentIntent payments.retryOnSession makes: a card or a bank account. */
export function retryPaymentElementsOptions(amountCents: number, appearance?: StripeAppearance): StripeElementsOptions {
  const types = [...SAVED_METHOD_TYPES]
  return { mode: 'payment', currency: 'usd', amount: amountCents, allowedPaymentMethodTypes: types, paymentMethodOptions: optionsFor(types), appearance }
}

/**
 * For a new payment of amountCents made at the press (payments.start or startScheduleCheckout with ui 'onPage'): the
 * same as the PaymentIntent the library makes for it, a card or a bank account, saved for later on a schedule's first payment.
 * bankVerification as the start's: microdeposits lets the payer type a bank account in when theirs can't be signed in to.
 */
export function onPagePaymentElementsOptions(
  amountCents: number,
  o: { saveForLater?: boolean; methods?: readonly SavedMethodKind[]; bankVerification?: BankVerification } = {},
  appearance?: StripeAppearance,
): StripeElementsOptions {
  const types = o.methods?.length ? o.methods.map(stripeMethodType) : [...SAVED_METHOD_TYPES]
  const options: StripeElementsOptions = {
    mode: 'payment',
    currency: 'usd',
    amount: amountCents,
    allowedPaymentMethodTypes: types,
    paymentMethodOptions: optionsFor(types, o.bankVerification, o.saveForLater),
    appearance,
  }
  return o.saveForLater ? { ...options, setupFutureUsage: 'off_session' } : options
}

/**
 * Card first, then the bank account (SAVED_METHOD_TYPES is in that order), the first one open: with no layout, Stripe
 * sometimes starts the form collapsed, so a payer who already picked Card has to open Card again.
 */
export const ELEMENT_OPTIONS: ElementOptions = { paymentMethodOrder: [...SAVED_METHOD_TYPES], layout: { type: 'accordion', defaultCollapsed: false } }

/** With the payer given by the app: Stripe's fields don't ask their name and email again. */
const PAYER_FIELDS: ElementOptions = { ...ELEMENT_OPTIONS, fields: { billingDetails: { name: 'never', email: 'never' } } }

/** A phone number as Stripe's fields read it (E.164) when it is plainly one; else as typed, trimmed; none when blank. */
export function phoneForStripe(phone: string | undefined): string | undefined {
  const typed = phone?.trim()
  if (!typed) return undefined
  const digits = typed.replace(/\D/g, '')
  if (typed.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : typed
  if (digits.length === 10) return `+1${digits}`
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`
  return typed
}

export const defaultValuesFor = (payer: Payer): DefaultValues => {
  const phone = phoneForStripe(payer.phone)
  return { billingDetails: { name: payer.name, email: payer.email, ...(phone ? { phone } : {}) } }
}

/**
 * The Payment Element's options for a form: the payer's name and email not asked again when the app gives them, and Link
 * hidden when the app turns it off (link false). Link is Stripe's display only (wallets.link 'never'): the intents the
 * library makes allow card and us_bank_account, which a payment through Link is too (a card PaymentMethod), so they
 * need nothing to match.
 */
export const elementOptionsFor = (payer: Payer | undefined, link = true): ElementOptions => {
  const base = payer ? PAYER_FIELDS : ELEMENT_OPTIONS
  return link ? base : { ...base, wallets: { link: 'never' } }
}

/** The payer's name and email on the payment method at the confirm, as Stripe needs them once its fields don't ask (a bank account's name, say). */
export const billingFor = (payer: Payer | undefined) => (payer ? { payment_method_data: { billing_details: { name: payer.name, email: payer.email } } } : {})

export type Form = { stripe: StripeJs; elements: Elements }

/**
 * What elements.update changes on a mounted payment form (https://docs.stripe.com/js/elements_object/update), so a new
 * frequency or method keeps what the payer typed; null takes setupFutureUsage off again (Stripe.js's own types allow it).
 */
export type InPlace = Pick<StripeElementsOptions, 'allowedPaymentMethodTypes' | 'paymentMethodOptions'> & { setupFutureUsage: 'off_session' | null }

export const methodIdOf = (si: SetupIntent | undefined) => (typeof si?.payment_method === 'string' ? si.payment_method : (si?.payment_method?.id ?? null))
