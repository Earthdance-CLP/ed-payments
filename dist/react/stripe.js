import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
// Stripe's Payment Element on the app's own page: saving a card or bank account to charge later
// (StripeSaveMethod, the Stripe counterpart of PaypalCardFields) and paying an on-session retry after
// a declined charge (StripeRetryPayment). The form shows at once in Stripe's deferred-intent mode,
// with no SetupIntent or PaymentIntent yet. The intent is asked for (createSetupIntent / createPayment:
// the app's actions around payments.setupPaymentMethod / payments.retryOnSession) only when the payer
// presses the button and Stripe finds the fields complete: both are rate-limited, so merely opening
// forms must never use up a payer's tries.
//
// Coming back from a redirect is not these forms' job: the page Stripe returns to checks the address
// first (checkoutReturnToken with useCheckoutReturn for a payment, useStripeSetupReturn for a saved
// method) and shows the outcome instead of the form. A form that read the return itself would only
// see it if the page could still show the form, which a page for an already paid payment can't.
import { ConvexError } from 'convex/values';
import { useRef, useState } from 'react';
import { useReportLoad, useReportPress } from './embedded.js';
import { payerMessage } from './errors.js';
import { navigateTo, useLatest, useOneAtATime } from './hooks.js';
import { billingFor, elementOptionsFor, methodIdOf, onPagePaymentElementsOptions, retryPaymentElementsOptions, saveMethodElementsOptions, } from './stripeElements.js';
import { Button, cn, ErrorNote } from './ui.js';
import { usePaymentElement } from './usePaymentElement.js';
/** Said in place of the form while there is no amount to pay yet (amountCents 0, or not a whole number of cents). */
export const NO_AMOUNT_NOTE = 'The payment form shows once there is an amount to pay.';
/** Loading and failure notes over the element, as PaypalCardFields has; `waiting`: no amount yet, so nothing is loading. */
function LoadNote({ load, waiting = false }) {
    if (load === 'failed')
        return _jsx(ErrorNote, { error: "The payment form didn\u2019t load. Reload the page, or use another way to pay." });
    if (load === 'ready')
        return null;
    return _jsx("p", { className: "text-sm text-muted-foreground", children: waiting ? NO_AMOUNT_NOTE : 'Loading the payment form…' });
}
/** Stripe's error types that are the payer's to fix on the form (https://docs.stripe.com/api/errors#errors-type). */
const PAYERS_TO_FIX = new Set(['card_error', 'validation_error']);
/**
 * Whether the payer can put a confirm's error right and pay again here. A 3-D Secure check failed or closed is an
 * invalid_request_error, so its code tells it. A PaymentIntent back at requires_payment_method had its attempt fail
 * (https://docs.stripe.com/payments/paymentintents/lifecycle); one whose money is on its way is processing, never that.
 */
const payersToFix = (e) => PAYERS_TO_FIX.has(e.type ?? '') || e.code === 'payment_intent_authentication_failure' || e.payment_intent?.status === 'requires_payment_method';
/** Stripe's message for a problem it reports, else `fallback`. */
class Refused extends Error {
}
const refused = (error, fallback) => {
    throw new Refused(error?.message || fallback);
};
/**
 * One press at a time, and what it left to say under the form: Stripe's own words for a refusal (Refused), a
 * ConvexError's for the app's, else `fallback`. A press does nothing before the form is ready, when not `ready`, or once `done()`.
 */
function usePress(fallback, done = () => false) {
    const { busy, run, inFlight } = useOneAtATime();
    const [error, setError] = useState(null);
    const press = (form, act, ready = true) => run(async () => {
        const f = form.current;
        if (!f || done() || !ready)
            return;
        setError(null);
        try {
            await act(f);
        }
        catch (err) {
            setError(err instanceof Refused ? err.message : payerMessage(err, fallback));
        }
    });
    return { busy, error, press, inFlight };
}
/** The element's box with its loading note, the app's note, the press's error and the one button. */
function StripeForm({ box, load, waiting, note, error, disabled, busy, busyLabel, submitLabel, onSubmit, className, }) {
    return (_jsxs("div", { className: cn('flex flex-col gap-2', className), children: [_jsx(LoadNote, { load: load, waiting: waiting }), _jsx("div", { ref: box }), note && _jsx("p", { className: "text-xs text-muted-foreground", children: note }), _jsx(ErrorNote, { error: error }), _jsx(Button, { variant: "default", className: "h-9", disabled: disabled, onClick: () => void onSubmit(), children: busy ? busyLabel : submitLabel })] }));
}
/** Where Stripe sends the payer back if a method needs a redirect (cards and instant bank verification don't). */
const returnTo = (returnUrl) => returnUrl ?? window.location.href;
/** Stripe's Payment Element (card or bank account) and one button that saves the method, then calls onSaved. */
export function StripeSaveMethod({ publishableKey, methods = [], createSetupIntent, onSaved, submitLabel, disabled, note, payer, appearance, link, returnUrl, className }) {
    // A method Stripe saved whose onSaved threw: used again rather than saving another, until the fields change.
    const saved = useRef(null);
    const element = usePaymentElement({
        publishableKey,
        options: saveMethodElementsOptions(methods),
        appearance,
        onChange: () => (saved.current = null),
        element: elementOptionsFor(payer, link),
        payer,
    });
    const { busy, error, press } = usePress('The payment method couldn’t be saved. Please try again.');
    const latest = useLatest({ createSetupIntent, onSaved, payer });
    /** Checks the fields, then the SetupIntent, then Stripe confirms it (a bank login or 3-D Secure if needed). */
    const saveMethod = async ({ stripe, elements }) => {
        const checked = await elements.submit();
        if (checked.error)
            refused(checked.error, 'Check the payment details.');
        const clientSecret = await latest.current.createSetupIntent();
        const { error: stripeError, setupIntent } = await stripe.confirmSetup({
            elements,
            clientSecret,
            redirect: 'if_required',
            confirmParams: { return_url: returnTo(returnUrl), ...billingFor(latest.current.payer) },
        });
        if (stripeError)
            refused(stripeError, 'Stripe couldn’t save it. Check the details and try again.');
        return methodIdOf(setupIntent) ?? refused(undefined, 'Stripe didn’t save the payment method. Please try again.');
    };
    const submit = () => press(element.form, async (f) => {
        saved.current ??= await saveMethod(f);
        await latest.current.onSaved(saved.current);
    });
    return (_jsx(StripeForm, { box: element.box, load: element.load, note: note, error: error, disabled: !!disabled || busy || element.load !== 'ready', busy: busy, busyLabel: "Saving\u2026", submitLabel: submitLabel, onSubmit: submit, className: className }));
}
const outcomeOf = (pi) => (pi?.status === 'succeeded' || pi?.status === 'processing' ? pi.status : null);
/** A bank account typed in rather than connected: nothing is paid yet, and the return page says the payer has two small deposits to confirm. */
const waitsOnMicrodeposits = (pi) => pi?.status === 'requires_action' && pi.next_action?.type === 'verify_with_microdeposits';
/**
 * Confirms a payment with the fields as the payer filled them in: a new one or a retry, by one rule. Only the payer's own
 * problem (a declined card, a field Stripe refused, a failed 3-D Secure check) is Refused, keeping them here to try again. Anything else may have
 * reached Stripe (a lost connection, an intent already paid), so its outcome is null, as is one waiting on
 * micro-deposits: the return page asks the server how it stands. The id comes from the client secret
 * ("pi_…_secret_…") when Stripe names none: an error for a request that got no answer carries no PaymentIntent.
 */
async function confirmForm({ stripe, elements }, clientSecret, returnUrl, billing) {
    const { error, paymentIntent } = await stripe.confirmPayment({
        elements,
        clientSecret,
        redirect: 'if_required',
        confirmParams: { return_url: returnUrl, ...billingFor(billing) },
    });
    const outcome = outcomeOf(paymentIntent);
    if (error ? payersToFix(error) : !outcome && !waitsOnMicrodeposits(paymentIntent))
        refused(error, 'The payment didn’t go through. Please try again.');
    // Not the whole error: the PaymentIntent in it carries its client secret.
    if (error)
        console.warn('payments: Stripe’s confirm answered an error that isn’t a decline; the return page asks how it stands:', { type: error.type, code: error.code, message: error.message });
    return { intentId: paymentIntent?.id ?? error?.payment_intent?.id ?? clientSecret.split('_secret_')[0], outcome };
}
/** Stripe's return address with the PaymentIntent added, as Stripe adds it after a redirect, so one return page serves both. */
const withPaymentIntent = (returnUrl, intentId) => {
    const url = new URL(returnUrl, window.location.href);
    url.searchParams.set('payment_intent', intentId);
    return url.toString();
};
/** Stripe's Payment Element and one button that pays a declined charge on the page (payments.retryOnSession). */
export function StripeRetryPayment({ publishableKey, amountCents, createPayment, onPaid, submitLabel, disabled, note, payer, appearance, link, returnUrl, navigate, onLoad, onBusy, className, }) {
    // A ref as well as state: a second press in the same tick must not pay again.
    const paidRef = useRef(false);
    const [paid, setPaid] = useState(false);
    const element = usePaymentElement({ publishableKey, options: retryPaymentElementsOptions(amountCents), appearance, element: elementOptionsFor(payer, link), payer });
    const { busy, error, press, inFlight } = usePress('The payment couldn’t be started. Please try again.', () => paidRef.current);
    useReportLoad(element.load, onLoad);
    useReportPress(busy, onBusy, inFlight);
    const latest = useLatest({ createPayment, onPaid, payer, navigate });
    const pay = async (f) => {
        const checked = await f.elements.submit();
        if (checked.error)
            refused(checked.error, 'Check the payment details.');
        const clientSecret = await latest.current.createPayment();
        const back = returnTo(returnUrl);
        const { intentId, outcome } = await confirmForm(f, clientSecret, back, latest.current.payer);
        paidRef.current = true;
        setPaid(true);
        if (outcome)
            return latest.current.onPaid(outcome);
        // Back to this same page the app's router may change only the address, and the page read it when it loaded.
        navigateTo(returnUrl ? latest.current.navigate : undefined, withPaymentIntent(back, intentId));
    };
    return (_jsx(StripeForm, { box: element.box, load: element.load, note: note, error: error, disabled: !!disabled || busy || paid || element.load !== 'ready', busy: busy, busyLabel: "Paying\u2026", submitLabel: submitLabel, onSubmit: () => press(element.form, pay), className: className }));
}
/** Said when the app's start made the payment for the other processor's fields (the app's choice changed under the form). */
export const WRONG_PROCESSOR = 'This payment can’t be paid here. Reload the page and try again.';
/**
 * Stripe's Payment Element for a new payment on the app's own page, with one button. Nothing is made at Stripe until
 * the press: then the fields are checked, the app's start makes the PaymentIntent, and Stripe confirms it here (a
 * card's security check on the page). A decline is said under the fields, and the next press starts again.
 */
export function StripeOnPagePayment({ publishableKey, amountCents, methods, saveForLater, bankVerification, payer, start, submitLabel, navigate, disabled, note, appearance, link, onLoad, onBusy, className, }) {
    const paidRef = useRef(false);
    const [paid, setPaid] = useState(false);
    const { busy, error, press, inFlight } = usePress('The payment couldn’t be started. Please try again.', () => paidRef.current);
    const element = usePaymentElement({
        publishableKey,
        options: onPagePaymentElementsOptions(amountCents, { saveForLater, methods, bankVerification }),
        appearance,
        element: elementOptionsFor(payer, link),
        payer,
        inPlace: true,
        hold: busy,
    });
    useReportLoad(element.load, onLoad);
    useReportPress(busy, onBusy, inFlight);
    const latest = useLatest({ start, payer, navigate });
    const pay = async (f) => {
        // The start of the press, read before anything is awaited: a change while the fields are checked doesn't make it another.
        const { start: startPressed, payer: billing } = latest.current;
        await element.updated();
        const checked = await f.elements.submit();
        if (checked.error)
            refused(checked.error, 'Check the payment details.');
        const onPage = await startPressed();
        if (onPage.processor !== 'stripe')
            throw new ConvexError(WRONG_PROCESSOR);
        const { intentId } = await confirmForm(f, onPage.clientSecret, onPage.returnUrl, billing);
        paidRef.current = true;
        setPaid(true);
        navigateTo(latest.current.navigate, withPaymentIntent(onPage.returnUrl, intentId));
    };
    return (_jsx(StripeForm, { box: element.box, load: element.load, waiting: element.waiting, note: note, error: error, disabled: !!disabled || busy || paid || !element.amountOk || element.load !== 'ready', busy: busy, busyLabel: "Paying\u2026", submitLabel: submitLabel, onSubmit: () => press(element.form, pay, element.amountOk), className: className }));
}
//# sourceMappingURL=stripe.js.map