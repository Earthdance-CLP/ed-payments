import { type ReactNode } from 'react';
import { type Load } from './embedded.js';
import type { BankVerification } from '../core/savedMethods.js';
import { type Payer, type StripeAppearance } from './stripeElements.js';
import type { SavedMethodKind } from '../core/types.js';
import type { OnPagePayment } from '../client/index.js';
/** Said in place of the form while there is no amount to pay yet (amountCents 0, or not a whole number of cents). */
export declare const NO_AMOUNT_NOTE = "The payment form shows once there is an amount to pay.";
export interface StripeSaveMethodProps {
    /** The app's Stripe publishable key (pk_test_… / pk_live_…), the same account as its secret key. */
    publishableKey: string;
    /**
     * What the payer may save, as passed to payments.setupPaymentMethod: ['card', 'ach'] (the default),
     * or ['ach'] when cards go to PayPal. Must be what the SetupIntent is made for.
     */
    methods?: readonly SavedMethodKind[];
    /**
     * Calls the app's action that runs payments.setupPaymentMethod (with the same `methods`) and returns
     * its clientSecret. Called only when the payer presses the button and the fields are complete.
     */
    createSetupIntent: () => Promise<string>;
    /**
     * Stripe saved the method: call the app's action that uses it (e.g. placing the bid, which checks
     * the method with payments.verifyMethodOwner). A throw is shown under the form; pressing the button
     * again calls onSaved again with the same method, unless the payer changed the fields.
     */
    onSaved: (paymentMethodId: string) => Promise<void>;
    /** The button's words, e.g. "Place bid". */
    submitLabel: string;
    disabled?: boolean;
    /** Said under the form, e.g. "You're only charged if you win." */
    note?: string;
    /**
     * The payer's name and email from the app's own form (the same payer as setupPaymentMethod's): Stripe's fields don't
     * ask for them again, Link's email box has the email (and its mobile number box the phone, if given), and they go on the method when it is saved. Without it Stripe
     * asks for what a method needs (a bank account's name and email). Giving or taking it away makes the form again; a
     * new name or email is filled in in place.
     */
    payer?: Payer;
    /** Stripe's Appearance API; a new one restyles the form in place (e.g. the page switching to dark). */
    appearance?: StripeAppearance;
    /**
     * false hides Link (Stripe's saved-details wallet, with its bank payments on the card form), as wallets.link 'never';
     * the intents need nothing to match. Default: Link shows where Stripe offers it. Changing it makes the form again.
     */
    link?: boolean;
    /**
     * Where Stripe sends the payer back should a method need a redirect (default: this page), with
     * ?setup_intent_client_secret= added. That page shows the outcome with useStripeSetupReturn.
     */
    returnUrl?: string;
    className?: string;
}
/** Stripe's Payment Element (card or bank account) and one button that saves the method, then calls onSaved. */
export declare function StripeSaveMethod({ publishableKey, methods, createSetupIntent, onSaved, submitLabel, disabled, note, payer, appearance, link, returnUrl, className }: StripeSaveMethodProps): import("react").JSX.Element;
/** How a payment ended: paid, or a bank payment on its way (it takes a few business days to clear). */
export type RetryPaymentOutcome = 'succeeded' | 'processing';
export interface StripeRetryPaymentProps {
    /** The app's Stripe publishable key, the same account as its secret key. */
    publishableKey: string;
    /** What the payment is for: the declined charge's amount, which payments.retryOnSession charges. */
    amountCents: number;
    /**
     * Calls the app's action that runs payments.retryOnSession and returns its clientSecret (the same
     * PaymentIntent again while it waits). Called only when the buyer presses the button and the fields are complete.
     */
    createPayment: () => Promise<string>;
    /** Stripe took the payment ('succeeded') or a bank payment is on its way ('processing'); the library's callbacks record it. */
    onPaid: (outcome: RetryPaymentOutcome) => void;
    /** The button's words, e.g. "Pay $120.00". */
    submitLabel: ReactNode;
    disabled?: boolean;
    note?: string;
    /** The payer's name and email, as for StripeSaveMethod: not asked again, Link's email filled in, put on the method that pays. */
    payer?: Payer;
    /** Stripe's Appearance API; a new one restyles the form in place. */
    appearance?: StripeAppearance;
    /**
     * false hides Link (Stripe's saved-details wallet, with its bank payments on the card form), as wallets.link 'never';
     * the intents need nothing to match. Default: Link shows where Stripe offers it. Changing it makes the form again.
     */
    link?: boolean;
    /**
     * Where Stripe sends the buyer back should a method need a redirect (default: this page), with
     * ?payment_intent= added; the form goes there itself when it can't tell whether the payment went through (a lost
     * connection). That page shows the outcome with checkoutReturnToken and useCheckoutReturn,
     * not this form, which doesn't read the address.
     */
    returnUrl?: string;
    /** Goes to `returnUrl`. Default, and always when no returnUrl is given: a full page load. */
    navigate?: (url: string) => void;
    /** How Stripe.js and the form are loading ('slow' or 'failed': the payer may need another way to pay). */
    onLoad?: (load: Load) => void;
    /** True while a press is under way. */
    onBusy?: (busy: boolean) => void;
    className?: string;
}
/** Stripe's Payment Element and one button that pays a declined charge on the page (payments.retryOnSession). */
export declare function StripeRetryPayment({ publishableKey, amountCents, createPayment, onPaid, submitLabel, disabled, note, payer, appearance, link, returnUrl, navigate, onLoad, onBusy, className, }: StripeRetryPaymentProps): import("react").JSX.Element;
export interface StripeOnPagePaymentProps {
    /** The app's Stripe publishable key, the same account as its secret key. */
    publishableKey: string;
    /** What the payment will be, as the app's server will price it; a new amount is shown in place, keeping what the payer typed. */
    amountCents: number;
    /**
     * What the payer may pay with, as start passes it (['card'] or ['ach'] when the app's own tabs choose; both by
     * default). Must be what the PaymentIntent is made for.
     */
    methods?: readonly SavedMethodKind[];
    /**
     * A schedule's first payment (payments.startScheduleCheckout): the method is saved for the next ones, and Stripe says
     * so under the fields. Must match what start makes; changing it updates the form in place, keeping what the payer typed.
     */
    saveForLater?: boolean;
    /** As the start's bankVerification (the form and the PaymentIntent must agree): microdeposits lets a payer type a bank account in. */
    bankVerification?: BankVerification;
    /**
     * The payer's name and email from the app's own form: Stripe's fields don't ask for them again, Link's email box has the
     * email (and its mobile number box the phone, if given), and they go on the payment method when it is confirmed. Without it Stripe asks for what a method needs (a bank
     * account's name and email). A new name or email is filled in in place.
     */
    payer?: Payer;
    /**
     * Calls the app's action that prices the payment and runs payments.start (or startScheduleCheckout) with ui 'onPage',
     * returning its onPage. Called only when the payer presses the button and Stripe finds the fields complete; after a
     * decline the next press calls it again, and the app passes the checkoutId its last call returned as `replaces`.
     */
    start: () => Promise<OnPagePayment>;
    /** The button's words, e.g. "Give $25". */
    submitLabel: ReactNode;
    /**
     * Goes to the return page (onPage.returnUrl with ?payment_intent= added, as Stripe adds it after a redirect) once Stripe
     * took the payment or a bank payment is on its way. Default: a full page load. The page shows the outcome with
     * checkoutReturnToken and useCheckoutReturn.
     */
    navigate?: (url: string) => void;
    disabled?: boolean;
    note?: string;
    /** Stripe's Appearance API (usePageTheme's stripe); a new one restyles the form in place. */
    appearance?: StripeAppearance;
    /**
     * false hides Link (Stripe's saved-details wallet, with its bank payments on the card form), as wallets.link 'never';
     * the intents need nothing to match. Default: Link shows where Stripe offers it. Changing it makes the form again.
     */
    link?: boolean;
    /** How Stripe.js and the form are loading ('slow' or 'failed': offer the processor's own page, as OnPagePayment does). */
    onLoad?: (load: Load) => void;
    /** True while a press is under way (OnPagePayment holds its tabs then). */
    onBusy?: (busy: boolean) => void;
    className?: string;
}
/** Said when the app's start made the payment for the other processor's fields (the app's choice changed under the form). */
export declare const WRONG_PROCESSOR = "This payment can\u2019t be paid here. Reload the page and try again.";
/**
 * Stripe's Payment Element for a new payment on the app's own page, with one button. Nothing is made at Stripe until
 * the press: then the fields are checked, the app's start makes the PaymentIntent, and Stripe confirms it here (a
 * card's security check on the page). A decline is said under the fields, and the next press starts again.
 */
export declare function StripeOnPagePayment({ publishableKey, amountCents, methods, saveForLater, bankVerification, payer, start, submitLabel, navigate, disabled, note, appearance, link, onLoad, onBusy, className, }: StripeOnPagePaymentProps): import("react").JSX.Element;
//# sourceMappingURL=stripe.d.ts.map