// Admin → Payments: refunds waiting on someone, paid payments to refund in full or in part, and the
// issues the library found (differences from the processors, disputes, failed callbacks, charges whose
// outcome is unknown). Over the app's payments.adminApi() functions; every action waits for the server
// and the lists follow from the queries, so no amount on the page is ever a guess.
import { useAction, useMutation, usePaginatedQuery, useQuery } from 'convex/react'
import { ConvexError } from 'convex/values'
import { type ReactNode, useId, useState } from 'react'
import { centsToDecimal, dollars } from '../core/money.js'
import { parseRefundAmount, refundableCents } from './refundAmount.js'
import type { CancelVerifyingRef, CheckoutSummary, OpenRefund, PaymentIssue, PaymentRef, PaymentsAdminApi, PaymentsAuth } from './types.js'
import { Button, cn, ConfirmButton, ErrorNote, Field, Hint, Input, Note, Rows, Section } from './ui.js'
import { useSaver } from './useSaver.js'

export interface PaymentsAdminPageProps {
  /** The app's module that re-exports payments.adminApi(), e.g. `api.paymentsAdmin`. */
  api: PaymentsAdminApi
  /** Passed to the app's authorize.admin query as it is (ed-schedule: `{ token }`); apps on Convex auth leave it out. */
  auth?: PaymentsAuth
  /** What a payment was for, in the app (a link to the order or bid); else its description is shown alone. */
  refLink?: (ref: PaymentRef, checkout: CheckoutSummary) => ReactNode
  /** Payments and issues loaded at a time. Default 20. */
  pageSize?: number
  /**
   * A question to ask before refunding `amountCents` of a payment with `leftCents` left (e.g. only when
   * it refunds everything left), or null to ask nothing. The refund waits for an answer, and the answer
   * is kept on it as hostData[key]: in the ledger, and in on.refunded. Also called for a payment whose
   * sale the app refused (status refund_needed): nothing was sold, so there is nothing to undo.
   */
  refundQuestion?: (checkout: CheckoutSummary, amountCents: number, leftCents: number) => RefundQuestion | null
  /**
   * The app's second step, when its authorize.stepUp refused an approve or send (e.g. a passkey check):
   * resolve true once done and the action is tried once more, false to leave it.
   */
  onStepUp?: (action: 'approve' | 'send') => Promise<boolean>
  /**
   * The app's `cancelVerifying` (from payments.adminApi()), e.g. `api.paymentsAdmin.cancelVerifying`: admins can then cancel
   * a payment waiting on small deposits. Left out: no such button. Given by itself, as `api` can't tell what the app
   * exports (Convex's generated api answers any name).
   */
  cancelVerifying?: CancelVerifyingRef
  /** The tab shown, for an app that keeps it in its URL; the page keeps its own when left out. Default 'todo'. */
  tab?: PaymentsTab
  /** Called when the admin picks a tab. */
  onTabChange?: (tab: PaymentsTab) => void
}

/** The page's tabs: refunds and issues to act on, then payments by how they ended. */
export type PaymentsTab = 'todo' | 'paid' | 'failed' | 'verifying' | 'processing' | 'abandoned'

/** A question the app asks before a refund, e.g. whether to put the item back on sale. */
export interface RefundQuestion {
  /** The hostData key the answer is kept under, e.g. 'relist': non-empty printable ASCII, not starting with `$`. */
  key: string
  /** The question, naming what it is about. */
  label: ReactNode
  /** The answers. None is chosen until the admin picks one, so nothing is decided for them. */
  options: { value: string; label: string }[]
}

/** The props every row needs. */
interface Shared {
  api: PaymentsAdminApi
  args: { auth?: PaymentsAuth }
  skipApproval: boolean
  /** An admin: approves, sends and closes refunds, and acts on issues. Otherwise (authorize.request) the page only asks for refunds. */
  admin: boolean
  refLink?: PaymentsAdminPageProps['refLink']
  refundQuestion?: PaymentsAdminPageProps['refundQuestion']
  cancelVerifying?: CancelVerifyingRef
  /** Runs an approve or send, asking the app's second step and trying once more when the server wants it. */
  stepped: <R>(action: 'approve' | 'send', fn: () => Promise<R>) => Promise<R>
}

const hasCode = (err: unknown, code: string) => err instanceof ConvexError && typeof err.data === 'object' && err.data !== null && (err.data as { code?: unknown }).code === code
const isStepUp = (err: unknown) => hasCode(err, 'step_up')

export function PaymentsAdminPage(props: PaymentsAdminPageProps) {
  // Left out rather than sent as undefined, so an app on Convex auth sends no `auth` at all.
  const args = props.auth === undefined ? {} : { auth: props.auth }
  const access = useQuery(props.api.access, args)
  if (access === undefined) return <Hint>Loading…</Hint>
  if (access === null) return <Note>Only those the app lets see payments can use this page.</Note>
  // Whether a refund waits for approval is the server's adminApi({ skipApproval }), read from access, so the
  // page can't offer a send the server would refuse as unapproved, or ask for an approval it doesn't need.
  return <Page {...props} args={args} admin={access.level === 'admin'} skipApproval={access.skipApproval} />
}

function Page({
  api,
  args,
  admin,
  skipApproval,
  refLink,
  refundQuestion,
  cancelVerifying,
  onStepUp,
  pageSize = 20,
  ...p
}: PaymentsAdminPageProps & { args: { auth?: PaymentsAuth }; admin: boolean; skipApproval: boolean }) {
  const [ownTab, setOwnTab] = useState<PaymentsTab>('todo')
  const tab = p.tab ?? ownTab
  const choose = (t: PaymentsTab) => {
    setOwnTab(t)
    p.onTabChange?.(t)
  }
  const stepped = async <R,>(action: 'approve' | 'send', fn: () => Promise<R>): Promise<R> => {
    try {
      return await fn()
    } catch (err) {
      if (!isStepUp(err) || !onStepUp || !(await onStepUp(action))) throw err
      return await fn()
    }
  }
  const shared: Shared = { api, args, skipApproval, admin, refLink, refundQuestion, cancelVerifying, stepped }
  const refunds = useQuery(api.openRefunds, args)
  const todo = useQuery(api.openCount, args)
  const panelId = useId()
  return (
    <div className="flex flex-col gap-6">
      <Tabs tab={tab} todo={todo} panelId={panelId} onChoose={choose} />
      <div id={panelId} role="tabpanel" className="flex flex-col gap-8">
        {tab === 'todo' ? (
          <>
            <OpenRefunds shared={shared} refunds={refunds} />
            <Issues shared={shared} pageSize={pageSize} />
          </>
        ) : tab === 'paid' ? (
          <>
            <Owed shared={shared} refunds={refunds} pageSize={pageSize} />
            <Paid shared={shared} refunds={refunds} pageSize={pageSize} />
          </>
        ) : (
          <Ended key={tab} shared={shared} status={tab} pageSize={pageSize} />
        )}
      </div>
    </div>
  )
}

const TABS: { id: PaymentsTab; label: string }[] = [
  { id: 'todo', label: 'To do' },
  { id: 'paid', label: 'Paid' },
  { id: 'failed', label: 'Failed' },
  { id: 'verifying', label: 'Waiting for bank check' },
  { id: 'processing', label: 'On the way' },
  { id: 'abandoned', label: 'Abandoned' },
]

function Tabs({ tab, todo, panelId, onChoose }: { tab: PaymentsTab; todo: number | undefined; panelId: string; onChoose: (tab: PaymentsTab) => void }) {
  return (
    <div role="tablist" aria-label="Payments" className="flex flex-wrap gap-1 border-b">
      {TABS.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={t.id === tab}
          aria-controls={panelId}
          onClick={() => onChoose(t.id)}
          className={cn(
            '-mb-px flex items-center gap-1.5 border-b-2 px-3 py-1.5 text-sm transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
            t.id === tab ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          {t.label}
          {t.id === 'todo' && todo !== undefined && todo > 0 && <span className="rounded-full bg-primary px-1.5 text-xs font-medium text-primary-foreground tabular-nums">{todo}</span>}
        </button>
      ))}
    </div>
  )
}

const PROCESSORS: Record<string, string> = { stripe: 'Stripe', paypal: 'PayPal' }
const METHODS: Record<string, string> = { card: 'card', ach: 'bank transfer', paypal: 'PayPal' }
const processorName = (p: string | null | undefined) => (p ? (PROCESSORS[p] ?? p) : 'the processor')

const STATUS: Record<OpenRefund['status'], string> = {
  requested: 'Waiting for approval',
  approved: 'Approved, not sent yet',
  sending: 'Sending',
  failed: 'Failed',
  sent: 'Sent',
  manual: 'Refunded elsewhere',
  dismissed: 'Not refunded',
}

const ISSUES: Record<PaymentIssue['kind'], string> = {
  missing_here: 'At the processor, not here',
  missing_there: 'Here, not at the processor',
  amount_differs: 'Amounts differ',
  status_differs: 'Status differs',
  dispute: 'Dispute',
  callback_failed: 'The app couldn’t record it',
  charge_unknown: 'Charge with an unknown outcome',
  schedule_error: 'A schedule’s charge couldn’t be made',
  webhook_refused: 'Webhook refused',
}

/** The app's notes on a refund, as "key: value" pairs. */
const notesText = (hostData: Record<string, string> | null) =>
  hostData
    ? Object.entries(hostData)
        .map(([k, val]) => `${k}: ${val}`)
        .join(' · ')
    : ''

const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function Muted({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('block text-xs text-muted-foreground', className)}>{children}</span>
}

/** Who paid, for what, and how. */
function Payment({ checkout, refLink }: { checkout: CheckoutSummary; refLink: Shared['refLink'] }) {
  const link = refLink?.(checkout.ref, checkout) ?? null
  return (
    <div className="min-w-56 flex-1">
      <span className="block">{link ?? checkout.description}</span>
      {link !== null && <Muted>{checkout.description}</Muted>}
      <Muted>
        {checkout.payer.name ? `${checkout.payer.name} · ${checkout.payer.email}` : checkout.payer.email} · {when(checkout.createdAt)}
      </Muted>
      <Muted>
        {processorName(checkout.processor)}
        {` ${METHODS[checkout.method] ?? checkout.method}`}
        {checkout.paymentRef && <span className="font-mono break-all"> {checkout.paymentRef}</span>}
      </Muted>
    </div>
  )
}

/** Sends a refund and turns the processor saying no into an error to show by the row. */
async function send(sendRefund: (a: { auth?: PaymentsAuth; refundId: string }) => Promise<{ status: string; error: string | null } | null>, args: Shared['args'], refundId: string) {
  const result = await sendRefund({ ...args, refundId })
  if (result?.status === 'failed') throw new Error(result.error ?? 'The processor refused the refund.')
}

// ── Refunds to do ─────────────────────────────────────────────────────────────────────────────────

function OpenRefunds({ shared, refunds }: { shared: Shared; refunds: OpenRefund[] | undefined }) {
  return (
    <Section title="Refunds to do" hint="Money owed back: payments that arrived for something that couldn’t be sold, and refunds asked for below.">
      {refunds === undefined ? (
        <Hint>Loading…</Hint>
      ) : refunds.length === 0 ? (
        <Hint>Nothing to refund right now.</Hint>
      ) : (
        <Rows>
          {refunds.map((r) => (
            <RefundRow key={r.id} shared={shared} refund={r} />
          ))}
        </Rows>
      )}
    </Section>
  )
}

/** What a refund is: the payment, the amount, why, and where it stands. */
function RefundDetails({ refund, refLink }: { refund: OpenRefund; refLink: Shared['refLink'] }) {
  const c = refund.checkout
  return (
    <div className="flex flex-wrap items-start gap-3">
      {c ? <Payment checkout={c} refLink={refLink} /> : <div className="min-w-56 flex-1">A payment that is no longer here</div>}
      <div className="w-40">
        <span className="block font-medium">{dollars(refund.amountCents)}</span>
        {c && c.paidCents !== null && <Muted>of {dollars(c.paidCents)} paid</Muted>}
      </div>
      <div className="min-w-48 flex-1">
        <span className="block">{refund.reason}</span>
        <Muted>
          {STATUS[refund.status]}
          {refund.origin === 'needed' && ' · the app couldn’t make the sale'}
          {refund.requestedBy && ` · asked by ${refund.requestedBy}`}
          {refund.approvedBy && ` · approved by ${refund.approvedBy}`} · {when(refund.createdAt)}
        </Muted>
        {refund.hostData && <Muted>{notesText(refund.hostData)}</Muted>}
        {refund.error && <span className="block text-xs text-destructive">{refund.error}</span>}
      </div>
    </div>
  )
}

/** Closing a refund without sending it: refunded elsewhere ('manual') or not refunded ('dismiss'), with an optional note. */
function CloseRefund(a: { closing: 'manual' | 'dismiss'; processor: string; busy: boolean; onClose: (note: string) => Promise<void>; onCancel: () => void }) {
  const [note, setNote] = useState('')
  const noteId = useId()
  return (
    <div className="flex flex-wrap items-end gap-2">
      {a.closing === 'manual' && <Hint className="basis-full">Only when it was already refunded outside this page, e.g. in {a.processor}’s dashboard. Nothing is sent.</Hint>}
      {a.closing === 'dismiss' && <Hint className="basis-full">The payment stays in the Paid tab, where a refund can be asked for again.</Hint>}
      <Field label={a.closing === 'manual' ? 'How it was refunded (optional)' : 'Why not (optional)'} htmlFor={noteId} className="min-w-64 flex-1">
        <Input id={noteId} value={note} onChange={(e) => setNote(e.target.value)} disabled={a.busy} />
      </Field>
      <Button variant="default" disabled={a.busy} onClick={() => void a.onClose(note)}>
        {a.closing === 'manual' ? 'Mark refunded' : 'Don’t refund'}
      </Button>
      <Button variant="ghost" disabled={a.busy} onClick={a.onCancel}>
        Cancel
      </Button>
    </div>
  )
}

function RefundRow({ shared, refund }: { shared: Shared; refund: OpenRefund }) {
  const { api, args, skipApproval, refLink, admin, stepped } = shared
  const approveRefund = useMutation(api.approveRefund)
  const sendRefund = useAction(api.sendRefund)
  const markRefundedManually = useMutation(api.markRefundedManually)
  const dismissRefund = useMutation(api.dismissRefund)
  const { error, run, busy } = useSaver()
  const [closing, setClosing] = useState<'manual' | 'dismiss' | null>(null)
  const processor = processorName(refund.checkout?.processor)
  const needsApproval = refund.status === 'requested' && !skipApproval
  const close = async (how: 'manual' | 'dismiss', note: string) => {
    const ok = await run(() =>
      how === 'manual' ? markRefundedManually({ ...args, refundId: refund.id, note: note.trim() || undefined }) : dismissRefund({ ...args, refundId: refund.id, note: note.trim() || undefined }),
    )
    if (ok) setClosing(null)
  }

  return (
    <li className="flex flex-col gap-2 px-3 py-2 text-sm">
      <RefundDetails refund={refund} refLink={refLink} />
      {refund.status === 'sending' ? (
        <Hint>Waiting for {processor}’s answer. It is asked again automatically.</Hint>
      ) : !admin ? (
        <Hint>An admin approves and sends refunds.</Hint>
      ) : closing ? (
        <CloseRefund key={closing} closing={closing} processor={processor} busy={busy} onClose={(note) => close(closing, note)} onCancel={() => setClosing(null)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          {needsApproval ? (
            <Button variant="default" disabled={busy} onClick={() => void run(() => stepped('approve', () => approveRefund({ ...args, refundId: refund.id })))}>
              Approve
            </Button>
          ) : (
            <ConfirmButton
              disabled={busy}
              confirmLabel={`Send ${dollars(refund.amountCents)} back via ${processor}?`}
              onConfirm={() => run(() => stepped('send', () => send(sendRefund, args, refund.id)))}
            >
              {refund.status === 'failed' ? 'Try again' : `Refund via ${processor}`}
            </ConfirmButton>
          )}
          <Button variant="ghost" disabled={busy} onClick={() => setClosing('manual')}>
            Refunded elsewhere
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => setClosing('dismiss')}>
            Don’t refund
          </Button>
        </div>
      )}
      <ErrorNote error={error} />
    </li>
  )
}

// ── Paid ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * Money that arrived for a sale the app refused (refund_needed) and wasn't all sent back: once someone chose "Don't
 * refund", this is the only place that shows it is still held. Not there while there is none. The server lists
 * the ones refunded in full too, so a page may hold only those and still have more to load.
 */
function Owed({ shared, refunds, pageSize }: { shared: Shared; refunds: OpenRefund[] | undefined; pageSize: number }) {
  const { results, status, loadMore } = usePaginatedQuery(shared.api.byStatus, { ...shared.args, status: 'refund_needed' }, { initialNumItems: pageSize })
  const owed = results.filter((c) => !refundedInFull(c))
  if (owed.length === 0 && status !== 'CanLoadMore' && status !== 'LoadingMore') return null
  return (
    <Section
      title="Paid, but the sale couldn’t be made"
      hint="Money owed back: it arrived for something the app couldn’t sell. Newest first. What is left and not in Refunds to do is still held; ask for its refund here."
    >
      {owed.length === 0 ? (
        <Hint>The newest ones were refunded in full.</Hint>
      ) : (
        <Rows>
          {owed.map((c) => (
            <CheckoutRow key={c.id} shared={shared} checkout={c} refunds={refunds} />
          ))}
        </Rows>
      )}
      {status === 'CanLoadMore' && (
        <Button className="self-start" onClick={() => loadMore(pageSize)}>
          Show more
        </Button>
      )}
    </Section>
  )
}

function Paid({ shared, refunds, pageSize }: { shared: Shared; refunds: OpenRefund[] | undefined; pageSize: number }) {
  const { results, status, loadMore } = usePaginatedQuery(shared.api.byStatus, { ...shared.args, status: 'paid' }, { initialNumItems: pageSize })
  return (
    <Section title="Paid" hint="Payments that went through, newest first, each refundable in full or in part. Leave the amount blank to refund everything left.">
      {status === 'LoadingFirstPage' ? (
        <Hint>Loading…</Hint>
      ) : results.length === 0 ? (
        <Hint>No paid payments yet.</Hint>
      ) : (
        <Rows>
          {results.map((c) => (
            <CheckoutRow key={c.id} shared={shared} checkout={c} refunds={refunds} />
          ))}
        </Rows>
      )}
      {status === 'CanLoadMore' && (
        <Button className="self-start" onClick={() => loadMore(pageSize)}>
          Show more
        </Button>
      )}
    </Section>
  )
}

const refundedInFull = (c: CheckoutSummary) => c.refundedCents > 0 && c.refundedCents >= (c.paidCents ?? 0)

/** What was paid, refunded and is left to refund. */
function PaidColumn({ checkout, refunds, left, allHeld }: { checkout: CheckoutSummary; refunds: OpenRefund[] | undefined; left: number; allHeld: boolean }) {
  const allReturned = refundedInFull(checkout)
  return (
    <div className="w-36">
      <span className="block">{dollars(checkout.paidCents ?? 0)} paid</span>
      {allReturned ? <Muted>refunded in full</Muted> : checkout.refundedCents > 0 && <Muted>{dollars(checkout.refundedCents)} refunded</Muted>}
      {refunds && !allReturned && <Muted>{allHeld ? 'the rest is in Refunds to do' : `${dollars(left)} left`}</Muted>}
    </div>
  )
}

/** The app's question before a refund, as radio buttons; none is chosen until the admin picks one. */
function QuestionField({ question, answered, busy, onAnswer }: { question: RefundQuestion; answered: string | null; busy: boolean; onAnswer: (value: string) => void }) {
  const name = useId()
  return (
    // Before the button, so the button an answer unlocks is the next thing to tab to.
    <fieldset className="flex basis-full flex-wrap items-center gap-x-4 gap-y-1" disabled={busy}>
      <legend className="mb-1 basis-full">{question.label}</legend>
      {question.options.map((o) => (
        <label key={o.value} className="flex items-center gap-1.5">
          <input type="radio" name={name} value={o.value} checked={answered === o.value} onChange={() => onAnswer(o.value)} />
          {o.label}
        </label>
      ))}
    </fieldset>
  )
}

/** The answer given to this question, if it still is one of its options: changing the amount can change the question. */
const answerTo = (question: RefundQuestion | null, answer: { key: string; value: string } | null) =>
  question && answer?.key === question.key && question.options.some((o) => o.value === answer.value) ? answer.value : null

/**
 * Asks for a refund of a checkout, then sends it when approval is skipped. Two steps, and `recorded` runs as soon as the
 * refund is recorded (the form clears): if sending then fails, the refund is already in Refunds to do, and a form still
 * filled in would invite a second refund of the same money.
 */
function useRequestRefund(shared: Shared, checkout: CheckoutSummary) {
  const { api, args, admin, stepped } = shared
  // Someone who may only ask (authorize.request) asks; an admin sends at once when approval is skipped.
  const skipApproval = shared.skipApproval && admin
  const requestRefund = useMutation(api.requestRefund)
  const sendRefund = useAction(api.sendRefund)
  const { error, run, busy } = useSaver()
  const [asked, setAsked] = useState<string | null>(null)

  const refund = async (cents: number, o: { reason: string; hostData?: Record<string, string> }, recorded: () => void) => {
    setAsked(null)
    let refundId: string | null = null
    const ok = await run(async () => {
      refundId = await requestRefund({ ...args, checkoutId: checkout.id, amountCents: cents, reason: o.reason.trim() || 'Refunded by an admin', ...(o.hostData ? { hostData: o.hostData } : {}) })
    })
    if (!ok || refundId === null) return
    recorded()
    if (!skipApproval) return setAsked(admin ? 'Asked for. It is in Refunds to do, waiting for approval.' : 'Asked for. An admin will approve and send it.')
    const id: string = refundId
    const sent = await run(() => stepped('send', () => send(sendRefund, args, id)))
    if (!sent) setAsked('The refund is recorded but wasn’t sent. Finish it in Refunds to do.')
  }
  return { skipApproval, error, busy, asked, refund }
}

function CheckoutRow({ shared, checkout, refunds }: { shared: Shared; checkout: CheckoutSummary; refunds: OpenRefund[] | undefined }) {
  const { refLink, refundQuestion } = shared
  const { skipApproval, error, busy, asked, refund } = useRequestRefund(shared, checkout)
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [answer, setAnswer] = useState<{ key: string; value: string } | null>(null)
  const amountId = useId()
  const reasonId = useId()
  const amountErrorId = useId()
  const questionHintId = useId()
  // Until the open refunds load, what they hold is unknown, so nothing can be refunded yet.
  const left = refunds ? refundableCents(checkout, refunds) : 0
  const parsed = parseRefundAmount(amount, left)
  const processor = processorName(checkout.processor)
  const question = parsed.ok ? (refundQuestion?.(checkout, parsed.cents, left) ?? null) : null
  const answered = answerTo(question, answer)
  const hostData = question && answered !== null ? { [question.key]: answered } : undefined
  const answerLabel = question?.options.find((o) => o.value === answered)?.label
  // Open refunds hold all that is left: they are sent (or dropped) in Refunds to do, so this row offers nothing.
  const allHeld = refunds !== undefined && left < 1

  const clear = () => {
    setAmount('')
    setReason('')
    setAnswer(null)
  }

  return (
    <li className="flex flex-col gap-2 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-end gap-3">
        <Payment checkout={checkout} refLink={refLink} />
        <PaidColumn checkout={checkout} refunds={refunds} left={left} allHeld={allHeld} />
        {!allHeld && (
          <>
            <Field label="Amount ($)" htmlFor={amountId}>
              <Input
                id={amountId}
                className="w-28"
                inputMode="decimal"
                placeholder={left > 0 ? centsToDecimal(left) : ''}
                value={amount}
                disabled={busy || left < 1}
                aria-invalid={amount.trim() !== '' && !parsed.ok}
                aria-describedby={amountErrorId}
                onChange={(e) => setAmount(e.target.value)}
              />
            </Field>
            <Field label="Reason" htmlFor={reasonId} className="min-w-48 flex-1">
              <Input id={reasonId} value={reason} disabled={busy || left < 1} placeholder="Refunded by an admin" onChange={(e) => setReason(e.target.value)} />
            </Field>
            {question && <QuestionField question={question} answered={answered} busy={busy} onAnswer={(value) => setAnswer({ key: question.key, value })} />}
            {parsed.ok && (!question || answered !== null) ? (
              <ConfirmButton
                disabled={busy}
                confirmLabel={`${skipApproval ? `Send ${dollars(parsed.cents)} back via ${processor}?` : `Ask to refund ${dollars(parsed.cents)}?`}${answerLabel ? ` (${answerLabel})` : ''}`}
                onConfirm={() => refund(parsed.cents, { reason, hostData }, clear)}
              >
                Refund {dollars(parsed.cents)}
              </ConfirmButton>
            ) : (
              <Button disabled aria-describedby={question ? questionHintId : undefined}>
                {parsed.ok ? `Refund ${dollars(parsed.cents)}` : 'Refund'}
              </Button>
            )}
          </>
        )}
      </div>
      {checkout.status === 'refund_needed' && checkout.lastError && <Muted>{checkout.lastError}</Muted>}
      {question && answered === null && <Hint id={questionHintId}>Answer the question above to refund.</Hint>}
      {/* Only once something is typed: an untouched row with nothing left says so in its "left" column. Not an
          alert, which a screen reader would read out on every keystroke; the input points at it instead. */}
      <p id={amountErrorId} className="text-sm text-destructive empty:hidden">
        {!parsed.ok && amount.trim() !== '' ? parsed.error : ''}
      </p>
      {asked && <Note>{asked}</Note>}
      <ErrorNote error={error} />
    </li>
  )
}

// ── Failed, waiting for bank check, on the way, abandoned ─────────────────────────────────────────────────────────────────

const ENDED: Record<Exclude<PaymentsTab, 'todo' | 'paid'>, { title: string; hint: string; none: string }> = {
  failed: { title: 'Failed', hint: 'Payments the processor refused or that couldn’t be made, newest first, with the reason given.', none: 'No failed payments.' },
  verifying: {
    title: 'Waiting for bank check',
    hint: 'Bank payments waiting for the payer to confirm two small deposits on Stripe’s page (Stripe emails them the link), newest first. Nothing is taken until they do; Stripe gives up at the date shown.',
    none: 'No payments waiting for a bank check.',
  },
  processing: { title: 'On the way', hint: 'Bank payments started and not yet arrived, newest first. They become paid or failed by themselves.', none: 'No payments on the way.' },
  abandoned: { title: 'Abandoned', hint: 'Checkouts the payer left, that expired, or that a later try replaced, newest first. No money moved.', none: 'No abandoned checkouts.' },
}

/** What came of cancelling a payment that waited on small deposits, by the status the server answered. */
const CANCELLED: Record<string, string> = {
  abandoned: 'cancelled. Nothing was taken, and the payer can pay another way.',
  processing: 'not cancelled. The payer had confirmed the deposits, so the payment is on its way.',
  paid: 'not cancelled. The payment had gone through.',
  refund_needed: 'not cancelled. The payment had gone through, but the sale couldn’t be made; see Refunds to do.',
}

/** Gives up a payment waiting on small deposits. `onDone` gets what came of it, as the payment then leaves this list. */
function CancelVerifying({ shared, checkout, cancelRef, onDone }: { shared: Shared; checkout: CheckoutSummary; cancelRef: CancelVerifyingRef; onDone: (said: string | null) => void }) {
  const cancel = useAction(cancelRef)
  const { error, run, busy } = useSaver()
  return (
    <div className="flex basis-full flex-wrap items-center gap-2">
      <ConfirmButton
        disabled={busy}
        confirmLabel="Stop waiting and cancel it?"
        onConfirm={() =>
          run(async () => {
            onDone(null)
            const { status } = await cancel({ ...shared.args, checkoutId: checkout.id })
            onDone(`${checkout.description}: ${CANCELLED[status] ?? `not cancelled. It is now ${status}.`}`)
          })
        }
      >
        Cancel this payment
      </ConfirmButton>
      <Muted>No money has been taken. Once cancelled, the payer can pay another way.</Muted>
      <ErrorNote error={error} className="basis-full" />
    </div>
  )
}

function Ended({ shared, status, pageSize }: { shared: Shared; status: keyof typeof ENDED; pageSize: number }) {
  const { results, status: loading, loadMore } = usePaginatedQuery(shared.api.byStatus, { ...shared.args, status }, { initialNumItems: pageSize })
  const words = ENDED[status]
  const [cancelled, setCancelled] = useState<string | null>(null)
  return (
    <Section title={words.title} hint={words.hint}>
      {cancelled && <Note>{cancelled}</Note>}
      {loading === 'LoadingFirstPage' ? (
        <Hint>Loading…</Hint>
      ) : results.length === 0 ? (
        <Hint>{words.none}</Hint>
      ) : (
        <Rows>
          {results.map((c) => (
            <li key={c.id} className="flex flex-wrap items-start gap-3 px-3 py-2 text-sm">
              <Payment checkout={c} refLink={shared.refLink} />
              <div className="w-36">
                <span className="block">{dollars(c.amountCents)}</span>
                {c.settledAt !== null && <Muted>{when(c.settledAt)}</Muted>}
              </div>
              {status === 'verifying' && c.verification && <Muted className="min-w-48 flex-1">Confirm by {when(c.verification.deadline)}</Muted>}
              {status === 'verifying' &&
                shared.admin &&
                shared.cancelVerifying &&
                (c.kind === 'hosted' ? (
                  <Muted className="basis-full">Started on Stripe’s page, so it can’t be cancelled here; it ends by itself at the deadline.</Muted>
                ) : (
                  <CancelVerifying shared={shared} checkout={c} cancelRef={shared.cancelVerifying} onDone={setCancelled} />
                ))}
              {status === 'failed' && (
                <div className="min-w-48 flex-1">
                  <span className="block">{c.lastError ?? 'No reason given.'}</span>
                  {c.declineCode && <Muted className="font-mono">{c.declineCode}</Muted>}
                </div>
              )}
            </li>
          ))}
        </Rows>
      )}
      {loading === 'CanLoadMore' && (
        <Button className="self-start" onClick={() => loadMore(pageSize)}>
          Show more
        </Button>
      )}
    </Section>
  )
}

// ── Issues ────────────────────────────────────────────────────────────────────────────────────────

function Issues({ shared, pageSize }: { shared: Shared; pageSize: number }) {
  const { results, status, loadMore } = usePaginatedQuery(shared.api.issues, shared.args, { initialNumItems: pageSize })
  return (
    <Section
      title="Payment issues"
      hint="Disputes, charges whose outcome is unknown, and differences the nightly check with Stripe and PayPal found. Most resolve themselves once the difference goes away."
    >
      {status === 'LoadingFirstPage' ? (
        <Hint>Loading…</Hint>
      ) : results.length === 0 ? (
        <Hint>No open issues.</Hint>
      ) : (
        <Rows>
          {results.map((i) => (
            <IssueRow key={i.id} shared={shared} issue={i} />
          ))}
        </Rows>
      )}
      {status === 'CanLoadMore' && (
        <Button className="self-start" onClick={() => loadMore(pageSize)}>
          Show more
        </Button>
      )}
    </Section>
  )
}

function IssueRow({ shared, issue }: { shared: Shared; issue: PaymentIssue }) {
  const { api, args, admin } = shared
  const resolveIssue = useMutation(api.resolveIssue)
  const retryCharge = useMutation(api.retryCharge)
  const giveUpCharge = useAction(api.giveUpCharge)
  const { error, run, busy } = useSaver()
  const [outcome, setOutcome] = useState<string | null>(null)
  const [searchIncomplete, setSearchIncomplete] = useState(false)
  const checkoutId = issue.kind === 'charge_unknown' ? issue.checkoutId : null
  const processor = processorName(issue.processor)
  const giveUp = (id: string, force: boolean) =>
    run(async () => {
      setOutcome(null)
      try {
        const r = await giveUpCharge({ ...args, checkoutId: id, ...(force ? { force } : {}) })
        setSearchIncomplete(false)
        setOutcome(r.status === 'failed' ? 'Given up: the charge is failed and the app was told.' : `${processor} had this charge as ${r.status}; recorded that instead.`)
      } catch (err) {
        setSearchIncomplete(hasCode(err, 'search_incomplete'))
        throw err
      }
    })

  return (
    <li className="flex flex-col gap-2 px-3 py-2 text-sm">
      <div>
        <span className="block font-medium">{ISSUES[issue.kind]}</span>
        <span className="block">{issue.detail}</span>
        <Muted>
          {processorName(issue.processor)}
          {issue.paymentRef && <span className="font-mono break-all"> {issue.paymentRef}</span>} · {when(issue.openedAt)}
        </Muted>
      </div>
      {admin && (
        <div className="flex flex-wrap gap-2">
          {checkoutId && (
            <>
              <ConfirmButton
                disabled={busy}
                confirmLabel="Charge again?"
                onConfirm={() =>
                  run(async () => {
                    setOutcome(null)
                    await retryCharge({ ...args, checkoutId })
                    setOutcome('Trying the charge again.')
                  })
                }
              >
                Try the charge again
              </ConfirmButton>
              <ConfirmButton disabled={busy} confirmLabel="Give up on this charge?" onConfirm={() => giveUp(checkoutId, false)}>
                Give up
              </ConfirmButton>
              {searchIncomplete && (
                <ConfirmButton disabled={busy} confirmLabel="Not in PayPal: give up?" onConfirm={() => giveUp(checkoutId, true)}>
                  Give up anyway
                </ConfirmButton>
              )}
            </>
          )}
          <Button disabled={busy} onClick={() => void run(() => resolveIssue({ ...args, issueId: issue.id }))}>
            Mark resolved
          </Button>
        </div>
      )}
      {checkoutId && admin && <Hint>Both are safe if the first try went through: {processor} is asked first, and a charge it has as paid is recorded as paid.</Hint>}
      {outcome && <Note>{outcome}</Note>}
      <ErrorNote error={error} />
    </li>
  )
}
