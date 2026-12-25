// The functions as the browser sees them: the references an app's codegen makes for the modules that
// re-export payments.adminApi() and payments.publicApi(), typed from the library's own, so an app
// passing `api.paymentsAdmin` gets its arguments and results checked.
import type { ApiFromModules, FunctionReturnType } from 'convex/server'
import type { Value } from 'convex/values'
import type { adminApi, publicApi } from '../client/api.js'

type AllAdminApi = ApiFromModules<{ paymentsAdmin: ReturnType<typeof adminApi> }>['paymentsAdmin']
/**
 * What PaymentsAdminPage needs. paypalHistory is left out: an app exports it only if it has a page for it. So is
 * cancelVerifying, which came later: an app that exports it passes it to the page by itself (its `cancelVerifying`).
 */
export type PaymentsAdminApi = Omit<AllAdminApi, 'paypalHistory' | 'cancelVerifying'>
/** The app's `cancelVerifying` (from payments.adminApi()), for PaymentsAdminPage's "Cancel this payment". */
export type CancelVerifyingRef = AllAdminApi['cancelVerifying']
/** The app's `paypalHistory` (from payments.adminApi()), for a page searching PayPal by email. */
export type PaypalHistoryRef = AllAdminApi['paypalHistory']
export type PaypalHistoryLine = FunctionReturnType<PaypalHistoryRef>['transactions'][number]
export type PaymentsPublicApi = ApiFromModules<{ payments: ReturnType<typeof publicApi> }>['payments']

/** The app's `completeReturn` (from payments.publicApi()). */
export type CompleteReturnRef = PaymentsPublicApi['completeReturn']

/** The app's `cancelCheckout` (from payments.publicApi()): closes a checkout its payer gives up. */
export type CancelCheckoutRef = PaymentsPublicApi['cancelCheckout']

/** The app's `quoteInputs` (from payments.publicApi()): the server's fee rates and card processors, which OnPagePayment quotes with. */
export type QuoteInputsRef = PaymentsPublicApi['quoteInputs']

/**
 * What the app's authorize.admin query gets as `auth` (ed-schedule: `{ token }`). Opaque to the library
 * (the server takes any value); a Convex value, so it can be sent. Apps on Convex auth leave it out.
 */
export type PaymentsAuth = Value

export type OpenRefund = FunctionReturnType<PaymentsAdminApi['openRefunds']>[number]
export type CheckoutSummary = FunctionReturnType<PaymentsAdminApi['refundable']>['page'][number]
export type PaymentIssue = FunctionReturnType<PaymentsAdminApi['issues']>['page'][number]
export type PaymentRef = CheckoutSummary['ref']
