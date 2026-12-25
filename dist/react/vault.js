import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
// Saving a card or PayPal account in PayPal's vault from the app's own page, to be charged later with
// nobody present (payments.setupPaypalMethod, then payments.savePaypalMethod). PayPal's Card Fields
// take the card in PayPal's own frames, so the number never reaches the app; PayPal checks it ($0
// authorization, 3-D Secure in a PayPal window only when the bank asks). PayPal's button opens
// PayPal, where the buyer agrees to be charged later. Both hand the approved setup token to onSaved.
//
// The SDK is loaded under its own namespace (window.paypalVault), so it never replaces the checkout
// buttons' SDK (window.paypal, loaded with intent=capture) on a page that shows both.
import { useEffect, useRef, useState } from 'react';
import { loadScript, useReportLoad, useReportPress, useSlow } from './embedded.js';
import { useAction } from 'convex/react';
import { ConvexError } from 'convex/values';
import { payerMessage } from './errors.js';
import { navigateTo, useLatest, useOneAtATime } from './hooks.js';
import { captureOutcome, PaypalButton } from './paypalButtons.js';
import { WRONG_PROCESSOR } from './stripe.js';
import { Button, cn, ErrorNote } from './ui.js';
export const PAYPAL_VAULT_NAMESPACE = 'paypalVault';
/** PayPal's JS SDK for saving: Card Fields and the PayPal button, no Venmo or Pay Later. */
export function paypalVaultSdkUrl(clientId) {
    return `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(clientId)}&currency=USD&components=card-fields,buttons&disable-funding=venmo,paylater`;
}
const vaultSdk = () => window[PAYPAL_VAULT_NAMESPACE];
const loadVaultSdk = (clientId) => loadScript(paypalVaultSdkUrl(clientId), PAYPAL_VAULT_NAMESPACE, { 'data-namespace': PAYPAL_VAULT_NAMESPACE });
/** A payment the server recorded as failed: most often a card PayPal declined at the capture. */
const PAYMENT_FAILED = 'The payment didn’t go through. Try another card.';
/** PayPal's own errors are codes (INVALID_NUMBER, UPDATE_VAULT_SETUP_TOKEN_CONTINGENCY, …), not words for a payer, so a refused card is said with these. */
const CARD_REFUSED = 'PayPal couldn’t check that card. Check the number, expiry date and security code, or use another card.';
/** Field styling inside PayPal's frames, close to the package's own inputs. */
const FIELD_STYLE = {
    input: { 'font-size': '14px', padding: '6px 8px' },
    '.invalid': { color: '#dc2626' },
};
/** The app's style over the defaults, selector by selector. */
const withFieldStyle = (style) => Object.fromEntries([...new Set([...Object.keys(FIELD_STYLE), ...Object.keys(style)])].map((k) => [k, { ...FIELD_STYLE[k], ...style[k] }]));
/**
 * PayPal's Card Fields can't be filled in (their fields take only placeholder, style and inputEvents), so with the
 * payer's name known the name field is left out, and the library's server puts the name on the order or setup token.
 */
const asksName = (payer) => !payer?.name.trim();
/**
 * Makes PayPal's Card Fields with `make` (which loads the SDK and returns null if it has none) and
 * renders the fields into the boxes (the name field only when `askName`); again, closing the old ones, whenever `inputs` change. Compared
 * as JSON, so objects made fresh on every render don't render the fields again (which would clear
 * what the buyer typed); `make` gets them back from that JSON.
 */
function useCardFields(inputs, make) {
    const key = JSON.stringify(inputs);
    const name = useRef(null);
    const number = useRef(null);
    const expiry = useRef(null);
    const cvv = useRef(null);
    const fields = useRef(null);
    const [load, setLoad] = useState('loading');
    useSlow(load, setLoad);
    const latestMake = useLatest(make);
    useEffect(() => {
        let live = true;
        const rendered = [];
        const made = JSON.parse(key);
        latestMake.current(made).then(async (cf) => {
            if (!live)
                return;
            if (!cf || !cf.isEligible())
                return setLoad('failed');
            const parts = [
                ...(made.askName ? [[cf.NameField(), name.current]] : []),
                [cf.NumberField(), number.current],
                [cf.ExpiryField(), expiry.current],
                [cf.CVVField(), cvv.current],
            ];
            try {
                for (const [f, el] of parts) {
                    if (!el)
                        return;
                    rendered.push(f);
                    await f.render(el);
                }
                if (!live)
                    return;
                fields.current = cf;
                setLoad('ready');
            }
            catch {
                if (live)
                    setLoad('failed');
            }
        }, () => live && setLoad('failed'));
        return () => {
            live = false;
            fields.current = null;
            for (const f of rendered)
                void f.close?.().catch(() => { });
        };
    }, [key, latestMake]);
    const boxes = { name, cardNumber: number, expiry, cvv };
    return { boxes, fields, load };
}
// The frames' pages don't declare a color scheme, so on a dark page (color-scheme: dark) the browser
// would paint an opaque light backdrop behind them; matching their scheme keeps them see-through.
const FRAME_SCHEME = { colorScheme: 'light' };
/** The card form around PayPal's fields: loading and failure notes, the four boxes, the note, the error and the button. */
function CardForm(props) {
    const { load } = props;
    const { name, cardNumber, expiry, cvv } = props.boxes;
    const box = 'min-h-9 rounded-md border border-input';
    return (_jsxs("div", { className: cn('flex flex-col gap-2', props.className), children: [load !== 'ready' && load !== 'failed' && _jsx("p", { className: "text-sm text-muted-foreground", children: "Loading the card form\u2026" }), load === 'failed' && _jsx(ErrorNote, { error: "The card form didn\u2019t load. Reload the page, or use another way to pay." }), _jsxs("div", { className: cn('flex flex-col gap-2', load !== 'ready' && 'hidden'), children: [props.askName && _jsx("div", { ref: name, className: box, style: FRAME_SCHEME }), _jsx("div", { ref: cardNumber, className: box, style: FRAME_SCHEME }), _jsxs("div", { className: "grid grid-cols-2 gap-2", children: [_jsx("div", { ref: expiry, className: box, style: FRAME_SCHEME }), _jsx("div", { ref: cvv, className: box, style: FRAME_SCHEME })] })] }), props.note && _jsx("p", { className: "text-xs text-muted-foreground", children: props.note }), _jsx(ErrorNote, { error: props.error }), _jsx(Button, { variant: "default", className: "h-9", disabled: props.disabled || load !== 'ready', onClick: props.onSubmit, children: props.label })] }));
}
/** PayPal's card fields (name, number, expiry, CVV) and one button that saves the card, then calls onSaved. */
export function PaypalCardFields({ clientId, createSetupToken, onSaved, submitLabel, disabled, note, payer, style, className }) {
    // What the app's createSetupToken or onSaved threw (said as it is), in case PayPal reports it to onError instead of rejecting submit().
    const saveError = useRef(null);
    const { busy, run } = useOneAtATime();
    const [error, setError] = useState(null);
    const latest = useLatest({ createSetupToken, onSaved });
    const askName = asksName(payer);
    const { boxes, fields, load } = useCardFields({ clientId, style: withFieldStyle(style ?? {}), askName }, async ({ clientId, style }) => {
        await loadVaultSdk(clientId);
        return (vaultSdk()?.CardFields({
            style,
            createVaultSetupToken: async () => {
                try {
                    return await latest.current.createSetupToken();
                }
                catch (err) {
                    saveError.current = err;
                    throw err;
                }
            },
            onApprove: async ({ vaultSetupToken }) => {
                try {
                    await latest.current.onSaved(vaultSetupToken);
                }
                catch (err) {
                    saveError.current = err;
                    throw err;
                }
            },
            onError: (err) => console.error('payments: PayPal card fields:', err),
        }) ?? null);
    });
    const submit = () => run(async () => {
        const cf = fields.current;
        if (!cf)
            return;
        setError(null);
        saveError.current = null;
        try {
            // PayPal calls createVaultSetupToken, checks the card (a 3-D Secure window if the bank wants
            // one), then onApprove, which runs onSaved; a problem anywhere rejects here.
            await cf.submit();
            if (saveError.current)
                setError(payerMessage(saveError.current, 'The card couldn’t be saved. Please try again.'));
        }
        catch (err) {
            // The app's words when it was the app; PayPal's codes mean nothing to a payer, so they go to the console.
            if (!saveError.current)
                console.warn('payments: PayPal card fields refused the card:', err);
            setError(saveError.current ? payerMessage(saveError.current, CARD_REFUSED) : CARD_REFUSED);
        }
    });
    return (_jsx(CardForm, { boxes: boxes, askName: askName, load: load, note: note, error: error, label: busy ? 'Saving…' : submitLabel, disabled: !!disabled || busy, onSubmit: () => void submit(), className: className }));
}
/**
 * PayPal's button: the buyer logs in to PayPal and agrees to be charged later; then onSaved. onSaved runs once at a time,
 * and once it has succeeded a press starts nothing more (a second save would place a second bid).
 */
export function PaypalSaveButton({ clientId, createSetupToken, onSaved, disabled, className }) {
    const saving = useRef(false);
    const saved = useRef(false);
    return (_jsx(PaypalButton, { renderKey: clientId, sdk: async () => {
            await loadVaultSdk(clientId);
            return vaultSdk();
        }, makes: "setupToken", create: createSetupToken, approve: async (setupTokenId, _actions, say) => {
            if (saving.current || saved.current)
                return;
            saving.current = true;
            try {
                await onSaved(setupTokenId);
                saved.current = true;
            }
            catch (err) {
                say(payerMessage(err, 'Your PayPal account couldn’t be saved. Please try again.'));
            }
            finally {
                saving.current = false;
            }
        }, refused: () => saving.current || saved.current, paypalOnly: true, style: { layout: 'horizontal', shape: 'rect', color: 'gold', label: 'paypal', tagline: 0 }, words: SAVE_WORDS, disabled: disabled, className: className }));
}
const PAYPAL_PROBLEM = 'PayPal had a problem just now. Try again, or use a card.';
const SAVE_WORDS = { startFailed: PAYPAL_PROBLEM, problem: PAYPAL_PROBLEM, failed: 'PayPal didn’t load. Reload the page, or use a card.' };
export const PAYPAL_CARD_PAY_NAMESPACE = 'paypalCardPay';
/** PayPal's JS SDK for paying with Card Fields (an order captured at once), under its own namespace beside the buttons' and the vault's. */
export function paypalCardPaySdkUrl(clientId) {
    return `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(clientId)}&currency=USD&intent=capture&components=card-fields`;
}
/**
 * Card Fields paying an order and capturing it with the app's completeReturn: `order` gives the order when the
 * payer presses (PayPal calls createOrder then). A refusal before any capture, the app's start throwing, or a
 * decline is said under the fields and the payer can press again; anything else after the capture has started
 * goes to the return page, which asks the server how it stands.
 */
function useCardPayment(a) {
    const capture = useAction(a.completeReturn);
    const press = useRef(newPress());
    // A ref as well as state: once paid (or gone to the return page to find out), no press may start another payment.
    const doneRef = useRef(false);
    const [done, setDone] = useState(false);
    const { busy, run, inFlight } = useOneAtATime();
    const [error, setError] = useState(null);
    const latest = useLatest({ capture, navigate: a.navigate, order: a.order });
    const { boxes, fields, load } = useCardFields({ clientId: a.clientId, orderKey: a.orderKey, style: withFieldStyle(a.style ?? {}), askName: a.askName }, async ({ clientId, style }) => {
        await loadScript(paypalCardPaySdkUrl(clientId), PAYPAL_CARD_PAY_NAMESPACE, { 'data-namespace': PAYPAL_CARD_PAY_NAMESPACE });
        const sdk = window[PAYPAL_CARD_PAY_NAMESPACE];
        return sdk?.CardFields({ style, ...cardPayCallbacks(press, latest, a.failedIsDecline ?? false) }) ?? null;
    });
    const submit = () => run(async () => {
        const cf = fields.current;
        if (!cf || doneRef.current)
            return;
        setError(null);
        press.current = newPress();
        const threw = await cf.submit().then(() => null, (err) => ({ err }));
        const ended = pressEnded(press.current, threw);
        if ('error' in ended)
            return setError(ended.error);
        doneRef.current = true;
        setDone(true);
        navigateTo(latest.current.navigate, ended.paid.returnUrl);
    });
    return { boxes, load, error, busy: busy || done, submit, inFlight };
}
const newPress = () => ({ outcome: null, startError: null, paying: null });
/** PayPal's Card Fields callbacks for paying an order: they make the order at the press and capture it on approval. */
function cardPayCallbacks(press, latest, failedIsDecline) {
    return {
        createOrder: async () => {
            try {
                press.current.paying = await latest.current.order();
                return press.current.paying.orderId;
            }
            catch (err) {
                press.current.startError = err;
                throw err;
            }
        },
        onApprove: async ({ orderID }) => {
            press.current.outcome = 'capturing';
            const o = await captureOutcome(latest.current.capture, orderID);
            // A checkout that moved to a new order takes no other card on this one: only a press that asks the app again can go on.
            press.current.outcome = o === 'declined' || (o === 'reordered' && failedIsDecline) ? 'declined' : o === 'failed' && failedIsDecline ? 'failed' : 'paid';
        },
        onError: (err) => console.error('payments: PayPal card fields:', err),
    };
}
/** A press once submit settled (`threw`: it threw): a sentence to say under the fields, or the order to go to the return page of. */
function pressEnded(p, threw) {
    const startFailed = () => payerMessage(p.startError, 'The payment couldn’t be started. Please try again.');
    // Refused before any capture (a mistyped card, 3-D Secure failed, the app's start refused): nothing was charged.
    if (threw && p.outcome === null) {
        if (p.startError)
            return { error: startFailed() };
        console.warn('payments: PayPal card fields refused the card:', threw.err);
        return { error: CARD_REFUSED };
    }
    if (p.outcome === 'declined')
        return { error: 'The card was declined. Try another card.' };
    if (p.outcome === 'failed')
        return { error: PAYMENT_FAILED };
    // PayPal may report a failed createOrder to onError and resolve submit, so no capture yet means nothing was paid.
    if (p.outcome === null || !p.paying)
        return { error: p.startError ? startFailed() : CARD_REFUSED };
    return { paid: p.paying };
}
/**
 * PayPal's card fields paying an order that also saves the card (vault with purchase), for a
 * schedule's first payment: the card stays in PayPal's frames, PayPal checks it (3-D Secure only when
 * the bank asks), the payment is captured, and the buyer goes to the return page. A declined card is
 * said under the fields, and the buyer can try another. Once the capture has started, anything but a
 * decline (paid, an error, no answer) goes to the return page, which asks the server how it stands:
 * a capture whose answer was lost may well have taken the money, and a payer told it failed would pay again.
 */
export function PaypalCardPayment({ payment, completeReturn, submitLabel, navigate, note, disabled, payer, style, className }) {
    const { orderId, clientId, returnUrl } = payment;
    const askName = asksName(payer);
    const { boxes, load, error, busy, submit } = useCardPayment({ clientId, orderKey: orderId, order: () => Promise.resolve({ orderId, returnUrl }), completeReturn, navigate, style, askName });
    return (_jsx(CardForm, { boxes: boxes, askName: askName, load: load, note: note, error: error, label: busy ? 'Paying…' : submitLabel, disabled: !!disabled || busy, onSubmit: () => void submit(), className: className }));
}
/**
 * PayPal's card fields for a new payment on the app's own page: nothing is made at PayPal until the press, when the
 * app's start makes the order, PayPal checks the card and the payment is captured, as PaypalCardPayment does. A
 * declined card is said under the fields, whether PayPal let the checkout take another order (declined, reordered)
 * or the checkout failed (PayPal answers a declined card with a COMPLETED order that takes no other card); either
 * way the next press calls start again.
 */
export function PaypalOnPagePayment({ clientId, start, completeReturn, submitLabel, navigate, note, disabled, payer, style, onLoad, onBusy, className }) {
    const order = async () => {
        const onPage = await start();
        if (onPage.processor !== 'paypal' || onPage.clientId !== clientId)
            throw new ConvexError(WRONG_PROCESSOR);
        return { orderId: onPage.orderId, returnUrl: onPage.returnUrl };
    };
    const askName = asksName(payer);
    const { boxes, load, error, busy, submit, inFlight } = useCardPayment({ clientId, order, completeReturn, navigate, style, askName, failedIsDecline: true });
    useReportLoad(load, onLoad);
    useReportPress(busy, onBusy, inFlight);
    return (_jsx(CardForm, { boxes: boxes, askName: askName, load: load, note: note, error: error, label: busy ? 'Paying…' : submitLabel, disabled: !!disabled || busy, onSubmit: () => void submit(), className: className }));
}
//# sourceMappingURL=vault.js.map