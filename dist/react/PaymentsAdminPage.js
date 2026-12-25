import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
// Admin → Payments: refunds waiting on someone, paid payments to refund in full or in part, and the
// issues the library found (differences from the processors, disputes, failed callbacks, charges whose
// outcome is unknown). Over the app's payments.adminApi() functions; every action waits for the server
// and the lists follow from the queries, so no amount on the page is ever a guess.
import { useAction, useMutation, usePaginatedQuery, useQuery } from 'convex/react';
import { ConvexError } from 'convex/values';
import { useId, useState } from 'react';
import { centsToDecimal, dollars } from '../core/money.js';
import { parseRefundAmount, refundableCents } from './refundAmount.js';
import { Button, cn, ConfirmButton, ErrorNote, Field, Hint, Input, Note, Rows, Section } from './ui.js';
import { useSaver } from './useSaver.js';
const hasCode = (err, code) => err instanceof ConvexError && typeof err.data === 'object' && err.data !== null && err.data.code === code;
const isStepUp = (err) => hasCode(err, 'step_up');
export function PaymentsAdminPage(props) {
    // Left out rather than sent as undefined, so an app on Convex auth sends no `auth` at all.
    const args = props.auth === undefined ? {} : { auth: props.auth };
    const access = useQuery(props.api.access, args);
    if (access === undefined)
        return _jsx(Hint, { children: "Loading\u2026" });
    if (access === null)
        return _jsx(Note, { children: "Only those the app lets see payments can use this page." });
    // Whether a refund waits for approval is the server's adminApi({ skipApproval }), read from access, so the
    // page can't offer a send the server would refuse as unapproved, or ask for an approval it doesn't need.
    return _jsx(Page, { ...props, args: args, admin: access.level === 'admin', skipApproval: access.skipApproval });
}
function Page({ api, args, admin, skipApproval, refLink, refundQuestion, cancelVerifying, onStepUp, pageSize = 20, ...p }) {
    const [ownTab, setOwnTab] = useState('todo');
    const tab = p.tab ?? ownTab;
    const choose = (t) => {
        setOwnTab(t);
        p.onTabChange?.(t);
    };
    const stepped = async (action, fn) => {
        try {
            return await fn();
        }
        catch (err) {
            if (!isStepUp(err) || !onStepUp || !(await onStepUp(action)))
                throw err;
            return await fn();
        }
    };
    const shared = { api, args, skipApproval, admin, refLink, refundQuestion, cancelVerifying, stepped };
    const refunds = useQuery(api.openRefunds, args);
    const todo = useQuery(api.openCount, args);
    const panelId = useId();
    return (_jsxs("div", { className: "flex flex-col gap-6", children: [_jsx(Tabs, { tab: tab, todo: todo, panelId: panelId, onChoose: choose }), _jsx("div", { id: panelId, role: "tabpanel", className: "flex flex-col gap-8", children: tab === 'todo' ? (_jsxs(_Fragment, { children: [_jsx(OpenRefunds, { shared: shared, refunds: refunds }), _jsx(Issues, { shared: shared, pageSize: pageSize })] })) : tab === 'paid' ? (_jsxs(_Fragment, { children: [_jsx(Owed, { shared: shared, refunds: refunds, pageSize: pageSize }), _jsx(Paid, { shared: shared, refunds: refunds, pageSize: pageSize })] })) : (_jsx(Ended, { shared: shared, status: tab, pageSize: pageSize }, tab)) })] }));
}
const TABS = [
    { id: 'todo', label: 'To do' },
    { id: 'paid', label: 'Paid' },
    { id: 'failed', label: 'Failed' },
    { id: 'verifying', label: 'Waiting for bank check' },
    { id: 'processing', label: 'On the way' },
    { id: 'abandoned', label: 'Abandoned' },
];
function Tabs({ tab, todo, panelId, onChoose }) {
    return (_jsx("div", { role: "tablist", "aria-label": "Payments", className: "flex flex-wrap gap-1 border-b", children: TABS.map((t) => (_jsxs("button", { type: "button", role: "tab", "aria-selected": t.id === tab, "aria-controls": panelId, onClick: () => onChoose(t.id), className: cn('-mb-px flex items-center gap-1.5 border-b-2 px-3 py-1.5 text-sm transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50', t.id === tab ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'), children: [t.label, t.id === 'todo' && todo !== undefined && todo > 0 && _jsx("span", { className: "rounded-full bg-primary px-1.5 text-xs font-medium text-primary-foreground tabular-nums", children: todo })] }, t.id))) }));
}
const PROCESSORS = { stripe: 'Stripe', paypal: 'PayPal' };
const METHODS = { card: 'card', ach: 'bank transfer', paypal: 'PayPal' };
const processorName = (p) => (p ? (PROCESSORS[p] ?? p) : 'the processor');
const STATUS = {
    requested: 'Waiting for approval',
    approved: 'Approved, not sent yet',
    sending: 'Sending',
    failed: 'Failed',
    sent: 'Sent',
    manual: 'Refunded elsewhere',
    dismissed: 'Not refunded',
};
const ISSUES = {
    missing_here: 'At the processor, not here',
    missing_there: 'Here, not at the processor',
    amount_differs: 'Amounts differ',
    status_differs: 'Status differs',
    dispute: 'Dispute',
    callback_failed: 'The app couldn’t record it',
    charge_unknown: 'Charge with an unknown outcome',
    schedule_error: 'A schedule’s charge couldn’t be made',
    webhook_refused: 'Webhook refused',
};
/** The app's notes on a refund, as "key: value" pairs. */
const notesText = (hostData) => hostData
    ? Object.entries(hostData)
        .map(([k, val]) => `${k}: ${val}`)
        .join(' · ')
    : '';
const when = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
function Muted({ children, className }) {
    return _jsx("span", { className: cn('block text-xs text-muted-foreground', className), children: children });
}
/** Who paid, for what, and how. */
function Payment({ checkout, refLink }) {
    const link = refLink?.(checkout.ref, checkout) ?? null;
    return (_jsxs("div", { className: "min-w-56 flex-1", children: [_jsx("span", { className: "block", children: link ?? checkout.description }), link !== null && _jsx(Muted, { children: checkout.description }), _jsxs(Muted, { children: [checkout.payer.name ? `${checkout.payer.name} · ${checkout.payer.email}` : checkout.payer.email, " \u00B7 ", when(checkout.createdAt)] }), _jsxs(Muted, { children: [processorName(checkout.processor), ` ${METHODS[checkout.method] ?? checkout.method}`, checkout.paymentRef && _jsxs("span", { className: "font-mono break-all", children: [" ", checkout.paymentRef] })] })] }));
}
/** Sends a refund and turns the processor saying no into an error to show by the row. */
async function send(sendRefund, args, refundId) {
    const result = await sendRefund({ ...args, refundId });
    if (result?.status === 'failed')
        throw new Error(result.error ?? 'The processor refused the refund.');
}
// ── Refunds to do ─────────────────────────────────────────────────────────────────────────────────
function OpenRefunds({ shared, refunds }) {
    return (_jsx(Section, { title: "Refunds to do", hint: "Money owed back: payments that arrived for something that couldn\u2019t be sold, and refunds asked for below.", children: refunds === undefined ? (_jsx(Hint, { children: "Loading\u2026" })) : refunds.length === 0 ? (_jsx(Hint, { children: "Nothing to refund right now." })) : (_jsx(Rows, { children: refunds.map((r) => (_jsx(RefundRow, { shared: shared, refund: r }, r.id))) })) }));
}
/** What a refund is: the payment, the amount, why, and where it stands. */
function RefundDetails({ refund, refLink }) {
    const c = refund.checkout;
    return (_jsxs("div", { className: "flex flex-wrap items-start gap-3", children: [c ? _jsx(Payment, { checkout: c, refLink: refLink }) : _jsx("div", { className: "min-w-56 flex-1", children: "A payment that is no longer here" }), _jsxs("div", { className: "w-40", children: [_jsx("span", { className: "block font-medium", children: dollars(refund.amountCents) }), c && c.paidCents !== null && _jsxs(Muted, { children: ["of ", dollars(c.paidCents), " paid"] })] }), _jsxs("div", { className: "min-w-48 flex-1", children: [_jsx("span", { className: "block", children: refund.reason }), _jsxs(Muted, { children: [STATUS[refund.status], refund.origin === 'needed' && ' · the app couldn’t make the sale', refund.requestedBy && ` · asked by ${refund.requestedBy}`, refund.approvedBy && ` · approved by ${refund.approvedBy}`, " \u00B7 ", when(refund.createdAt)] }), refund.hostData && _jsx(Muted, { children: notesText(refund.hostData) }), refund.error && _jsx("span", { className: "block text-xs text-destructive", children: refund.error })] })] }));
}
/** Closing a refund without sending it: refunded elsewhere ('manual') or not refunded ('dismiss'), with an optional note. */
function CloseRefund(a) {
    const [note, setNote] = useState('');
    const noteId = useId();
    return (_jsxs("div", { className: "flex flex-wrap items-end gap-2", children: [a.closing === 'manual' && _jsxs(Hint, { className: "basis-full", children: ["Only when it was already refunded outside this page, e.g. in ", a.processor, "\u2019s dashboard. Nothing is sent."] }), a.closing === 'dismiss' && _jsx(Hint, { className: "basis-full", children: "The payment stays in the Paid tab, where a refund can be asked for again." }), _jsx(Field, { label: a.closing === 'manual' ? 'How it was refunded (optional)' : 'Why not (optional)', htmlFor: noteId, className: "min-w-64 flex-1", children: _jsx(Input, { id: noteId, value: note, onChange: (e) => setNote(e.target.value), disabled: a.busy }) }), _jsx(Button, { variant: "default", disabled: a.busy, onClick: () => void a.onClose(note), children: a.closing === 'manual' ? 'Mark refunded' : 'Don’t refund' }), _jsx(Button, { variant: "ghost", disabled: a.busy, onClick: a.onCancel, children: "Cancel" })] }));
}
function RefundRow({ shared, refund }) {
    const { api, args, skipApproval, refLink, admin, stepped } = shared;
    const approveRefund = useMutation(api.approveRefund);
    const sendRefund = useAction(api.sendRefund);
    const markRefundedManually = useMutation(api.markRefundedManually);
    const dismissRefund = useMutation(api.dismissRefund);
    const { error, run, busy } = useSaver();
    const [closing, setClosing] = useState(null);
    const processor = processorName(refund.checkout?.processor);
    const needsApproval = refund.status === 'requested' && !skipApproval;
    const close = async (how, note) => {
        const ok = await run(() => how === 'manual' ? markRefundedManually({ ...args, refundId: refund.id, note: note.trim() || undefined }) : dismissRefund({ ...args, refundId: refund.id, note: note.trim() || undefined }));
        if (ok)
            setClosing(null);
    };
    return (_jsxs("li", { className: "flex flex-col gap-2 px-3 py-2 text-sm", children: [_jsx(RefundDetails, { refund: refund, refLink: refLink }), refund.status === 'sending' ? (_jsxs(Hint, { children: ["Waiting for ", processor, "\u2019s answer. It is asked again automatically."] })) : !admin ? (_jsx(Hint, { children: "An admin approves and sends refunds." })) : closing ? (_jsx(CloseRefund, { closing: closing, processor: processor, busy: busy, onClose: (note) => close(closing, note), onCancel: () => setClosing(null) }, closing)) : (_jsxs("div", { className: "flex flex-wrap gap-2", children: [needsApproval ? (_jsx(Button, { variant: "default", disabled: busy, onClick: () => void run(() => stepped('approve', () => approveRefund({ ...args, refundId: refund.id }))), children: "Approve" })) : (_jsx(ConfirmButton, { disabled: busy, confirmLabel: `Send ${dollars(refund.amountCents)} back via ${processor}?`, onConfirm: () => run(() => stepped('send', () => send(sendRefund, args, refund.id))), children: refund.status === 'failed' ? 'Try again' : `Refund via ${processor}` })), _jsx(Button, { variant: "ghost", disabled: busy, onClick: () => setClosing('manual'), children: "Refunded elsewhere" }), _jsx(Button, { variant: "ghost", disabled: busy, onClick: () => setClosing('dismiss'), children: "Don\u2019t refund" })] })), _jsx(ErrorNote, { error: error })] }));
}
// ── Paid ──────────────────────────────────────────────────────────────────────────────────────────
/**
 * Money that arrived for a sale the app refused (refund_needed) and wasn't all sent back: once someone chose "Don't
 * refund", this is the only place that shows it is still held. Not there while there is none. The server lists
 * the ones refunded in full too, so a page may hold only those and still have more to load.
 */
function Owed({ shared, refunds, pageSize }) {
    const { results, status, loadMore } = usePaginatedQuery(shared.api.byStatus, { ...shared.args, status: 'refund_needed' }, { initialNumItems: pageSize });
    const owed = results.filter((c) => !refundedInFull(c));
    if (owed.length === 0 && status !== 'CanLoadMore' && status !== 'LoadingMore')
        return null;
    return (_jsxs(Section, { title: "Paid, but the sale couldn\u2019t be made", hint: "Money owed back: it arrived for something the app couldn\u2019t sell. Newest first. What is left and not in Refunds to do is still held; ask for its refund here.", children: [owed.length === 0 ? (_jsx(Hint, { children: "The newest ones were refunded in full." })) : (_jsx(Rows, { children: owed.map((c) => (_jsx(CheckoutRow, { shared: shared, checkout: c, refunds: refunds }, c.id))) })), status === 'CanLoadMore' && (_jsx(Button, { className: "self-start", onClick: () => loadMore(pageSize), children: "Show more" }))] }));
}
function Paid({ shared, refunds, pageSize }) {
    const { results, status, loadMore } = usePaginatedQuery(shared.api.byStatus, { ...shared.args, status: 'paid' }, { initialNumItems: pageSize });
    return (_jsxs(Section, { title: "Paid", hint: "Payments that went through, newest first, each refundable in full or in part. Leave the amount blank to refund everything left.", children: [status === 'LoadingFirstPage' ? (_jsx(Hint, { children: "Loading\u2026" })) : results.length === 0 ? (_jsx(Hint, { children: "No paid payments yet." })) : (_jsx(Rows, { children: results.map((c) => (_jsx(CheckoutRow, { shared: shared, checkout: c, refunds: refunds }, c.id))) })), status === 'CanLoadMore' && (_jsx(Button, { className: "self-start", onClick: () => loadMore(pageSize), children: "Show more" }))] }));
}
const refundedInFull = (c) => c.refundedCents > 0 && c.refundedCents >= (c.paidCents ?? 0);
/** What was paid, refunded and is left to refund. */
function PaidColumn({ checkout, refunds, left, allHeld }) {
    const allReturned = refundedInFull(checkout);
    return (_jsxs("div", { className: "w-36", children: [_jsxs("span", { className: "block", children: [dollars(checkout.paidCents ?? 0), " paid"] }), allReturned ? _jsx(Muted, { children: "refunded in full" }) : checkout.refundedCents > 0 && _jsxs(Muted, { children: [dollars(checkout.refundedCents), " refunded"] }), refunds && !allReturned && _jsx(Muted, { children: allHeld ? 'the rest is in Refunds to do' : `${dollars(left)} left` })] }));
}
/** The app's question before a refund, as radio buttons; none is chosen until the admin picks one. */
function QuestionField({ question, answered, busy, onAnswer }) {
    const name = useId();
    return (_jsxs("fieldset", { className: "flex basis-full flex-wrap items-center gap-x-4 gap-y-1", disabled: busy, children: [_jsx("legend", { className: "mb-1 basis-full", children: question.label }), question.options.map((o) => (_jsxs("label", { className: "flex items-center gap-1.5", children: [_jsx("input", { type: "radio", name: name, value: o.value, checked: answered === o.value, onChange: () => onAnswer(o.value) }), o.label] }, o.value)))] }));
}
/** The answer given to this question, if it still is one of its options: changing the amount can change the question. */
const answerTo = (question, answer) => question && answer?.key === question.key && question.options.some((o) => o.value === answer.value) ? answer.value : null;
/**
 * Asks for a refund of a checkout, then sends it when approval is skipped. Two steps, and `recorded` runs as soon as the
 * refund is recorded (the form clears): if sending then fails, the refund is already in Refunds to do, and a form still
 * filled in would invite a second refund of the same money.
 */
function useRequestRefund(shared, checkout) {
    const { api, args, admin, stepped } = shared;
    // Someone who may only ask (authorize.request) asks; an admin sends at once when approval is skipped.
    const skipApproval = shared.skipApproval && admin;
    const requestRefund = useMutation(api.requestRefund);
    const sendRefund = useAction(api.sendRefund);
    const { error, run, busy } = useSaver();
    const [asked, setAsked] = useState(null);
    const refund = async (cents, o, recorded) => {
        setAsked(null);
        let refundId = null;
        const ok = await run(async () => {
            refundId = await requestRefund({ ...args, checkoutId: checkout.id, amountCents: cents, reason: o.reason.trim() || 'Refunded by an admin', ...(o.hostData ? { hostData: o.hostData } : {}) });
        });
        if (!ok || refundId === null)
            return;
        recorded();
        if (!skipApproval)
            return setAsked(admin ? 'Asked for. It is in Refunds to do, waiting for approval.' : 'Asked for. An admin will approve and send it.');
        const id = refundId;
        const sent = await run(() => stepped('send', () => send(sendRefund, args, id)));
        if (!sent)
            setAsked('The refund is recorded but wasn’t sent. Finish it in Refunds to do.');
    };
    return { skipApproval, error, busy, asked, refund };
}
function CheckoutRow({ shared, checkout, refunds }) {
    const { refLink, refundQuestion } = shared;
    const { skipApproval, error, busy, asked, refund } = useRequestRefund(shared, checkout);
    const [amount, setAmount] = useState('');
    const [reason, setReason] = useState('');
    const [answer, setAnswer] = useState(null);
    const amountId = useId();
    const reasonId = useId();
    const amountErrorId = useId();
    const questionHintId = useId();
    // Until the open refunds load, what they hold is unknown, so nothing can be refunded yet.
    const left = refunds ? refundableCents(checkout, refunds) : 0;
    const parsed = parseRefundAmount(amount, left);
    const processor = processorName(checkout.processor);
    const question = parsed.ok ? (refundQuestion?.(checkout, parsed.cents, left) ?? null) : null;
    const answered = answerTo(question, answer);
    const hostData = question && answered !== null ? { [question.key]: answered } : undefined;
    const answerLabel = question?.options.find((o) => o.value === answered)?.label;
    // Open refunds hold all that is left: they are sent (or dropped) in Refunds to do, so this row offers nothing.
    const allHeld = refunds !== undefined && left < 1;
    const clear = () => {
        setAmount('');
        setReason('');
        setAnswer(null);
    };
    return (_jsxs("li", { className: "flex flex-col gap-2 px-3 py-2 text-sm", children: [_jsxs("div", { className: "flex flex-wrap items-end gap-3", children: [_jsx(Payment, { checkout: checkout, refLink: refLink }), _jsx(PaidColumn, { checkout: checkout, refunds: refunds, left: left, allHeld: allHeld }), !allHeld && (_jsxs(_Fragment, { children: [_jsx(Field, { label: "Amount ($)", htmlFor: amountId, children: _jsx(Input, { id: amountId, className: "w-28", inputMode: "decimal", placeholder: left > 0 ? centsToDecimal(left) : '', value: amount, disabled: busy || left < 1, "aria-invalid": amount.trim() !== '' && !parsed.ok, "aria-describedby": amountErrorId, onChange: (e) => setAmount(e.target.value) }) }), _jsx(Field, { label: "Reason", htmlFor: reasonId, className: "min-w-48 flex-1", children: _jsx(Input, { id: reasonId, value: reason, disabled: busy || left < 1, placeholder: "Refunded by an admin", onChange: (e) => setReason(e.target.value) }) }), question && _jsx(QuestionField, { question: question, answered: answered, busy: busy, onAnswer: (value) => setAnswer({ key: question.key, value }) }), parsed.ok && (!question || answered !== null) ? (_jsxs(ConfirmButton, { disabled: busy, confirmLabel: `${skipApproval ? `Send ${dollars(parsed.cents)} back via ${processor}?` : `Ask to refund ${dollars(parsed.cents)}?`}${answerLabel ? ` (${answerLabel})` : ''}`, onConfirm: () => refund(parsed.cents, { reason, hostData }, clear), children: ["Refund ", dollars(parsed.cents)] })) : (_jsx(Button, { disabled: true, "aria-describedby": question ? questionHintId : undefined, children: parsed.ok ? `Refund ${dollars(parsed.cents)}` : 'Refund' }))] }))] }), checkout.status === 'refund_needed' && checkout.lastError && _jsx(Muted, { children: checkout.lastError }), question && answered === null && _jsx(Hint, { id: questionHintId, children: "Answer the question above to refund." }), _jsx("p", { id: amountErrorId, className: "text-sm text-destructive empty:hidden", children: !parsed.ok && amount.trim() !== '' ? parsed.error : '' }), asked && _jsx(Note, { children: asked }), _jsx(ErrorNote, { error: error })] }));
}
// ── Failed, waiting for bank check, on the way, abandoned ─────────────────────────────────────────────────────────────────
const ENDED = {
    failed: { title: 'Failed', hint: 'Payments the processor refused or that couldn’t be made, newest first, with the reason given.', none: 'No failed payments.' },
    verifying: {
        title: 'Waiting for bank check',
        hint: 'Bank payments waiting for the payer to confirm two small deposits on Stripe’s page (Stripe emails them the link), newest first. Nothing is taken until they do; Stripe gives up at the date shown.',
        none: 'No payments waiting for a bank check.',
    },
    processing: { title: 'On the way', hint: 'Bank payments started and not yet arrived, newest first. They become paid or failed by themselves.', none: 'No payments on the way.' },
    abandoned: { title: 'Abandoned', hint: 'Checkouts the payer left, that expired, or that a later try replaced, newest first. No money moved.', none: 'No abandoned checkouts.' },
};
/** What came of cancelling a payment that waited on small deposits, by the status the server answered. */
const CANCELLED = {
    abandoned: 'cancelled. Nothing was taken, and the payer can pay another way.',
    processing: 'not cancelled. The payer had confirmed the deposits, so the payment is on its way.',
    paid: 'not cancelled. The payment had gone through.',
    refund_needed: 'not cancelled. The payment had gone through, but the sale couldn’t be made; see Refunds to do.',
};
/** Gives up a payment waiting on small deposits. `onDone` gets what came of it, as the payment then leaves this list. */
function CancelVerifying({ shared, checkout, cancelRef, onDone }) {
    const cancel = useAction(cancelRef);
    const { error, run, busy } = useSaver();
    return (_jsxs("div", { className: "flex basis-full flex-wrap items-center gap-2", children: [_jsx(ConfirmButton, { disabled: busy, confirmLabel: "Stop waiting and cancel it?", onConfirm: () => run(async () => {
                    onDone(null);
                    const { status } = await cancel({ ...shared.args, checkoutId: checkout.id });
                    onDone(`${checkout.description}: ${CANCELLED[status] ?? `not cancelled. It is now ${status}.`}`);
                }), children: "Cancel this payment" }), _jsx(Muted, { children: "No money has been taken. Once cancelled, the payer can pay another way." }), _jsx(ErrorNote, { error: error, className: "basis-full" })] }));
}
function Ended({ shared, status, pageSize }) {
    const { results, status: loading, loadMore } = usePaginatedQuery(shared.api.byStatus, { ...shared.args, status }, { initialNumItems: pageSize });
    const words = ENDED[status];
    const [cancelled, setCancelled] = useState(null);
    return (_jsxs(Section, { title: words.title, hint: words.hint, children: [cancelled && _jsx(Note, { children: cancelled }), loading === 'LoadingFirstPage' ? (_jsx(Hint, { children: "Loading\u2026" })) : results.length === 0 ? (_jsx(Hint, { children: words.none })) : (_jsx(Rows, { children: results.map((c) => (_jsxs("li", { className: "flex flex-wrap items-start gap-3 px-3 py-2 text-sm", children: [_jsx(Payment, { checkout: c, refLink: shared.refLink }), _jsxs("div", { className: "w-36", children: [_jsx("span", { className: "block", children: dollars(c.amountCents) }), c.settledAt !== null && _jsx(Muted, { children: when(c.settledAt) })] }), status === 'verifying' && c.verification && _jsxs(Muted, { className: "min-w-48 flex-1", children: ["Confirm by ", when(c.verification.deadline)] }), status === 'verifying' &&
                            shared.admin &&
                            shared.cancelVerifying &&
                            (c.kind === 'hosted' ? (_jsx(Muted, { className: "basis-full", children: "Started on Stripe\u2019s page, so it can\u2019t be cancelled here; it ends by itself at the deadline." })) : (_jsx(CancelVerifying, { shared: shared, checkout: c, cancelRef: shared.cancelVerifying, onDone: setCancelled }))), status === 'failed' && (_jsxs("div", { className: "min-w-48 flex-1", children: [_jsx("span", { className: "block", children: c.lastError ?? 'No reason given.' }), c.declineCode && _jsx(Muted, { className: "font-mono", children: c.declineCode })] }))] }, c.id))) })), loading === 'CanLoadMore' && (_jsx(Button, { className: "self-start", onClick: () => loadMore(pageSize), children: "Show more" }))] }));
}
// ── Issues ────────────────────────────────────────────────────────────────────────────────────────
function Issues({ shared, pageSize }) {
    const { results, status, loadMore } = usePaginatedQuery(shared.api.issues, shared.args, { initialNumItems: pageSize });
    return (_jsxs(Section, { title: "Payment issues", hint: "Disputes, charges whose outcome is unknown, and differences the nightly check with Stripe and PayPal found. Most resolve themselves once the difference goes away.", children: [status === 'LoadingFirstPage' ? (_jsx(Hint, { children: "Loading\u2026" })) : results.length === 0 ? (_jsx(Hint, { children: "No open issues." })) : (_jsx(Rows, { children: results.map((i) => (_jsx(IssueRow, { shared: shared, issue: i }, i.id))) })), status === 'CanLoadMore' && (_jsx(Button, { className: "self-start", onClick: () => loadMore(pageSize), children: "Show more" }))] }));
}
function IssueRow({ shared, issue }) {
    const { api, args, admin } = shared;
    const resolveIssue = useMutation(api.resolveIssue);
    const retryCharge = useMutation(api.retryCharge);
    const giveUpCharge = useAction(api.giveUpCharge);
    const { error, run, busy } = useSaver();
    const [outcome, setOutcome] = useState(null);
    const [searchIncomplete, setSearchIncomplete] = useState(false);
    const checkoutId = issue.kind === 'charge_unknown' ? issue.checkoutId : null;
    const processor = processorName(issue.processor);
    const giveUp = (id, force) => run(async () => {
        setOutcome(null);
        try {
            const r = await giveUpCharge({ ...args, checkoutId: id, ...(force ? { force } : {}) });
            setSearchIncomplete(false);
            setOutcome(r.status === 'failed' ? 'Given up: the charge is failed and the app was told.' : `${processor} had this charge as ${r.status}; recorded that instead.`);
        }
        catch (err) {
            setSearchIncomplete(hasCode(err, 'search_incomplete'));
            throw err;
        }
    });
    return (_jsxs("li", { className: "flex flex-col gap-2 px-3 py-2 text-sm", children: [_jsxs("div", { children: [_jsx("span", { className: "block font-medium", children: ISSUES[issue.kind] }), _jsx("span", { className: "block", children: issue.detail }), _jsxs(Muted, { children: [processorName(issue.processor), issue.paymentRef && _jsxs("span", { className: "font-mono break-all", children: [" ", issue.paymentRef] }), " \u00B7 ", when(issue.openedAt)] })] }), admin && (_jsxs("div", { className: "flex flex-wrap gap-2", children: [checkoutId && (_jsxs(_Fragment, { children: [_jsx(ConfirmButton, { disabled: busy, confirmLabel: "Charge again?", onConfirm: () => run(async () => {
                                    setOutcome(null);
                                    await retryCharge({ ...args, checkoutId });
                                    setOutcome('Trying the charge again.');
                                }), children: "Try the charge again" }), _jsx(ConfirmButton, { disabled: busy, confirmLabel: "Give up on this charge?", onConfirm: () => giveUp(checkoutId, false), children: "Give up" }), searchIncomplete && (_jsx(ConfirmButton, { disabled: busy, confirmLabel: "Not in PayPal: give up?", onConfirm: () => giveUp(checkoutId, true), children: "Give up anyway" }))] })), _jsx(Button, { disabled: busy, onClick: () => void run(() => resolveIssue({ ...args, issueId: issue.id })), children: "Mark resolved" })] })), checkoutId && admin && _jsxs(Hint, { children: ["Both are safe if the first try went through: ", processor, " is asked first, and a charge it has as paid is recorded as paid."] }), outcome && _jsx(Note, { children: outcome }), _jsx(ErrorNote, { error: error })] }));
}
//# sourceMappingURL=PaymentsAdminPage.js.map