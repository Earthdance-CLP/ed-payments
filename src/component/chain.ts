// One payment per thing and chains of presses: which started checkouts pay for an app's ref and purpose, how the
// checkouts a press replaced are linked (replacedBy), and which payment in a chain counts. Helpers only, for the
// transitions in checkouts.ts, which keep the registered functions (their paths are the component's API).
import type { Doc, Id } from './_generated/dataModel.js'
import { type MutationCtx, type QueryCtx } from './_generated/server.js'
import { scheduleAbandoned } from './schedulePeriods.js'
import { scheduleForThing } from './scheduleHelpers.js'

/** How long a PayPal capture's claim keeps the buyer from cancelling; after that it is stale (the capture died). */
export const CAPTURE_CLAIM_MS = 5 * 60_000

type Thing = { app: string; ref: { type: string; id: string }; purpose: string }

/** Only checkouts a start made pay for a thing here: off-session charges and their retries keep their own keys (chargeKey, retryOf, a schedule's period). */
const started = (x: Doc<'checkouts'>) => x.kind === undefined || x.kind === 'hosted' || x.kind === 'onPage'

const forThing = (ctx: QueryCtx, t: Thing, status: Doc<'checkouts'>['status']) =>
  ctx.db.query('checkouts').withIndex('by_app_ref_purpose_status', (q) => q.eq('app', t.app).eq('ref.type', t.ref.type).eq('ref.id', t.ref.id).eq('purpose', t.purpose).eq('status', status))

/**
 * How a started payment for the thing stands when one paid it (and wasn't refunded in full), is paying it by bank (and
 * counts: not owed back) or waits for its payer to confirm micro-deposits (verifying: it pays once they do); null when none did. A refund_needed one was turned away (the app refused it, the amount was
 * wrong, the buyer cancelled, or another payment came first, which is found itself), so it doesn't pay the thing.
 */
export async function paidForRef(ctx: QueryCtx, t: Thing, except?: Id<'checkouts'>): Promise<'paid' | 'processing' | 'verifying' | null> {
  for await (const x of forThing(ctx, t, 'paid')) if (x._id !== except && started(x) && x.refundedCents < (x.paidCents ?? x.amountCents) && !(await scheduleEnded(ctx, x))) return 'paid'
  for await (const x of forThing(ctx, t, 'processing')) if (x._id !== except && started(x) && counts(x)) return 'processing'
  for await (const x of forThing(ctx, t, 'verifying')) if (x._id !== except && started(x) && x.closedBy !== 'chain' && !cancelledByBuyer(x)) return 'verifying'
  return null
}

/**
 * A schedule's paid first payment pays for the thing until the schedule is cancelled or lapses: then the payer may start
 * the thing again (rejoin). A first payment still on its way counts, as it settles even when its schedule ended. A lapsed
 * schedule can start again (resume, a new method) only while nothing else has the thing (takenFromLapsed).
 */
async function scheduleEnded(ctx: QueryCtx, x: Doc<'checkouts'>): Promise<boolean> {
  if (!x.scheduleId) return false
  const s = await ctx.db.get(x.scheduleId)
  return !s || s.status === 'cancelled' || s.status === 'lapsed'
}

/** Why a lapsed schedule can't start again: since it lapsed, another schedule or a started payment has the thing. */
export const TAKEN_FROM_LAPSED = 'This is paid another way now (a new schedule or payment), so this schedule can’t start again.'

/** Whether another live schedule, or a started payment paid or on its way, has the thing of lapsed schedule s. */
export async function takenFromLapsed(ctx: QueryCtx, s: Doc<'schedules'>): Promise<boolean> {
  const live = await scheduleForThing(ctx, s)
  return (!!live && live._id !== s._id) || (await paidForRef(ctx, s)) !== null
}

/** The newest started checkout for the thing still open (other than `except`, the one a press is replacing). */
export async function openForRef(ctx: QueryCtx, t: Thing, except?: Id<'checkouts'>): Promise<Id<'checkouts'> | null> {
  let newest: Doc<'checkouts'> | null = null
  for (const status of ['created', 'pending'] as const) {
    for await (const x of forThing(ctx, t, status).order('desc')) {
      if (x._id === except || !started(x)) continue
      if (!newest || x._creationTime > newest._creationTime) newest = x
      break
    }
  }
  return newest?._id ?? null
}

/** Far more checkouts than one attempt's chain of presses has (each press is rate-limited): walks along a chain (latest, chainOf) stop there. */
const MAX_CHAIN = 100

/** The last checkout in a chain of presses (replacedBy), from the one an app kept; the id itself when it wasn't replaced. */
export async function lastInChain(ctx: QueryCtx, id: string): Promise<string> {
  let at = ctx.db.normalizeId('checkouts', id)
  let last = id
  for (let i = 0; at && i < MAX_CHAIN; i++) {
    const c: Doc<'checkouts'> | null = await ctx.db.get(at)
    if (!c?.replacedBy) break
    last = c.replacedBy
    at = c.replacedBy
  }
  return last
}

/**
 * Whether the thing this checkout pays for was already paid: by the charge it retries, by another
 * retry of it, or (a schedule's) by any other payment for the same schedule and period.
 */
export async function paidElsewhere(ctx: MutationCtx, c: Doc<'checkouts'>): Promise<boolean> {
  const rootId = c.retryOf ?? c._id
  const isPaid = (x: Doc<'checkouts'> | null) => !!x && x._id !== c._id && (x.status === 'paid' || x.status === 'processing')
  if (c.retryOf && isPaid(await ctx.db.get(c.retryOf))) return true
  if (await paidInChain(ctx, c)) return true
  const siblings = await ctx.db
    .query('checkouts')
    .withIndex('by_retryOf', (q) => q.eq('retryOf', rootId))
    .take(50)
  if (siblings.some(isPaid)) return true
  if (c.scheduleId && c.schedulePeriod && (await periodPaid(ctx, c.scheduleId, c.schedulePeriod, c._id))) return true
  // A started payment outside any chain (its checkout had closed before the next start) still pays the thing once: one
  // another start paid, or a schedule for the thing other than its own, came first.
  if (!started(c)) return false
  // One only waiting for its payer to confirm micro-deposits has moved no money yet: this payment, settling first, is the one.
  const other = await paidForRef(ctx, c, c._id)
  if (other === 'paid' || other === 'processing') return true
  const schedule = await scheduleForThing(ctx, c)
  return !!schedule && schedule._id !== c.scheduleId
}

/**
 * A press that replaced another closed it as the buyer's cancel does (closedBy 'press'), but the two are one attempt to
 * pay for one thing: a payment on the replaced one is still the attempt's, and the chain decides which pays (paidInChain).
 * One the buyer cancelled themselves (Edit) stays cancelled even when a later press names it.
 */
export const cancelledByBuyer = (c: Doc<'checkouts'>) => c.cancelledByBuyerAt !== undefined && c.closedBy !== 'press'

/**
 * The other checkouts linked to c by presses (replacedBy, either way): one attempt to pay for one thing, of which the
 * first payment to settle is the one paid. createForRef links only checkouts of one app, ref and purpose. Off-session
 * charges are never replaced.
 */
export async function chainOf(ctx: QueryCtx, c: Doc<'checkouts'>): Promise<Doc<'checkouts'>[]> {
  if (c.kind !== 'hosted' && c.kind !== 'onPage') return []
  const seen = new Map<string, Doc<'checkouts'>>([[c._id, c]])
  const todo: Doc<'checkouts'>[] = [c]
  for (let x = todo.pop(); x && seen.size < MAX_CHAIN; x = todo.pop()) {
    const next = x.replacedBy ? await ctx.db.get(x.replacedBy) : null
    const before = await ctx.db
      .query('checkouts')
      .withIndex('by_replacedBy', (q) => q.eq('replacedBy', x._id))
      .take(MAX_CHAIN)
    for (const y of next ? [next, ...before] : before) {
      if (seen.has(y._id)) continue
      seen.set(y._id, y)
      todo.push(y)
    }
  }
  return [...seen.values()].filter((x) => x._id !== c._id)
}

/** Whether another checkout in c's chain of presses was paid, or is being paid by bank. */
export async function paidInChain(ctx: QueryCtx, c: Doc<'checkouts'>): Promise<boolean> {
  return (await chainOf(ctx, c)).some(counts)
}

/**
 * A payment that came first in its chain: paid, or a bank payment on its way that was told to the app. One on a checkout
 * the chain or the buyer had closed is owed back when it arrives, so it never counts, even while it is processing.
 */
export const counts = (x: Doc<'checkouts'>) => (x.status === 'paid' || x.status === 'processing') && x.closedBy !== 'chain' && !cancelledByBuyer(x)

/**
 * c's payment came first in its chain of presses: the others still open are closed, so the buyer's other tab can't pay
 * them (a payment that comes anyway is owed back). So is one waiting on micro-deposits, in the chain or (for a started
 * payment) anywhere for the thing, as its payer could still confirm it and be debited a second time. A starting schedule
 * of theirs ends without telling the app, as for a replaced one. One a PayPal capture holds right now is left to settle,
 * and is owed back. Returns the ids closed, for the client to close at the processor too (none: nothing).
 */
export async function closeChain(ctx: MutationCtx, c: Doc<'checkouts'>, now: number): Promise<{ closed?: string[] }> {
  const waiting = started(c) ? (await forThing(ctx, c, 'verifying').take(MAX_CHAIN)).filter((x) => x._id !== c._id && started(x)) : []
  const chain = (await chainOf(ctx, c)).filter((x) => x.status === 'created' || x.status === 'pending' || x.status === 'verifying')
  const open = [...new Map([...chain, ...waiting].map((x) => [x._id, x])).values()].filter((x) => !(x.captureClaimedAt !== undefined && now - x.captureClaimedAt < CAPTURE_CLAIM_MS))
  for (const x of open) {
    await ctx.db.patch(x._id, { status: 'abandoned', settledAt: now, closedBy: 'chain' })
    await scheduleAbandoned(ctx, x, now, { quiet: true })
  }
  return open.length ? { closed: open.map((x) => x._id) } : {}
}

/** Whether a payment other than `except` paid (or is paying, by bank) a schedule's period. */
export async function periodPaid(ctx: QueryCtx, scheduleId: Id<'schedules'>, period: string, except?: Id<'checkouts'>): Promise<boolean> {
  const samePeriod = await ctx.db
    .query('checkouts')
    .withIndex('by_scheduleId_period', (q) => q.eq('scheduleId', scheduleId).eq('schedulePeriod', period))
    .take(100)
  return samePeriod.some((x) => x._id !== except && (x.status === 'paid' || x.status === 'processing'))
}
