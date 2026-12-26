// What the host's callbacks receive. `payments.args.paid` (and the others) are these with the app's own
// context validator in place of `context`; use them as the `args` of the internal mutations given to
// withCallbacks, so a change here fails the host's typecheck.
import { v, type GenericValidator, type Infer, type ObjectType } from 'convex/values'

const processor = v.union(v.literal('stripe'), v.literal('paypal'))
const method = v.union(v.literal('card'), v.literal('ach'), v.literal('paypal'))
const kind = v.union(v.literal('hosted'), v.literal('offSession'), v.literal('onSession'), v.literal('onPage'))

function base<C extends GenericValidator>(context: C) {
  return {
    checkoutId: v.string(),
    ref: v.object({ type: v.string(), id: v.string() }),
    purpose: v.string(),
    kind,
    processor,
    method,
    payer: v.object({ name: v.optional(v.string()), email: v.string() }),
    /** What the host passed to start or chargeSaved as `context`. */
    context,
  }
}

export const issueArg = v.object({
  id: v.string(),
  kind: v.string(),
  detail: v.string(),
  checkoutId: v.union(v.string(), v.null()),
  processor,
  openedAt: v.number(),
})

/** The arguments of each callback, for an app whose context is `context`. */
export function callbackArgs<C extends GenericValidator>(context: C) {
  const b = base(context)
  return {
    ...scheduleCallbackArgs(context),
    /** paid: the money arrived. Record the sale; return null, or { refuse } to have it refunded instead (throwing does the same). */
    paid: { ...b, amountCents: v.number(), paidCents: v.number(), paymentRef: v.string() },
    /**
     * failed: the processor said no (a declined capture or card, a bounced bank debit), or a person gave
     * up on a charge. declined: the bank refused the method. wasProcessing: a bank payment that had been
     * accepted bounced. A payment that waited on micro-deposits fails with declineCode 'verification_expired'
     * (the payer didn't confirm them in time, or Stripe stopped waiting).
     */
    failed: {
      ...b,
      reason: v.string(),
      declined: v.boolean(),
      wasProcessing: v.boolean(),
      /** The processor's code for the refusal (insufficient_funds, lost_card, INSTRUMENT_DECLINED...), when it gave one; METHOD_NOT_SAVED when chargeSaved's method isn't saved for the payer (nothing charged). */
      declineCode: v.optional(v.union(v.string(), v.null())),
    },
    /**
     * refunded: a refund went back to the buyer (sent, done by hand, or made at the processor). May come
     * twice for one refundId (a refund the processor failed after sending, then sent again): act on it
     * idempotently.
     */
    refunded: {
      ...b,
      refundId: v.string(),
      amountCents: v.number(),
      refundedCents: v.number(),
      paidCents: v.number(),
      origin: v.union(v.literal('requested'), v.literal('needed'), v.literal('external')),
      /** The refunded payment's reference (as on paid). */
      paymentRef: v.union(v.string(), v.null()),
      /** Everything paid has gone back (refundedCents reached paidCents). */
      full: v.boolean(),
      /** What the app passed to requestRefund as hostData (e.g. its admin's answer to a question); unset for others. */
      hostData: v.optional(v.record(v.string(), v.string())),
      /**
       * true: the processor failed this refund after reporting it done, so the money didn't go back after
       * all; take it off again (refundedCents is already without it). It may then be sent again.
       */
      reversed: v.optional(v.boolean()),
    },
    /** refundNeeded: money arrived for a sale the host refused; a refund for it is waiting. */
    refundNeeded: { ...b, amountCents: v.number(), paidCents: v.number(), paymentRef: v.string(), refundId: v.string(), reason: v.string() },
    /** dispute: the buyer disputed the payment (opened), or the dispute ended (closed). */
    dispute: {
      ...b,
      paymentRef: v.string(),
      disputeId: v.string(),
      status: v.union(v.literal('opened'), v.literal('closed')),
      outcome: v.union(v.string(), v.null()),
      reason: v.union(v.string(), v.null()),
      amountCents: v.union(v.number(), v.null()),
    },
    /** processing: a bank payment was accepted and the money is on its way (days); paid or failed follows. */
    processing: { ...b, paymentRef: v.union(v.string(), v.null()), /** What was asked, as on paid. */ amountCents: v.number() },
    /**
     * verifying: a bank payment started with bankVerification 'microdeposits' whose payer typed the account in, so nothing
     * is debited until they confirm two small deposits on Stripe's page (verifyUrl; Stripe emails them the link). arrivesAt:
     * when the deposits arrive; deadline: when Stripe gives up (10 days from the press), after which failed comes with
     * declineCode 'verification_expired'. processing (then paid) follows once they confirm.
     */
    verifying: { ...b, paymentRef: v.string(), amountCents: v.number(), verifyUrl: v.string(), arrivesAt: v.number(), deadline: v.number() },
    /**
     * abandoned: the library gave up on a checkout nobody paid, and closed it at the processor. reason: expired (three
     * hours after the press unless the app passed expiresAt, 24 hours for an on-session retry), cancelled (its payer closed it),
     * replaced (a later press or retry for the same thing is taking its place; that start can still fail). The reason is
     * information only: act whenever this checkout is the latest your records hold for the thing. Never for one verifying
     * or processing, nor for one closed because another payment of the thing came first (onPaid / onProcessing told that).
     * A payment arriving later anyway is settled as usual (paid, or owed back).
     */
    abandoned: { ...b, reason: v.union(v.literal('expired'), v.literal('cancelled'), v.literal('replaced')) },
    /** issues: the nightly digest of new issues (differences from the processors, disputes, charges with an unknown outcome). */
    issues: { issues: v.array(issueArg) },
  }
}

const scheduleStatus = v.union(v.literal('starting'), v.literal('active'), v.literal('paused'), v.literal('past_due'), v.literal('lapsed'), v.literal('cancelled'))
const scheduleChange = v.union(
  v.literal('started'),
  v.literal('not_started'),
  v.literal('amount'),
  v.literal('method'),
  v.literal('anchor'),
  v.literal('paused'),
  v.literal('resumed'),
  v.literal('cancelled'),
)

function scheduleBase<C extends GenericValidator>(context: C) {
  return {
    scheduleId: v.string(),
    ref: v.object({ type: v.string(), id: v.string() }),
    purpose: v.string(),
    owner: v.object({ type: v.string(), id: v.string() }),
    payer: v.object({ name: v.optional(v.string()), email: v.string() }),
    processor,
    method,
    paymentMethodId: v.union(v.string(), v.null()),
    /** The schedule's amount now (a charge's own amount is on its checkout). */
    amountCents: v.number(),
    /** Where the schedule stands after this. */
    status: scheduleStatus,
    /** The next charge (or retry); null once lapsed or cancelled. */
    nextChargeAt: v.union(v.number(), v.null()),
    context,
  }
}

/** The arguments of the schedule callbacks, for an app whose context is `context`. */
export function scheduleCallbackArgs<C extends GenericValidator>(context: C) {
  const b = scheduleBase(context)
  return {
    /** scheduleCharged: one period's charge was paid (paid is called for its checkout too). first: the payment that started the schedule. */
    scheduleCharged: { ...b, checkoutId: v.string(), period: v.string(), paidCents: v.number(), paymentRef: v.string(), first: v.boolean() },
    /**
     * scheduleFailed: a charge was refused (or nothing was charged, checkoutId null: the saved method is
     * gone, declineCode METHOD_REMOVED, or PayPal never finished saving the first payment's method,
     * METHOD_NOT_SAVED). attempt: refusals in this period so far. final: no more retries, the schedule
     * lapsed (hard declines are final at once). nextRetryAt: when it is tried again.
     */
    scheduleFailed: {
      ...b,
      checkoutId: v.union(v.string(), v.null()),
      period: v.string(),
      attempt: v.number(),
      final: v.boolean(),
      reason: v.string(),
      declineCode: v.union(v.string(), v.null()),
      declineKind: v.union(v.literal('hard'), v.literal('soft'), v.literal('insufficient_funds')),
      nextRetryAt: v.union(v.number(), v.null()),
    },
    /**
     * scheduleChanged: started (its first payment came), not_started (that payment never came), or the
     * app or the processor changed it. by: who the app named; 'processor' when the payer removed the
     * method at PayPal or Stripe.
     */
    scheduleChanged: {
      ...b,
      changes: v.array(scheduleChange),
      previousStatus: scheduleStatus,
      previousAmountCents: v.number(),
      reason: v.union(v.string(), v.null()),
      by: v.union(v.string(), v.null()),
    },
  }
}

/** With any context, for code that doesn't care about it. */
const anyArgs = callbackArgs(v.any())
export const paidArgs = anyArgs.paid
export const failedArgs = anyArgs.failed
export const refundedArgs = anyArgs.refunded
export const refundNeededArgs = anyArgs.refundNeeded
export const disputeArgs = anyArgs.dispute
export const processingArgs = anyArgs.processing
export const verifyingArgs = anyArgs.verifying
export const abandonedArgs = anyArgs.abandoned
export const issuesArgs = anyArgs.issues

export const paidReturns = v.union(v.null(), v.object({ refuse: v.string() }))

type AllArgs = ReturnType<typeof callbackArgs<GenericValidator>>
type Args<T, K extends keyof AllArgs> = Omit<ObjectType<AllArgs[K]>, 'context'> & { context: T }
export type Paid<T = unknown> = Args<T, 'paid'>
export type PaidResult = Infer<typeof paidReturns>
export type Failed<T = unknown> = Args<T, 'failed'>
export type Refunded<T = unknown> = Args<T, 'refunded'>
export type RefundNeeded<T = unknown> = Args<T, 'refundNeeded'>
export type Dispute<T = unknown> = Args<T, 'dispute'>
export type Processing<T = unknown> = Args<T, 'processing'>
export type Verifying<T = unknown> = Args<T, 'verifying'>
export type Abandoned<T = unknown> = Args<T, 'abandoned'>
export type IssuesDigest = ObjectType<typeof issuesArgs>
export type ScheduleCharged<T = unknown> = Args<T, 'scheduleCharged'>
export type ScheduleFailed<T = unknown> = Args<T, 'scheduleFailed'>
export type ScheduleChanged<T = unknown> = Args<T, 'scheduleChanged'>
export type IssueSummary = Infer<typeof issueArg>

/**
 * The arguments OnPagePayment's start (and startRedirect) gives the app's action at a press: `args: { ...onPageStartArgs,
 * email: v.string() }`. Pass processor and totalCents to startOnPage as `shown`, and replaces as they are.
 */
export const onPageStartArgs = { method, processor, totalCents: v.number(), replaces: v.optional(v.string()) }
