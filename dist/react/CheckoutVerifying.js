import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
// The return page's verifying state in default words: a bank payment that waits for its payer to confirm two small
// deposits on Stripe's page. Apps word the other states themselves; this one carries a link and dates, so it comes ready.
import { useAction } from 'convex/react';
import { ConvexError } from 'convex/values';
import { useState } from 'react';
import { payerMessage } from './errors.js';
import { useOneAtATime } from './hooks.js';
import { Button, cn, ConfirmButton, ErrorNote } from './ui.js';
/** The default words; pass any of them in `words` to say it the app's way. */
export const VERIFYING_WORDS = {
    heading: 'Waiting for bank check',
    body: 'Confirm the two small deposits in your bank account to finish paying. Nothing is taken until you do, and Stripe emails you the link too.',
    link: 'Confirm the deposits',
    /** arrives and deadline as dates already written out (e.g. "Friday, December 4"). */
    dates: (arrives, deadline) => `The deposits arrive by ${arrives}. Confirm them by ${deadline}, or the payment is cancelled.`,
    giveUp: 'Nothing has been taken. If you’d rather not wait, you can cancel this bank payment and pay another way.',
    giveUpButton: 'Pay another way instead',
    giveUpConfirm: 'Cancel this bank payment?',
    giveUpFailed: 'This payment couldn’t be cancelled here. It is still waiting for the deposits.',
    giveUpUnknown: 'We couldn’t tell whether this payment was cancelled.',
    checkAgain: 'Check again',
};
function day(ms) {
    return new Date(ms).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}
/**
 * What useCheckoutReturn's verifying state shows: a heading, what to do, Stripe's link and the dates. verification null
 * (Stripe gave none): the words without link or dates; Stripe's email still has the link. With `giveUp`, a button for a
 * payer who won't wait or typed the wrong account, asked twice.
 */
export function CheckoutVerifying({ verification, words, giveUp, className, }) {
    const w = { ...VERIFYING_WORDS, ...words };
    return (_jsxs("div", { className: cn('space-y-2', className), children: [_jsx("h2", { className: "text-lg font-semibold", children: w.heading }), _jsx("p", { className: "text-sm", children: w.body }), verification && (_jsxs(_Fragment, { children: [_jsx("p", { className: "text-sm text-muted-foreground", children: w.dates(day(verification.arrivesAt), day(verification.deadline)) }), _jsx("a", { className: "text-sm font-medium underline underline-offset-4", href: verification.url, target: "_blank", rel: "noreferrer", children: w.link })] })), giveUp && _jsx(GiveUp, { ...giveUp, words: w })] }));
}
function GiveUp({ cancelCheckout, checkoutId, onDone, words }) {
    const cancel = useAction(cancelCheckout);
    const { busy, run } = useOneAtATime();
    const [error, setError] = useState(null);
    const [unknown, setUnknown] = useState(false);
    const confirm = () => run(async () => {
        setError(null);
        setUnknown(false);
        try {
            const r = await cancel({ checkoutId, verifying: true });
            if (!r || r.status === 'verifying')
                return setError(words.giveUpFailed);
            onDone(r.status);
        }
        catch (err) {
            // Only a ConvexError is the server saying no. After anything else (a lost connection) it may have cancelled the payment.
            const refused = err instanceof ConvexError;
            setUnknown(!refused);
            setError(payerMessage(err, refused ? words.giveUpFailed : words.giveUpUnknown));
        }
    });
    return (_jsxs("div", { className: "space-y-2 pt-2", children: [_jsx("p", { className: "text-sm text-muted-foreground", children: words.giveUp }), _jsx(ConfirmButton, { disabled: busy, confirmLabel: words.giveUpConfirm, onConfirm: confirm, children: words.giveUpButton }), _jsx(ErrorNote, { error: error }), unknown && _jsx(Button, { onClick: () => onDone('unknown'), children: words.checkAgain })] }));
}
//# sourceMappingURL=CheckoutVerifying.js.map