// The functions the library makes for the app to export, so the app writes no wrappers:
//   worker():    internal functions for the crons and scheduled charges
//   adminApi():  public functions for an admin page (adminApi.ts)
//   publicApi(): the buyer-facing return page, rate-limited
import { actionGeneric, internalActionGeneric, internalMutationGeneric, queryGeneric } from 'convex/server'
import { v, type GenericValidator } from 'convex/values'
import type { QuoteInputs } from '../core/fees.js'
import type { Payments, Verification } from './index.js'
import { completeReturn } from './hosted.js'
import { chargeNow } from './saved.js'
import { runSchedules } from './schedules.js'

const processor = v.union(v.literal('stripe'), v.literal('paypal'))

export { adminApi, type AdminApiOptions } from './adminApi.js'

export function worker<C extends GenericValidator>(p: Payments<C>) {
  return {
    sweep: internalActionGeneric({
      args: {},
      returns: v.null(),
      handler: async (ctx): Promise<null> => {
        await p.sweep(ctx)
        return null
      },
    }),
    reconcile: internalActionGeneric({
      args: { days: v.optional(v.number()) },
      returns: v.null(),
      handler: async (ctx, { days }): Promise<null> => {
        await p.reconcile(ctx, { days })
        return null
      },
    }),
    cleanup: internalMutationGeneric({ args: {}, returns: v.object({ deleted: v.number(), more: v.boolean() }), handler: async (ctx) => await p.cleanup(ctx) }),
    issuesDigest: internalMutationGeneric({ args: {}, returns: v.number(), handler: async (ctx): Promise<number> => await p.issuesDigest(ctx) }),
    /** The hourly run of schedules (registerCrons), or one schedule's due charge. */
    schedules: internalActionGeneric({
      args: { scheduleId: v.optional(v.string()) },
      returns: v.null(),
      handler: async (ctx, { scheduleId }): Promise<null> => {
        await runSchedules(p, ctx, { scheduleId })
        return null
      },
    }),
    /** An off-session charge (chargeSaved queues it; it queues its own retries). */
    charge: internalActionGeneric({
      args: { checkoutId: v.string(), manual: v.optional(v.boolean()) },
      returns: v.null(),
      handler: async (ctx, { checkoutId, manual }): Promise<null> => {
        await chargeNow(p, ctx, checkoutId, manual ?? false)
        return null
      },
    }),
  }
}

export function publicApi<C extends GenericValidator>(p: Payments<C>) {
  return {
    /**
     * What OnPagePayment quotes with: the deployment's fee rates and the processors that take a card, the inputs
     * payments.quote uses, so the page shows the total and card fields the server will start. No rate limit: it reads
     * no table and asks no processor, and Convex serves every caller the same cached answer.
     */
    quoteInputs: queryGeneric({ args: {}, handler: async (): Promise<QuoteInputs> => p.quoteInputs() }),
    /**
     * The PayPal REST app's client id (public: PayPal's script is loaded with it in every payer's browser), for
     * OnPagePayment's `paypalClientId`; null when this deployment has no PayPal keys. No rate limit, as for quoteInputs.
     */
    paypalClientId: queryGeneric({ args: {}, handler: async (): Promise<string | null> => p.options.paypal?.()?.clientId || null }),
    /**
     * The page the buyer comes back to: `token` is Stripe's session_id (or payment_intent) or PayPal's
     * token. Settles the checkout if the processor says it's paid and the webhook hasn't arrived;
     * safe to reload. Says only how it stands, nothing about the payer. PayPal's buttons on the app's
     * page call it when the buyer approves; `declined: true` means PayPal refused what they chose;
     * `reordered: true` (on-page) that the checkout has a new order, got by starting again with replaces.
     */
    completeReturn: actionGeneric({
      args: { processor, token: v.string() },
      handler: async (
        ctx,
        a,
      ): Promise<{
        status: string
        purpose: string
        ref: { type: string; id: string }
        declined?: true
        reordered?: true
        verification?: Verification
      } | null> => {
        // Counted once the token is a checkout's, per checkout: a token no checkout has (had) asks nothing of a processor and costs no one.
        const r = await completeReturn(p, ctx, a, { limit: (checkoutId) => p.takeLimits(ctx, 'return', `checkout:${checkoutId}`, 4) })
        return (
          r && {
            status: r.status,
            purpose: r.purpose,
            ref: r.ref,
            ...(r.declined ? { declined: r.declined } : {}),
            ...(r.reordered ? { reordered: r.reordered } : {}),
            ...(r.verification ? { verification: r.verification } : {}),
          }
        )
      },
    }),
    /**
     * The buyer won't pay the checkout they started on the app's page (they pressed Edit): closed
     * now, and their start given back to their rate limit (Payments.cancel). `checkoutId` is what
     * start returned to them. Returns how it stands; null: not this app's. One waiting on micro-deposits is left waiting
     * (`verifying`), unless the payer asks to give that payment up and pay another way: `verifying: true` (refused, code
     * 'not_cancelable', for one made on Stripe's page or embedded, which Stripe won't cancel).
     */
    cancelCheckout: actionGeneric({
      args: { checkoutId: v.string(), verifying: v.optional(v.boolean()) },
      handler: async (ctx, { checkoutId, verifying }): Promise<{ status: string } | null> => {
        if (!checkoutId || checkoutId.length > 64) return null
        // Counted only for a checkout of this app, as completeReturn is: a made-up id asks nothing and costs no one.
        const c = await ctx.runQuery(p.component.checkouts.get, { id: checkoutId })
        if (!c || c.app !== p.app) return null
        await p.takeLimits(ctx, 'cancel', `checkout:${checkoutId}`, 4)
        return await p.cancel(ctx, checkoutId, { verifying })
      },
    }),
  }
}
