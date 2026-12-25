import { type ReactNode } from 'react';
import type { Method, Processor } from '../core/types.js';
import type { BankVerification } from '../core/savedMethods.js';
import type { RetryStarted, StartedOnPage, StartedRedirect } from '../client/index.js';
import { type RetryPaymentOutcome } from './stripe.js';
import type { Payer, StripeAppearance } from './stripeElements.js';
import type { CompleteReturnRef, QuoteInputsRef } from './types.js';
import { type PaypalFieldStyle } from './vault.js';
/**
 * What the page charges with a tab: the quote's total (what goes to start as `totalCents`, and to the server as `shown`),
 * the processor's fee on it (the gross-up when the payer covers it) and the processor whose fields it shows. A retry's is
 * the checkout's amount, with no fee.
 */
export interface OnPageQuote {
    totalCents: number;
    feeCents: number;
    processor: Processor;
}
/** Words for a tab, or a function of its quote, so the amount the payer reads is the one the page charges. */
export type QuotedWords = ReactNode | ((q: OnPageQuote) => ReactNode);
/** One tab: its method and the app's words for it. */
export interface OnPagePaymentTab {
    method: Method;
    label: ReactNode;
    /**
     * The button's words, e.g. "Give $25", or a function of the tab's quote (`({ totalCents }) => \`Give \${dollars(totalCents)}\``),
     * fed from the same total the press sends as `shown`. PayPal's tab has PayPal's own button, so it is unused there.
     */
    submitLabel: string | ((q: OnPageQuote) => ReactNode);
    /** Said under the fields, e.g. "Charged every month until you cancel." */
    note?: string;
    /** Shown in the tab under its label, e.g. "Save $0.53 with bank", or a function of the tab's quote (shown once the rates have come). */
    hint?: QuotedWords;
}
/**
 * What the app's start is told at a press: the tab, the processor whose fields the page shows (the quote's for a card),
 * the total it showed, and the checkout the last press started. Pass processor and totalCents to startOnPage as `shown`
 * (the server refuses a price that isn't the one shown); `onPageStartArgs` from '@earthdance/payments' validates them.
 */
export interface OnPageStartArgs {
    method: Method;
    processor: Processor;
    totalCents: number;
    replaces?: string;
}
/** What the app's retry start returns: payments.retryOnSession's answer for Stripe, payments.retryWithPaypal's for PayPal (also from '@earthdance/payments'). */
export type { RetryStarted };
/** Classes added to the library's own (a class passed in is added, not swapped for a conflicting one). */
export interface OnPagePaymentClassNames {
    root?: string;
    tabList?: string;
    tab?: string;
    selectedTab?: string;
    hint?: string;
    panel?: string;
    fallback?: string;
}
interface Shared {
    /** The tabs the app allows, in order. A tab whose processor has no key here isn't shown. */
    tabs: readonly OnPagePaymentTab[];
    /** The app's Stripe publishable key; without it there is no bank tab and cards go to PayPal. */
    stripePublishableKey?: string;
    /** The PayPal REST app's client id; without it there is no PayPal tab and cards go to Stripe. */
    paypalClientId?: string;
    /** The app's `completeReturn` (from payments.publicApi()): captures a PayPal payment. */
    completeReturn: CompleteReturnRef;
    /** The tab shown, when the app keeps it (else the first allowed, then the payer's choice). */
    method?: Method;
    onMethodChange?: (method: Method) => void;
    /** Goes to the app's return page once paid. Default: a full page load. */
    navigate?: (url: string) => void;
    /** Goes to the processor's own page (the fallback). Default: a full page load. */
    leave?: (url: string) => void;
    disabled?: boolean;
    /** Stripe's Appearance API (usePageTheme's stripe). */
    appearance?: StripeAppearance;
    /** PayPal's card fields (usePageTheme's paypal). */
    paypalStyle?: PaypalFieldStyle;
    /** PayPal's button style (https://developer.paypal.com/sdk/js/reference/#style), over a gold rectangle. */
    paypalButtonStyle?: Record<string, string | number>;
    /**
     * The payer's name and email from the app's form (the same payer its start passes), not asked again: Stripe's fields
     * leave them out and Link's email box has the email; PayPal's card fields leave out the name, which the library puts on the order.
     */
    payer?: Payer;
    /**
     * false hides Link (Stripe's saved-details wallet, with its bank payments on the card tab) on Stripe's forms. Default:
     * Link shows where Stripe offers it. The intents need nothing to match.
     */
    link?: boolean;
    /**
     * True from a press until it settles (the app's start, then Stripe's confirm or PayPal's approval and capture), false
     * after: the app holds what would change the payment under it (the amount, the frequency) as the tabs are held. What
     * it changes anyway (the amount, the tab, the rates) shows once the press ends, so the fields being paid with stay.
     */
    onBusy?: (busy: boolean) => void;
    classNames?: OnPagePaymentClassNames;
}
/** A new payment: payments.startOnPage at the press. */
export interface NewOnPagePaymentProps extends Shared {
    retry?: undefined;
    /** What is paid for, before a fee the payer covers; the fields show the quote's total. */
    amountCents: number;
    coverFee?: boolean;
    /**
     * The app's `quoteInputs` (from payments.publicApi()): the server's fee rates and card processors, so the page quotes
     * as payments.quote does from one copy of them. The fields show once they have come.
     */
    quoteInputs: QuoteInputsRef;
    /** A schedule's first payment: the method is saved for the next ones. Switching keeps a typed Stripe card. */
    saveForLater?: boolean;
    /** As the start's bankVerification for Stripe bank payments: microdeposits lets a payer type their account in. */
    bankVerification?: BankVerification;
    /**
     * The app's action around payments.startOnPage, priced on the server with payments.quote for this method, passing the
     * processor and total the page showed as `shown`. Called only at a press, with the checkout the last press started as replaces.
     */
    start: (a: OnPageStartArgs) => Promise<StartedOnPage>;
    /** The same payment as a redirect (payments.start), offered when a processor's script won't load or is slow. */
    startRedirect?: (a: OnPageStartArgs) => Promise<StartedRedirect>;
}
/** Paying a declined off-session charge on the page (a bid's retry): the amount is the checkout's. */
export interface RetryOnPagePaymentProps extends Shared {
    retry: {
        amountCents: number;
        /** card: payments.retryOnSession (Stripe's form takes a card or a bank account); paypal: payments.retryWithPaypal. Called at a press. */
        start: (a: {
            method: Method;
        }) => Promise<RetryStarted>;
        /** Stripe took it, or a bank payment is on its way. PayPal goes to the order's return page instead. */
        onPaid: (outcome: RetryPaymentOutcome) => void;
        /** Where Stripe sends the payer back should a method need a redirect, or when it can't be told whether they paid (default: this page, loaded again). */
        returnUrl?: string;
    };
}
export type OnPagePaymentProps = NewOnPagePaymentProps | RetryOnPagePaymentProps;
/** Said on the card tab when the server gives a card to a processor whose key the page wasn't given (stripePublishableKey / paypalClientId). */
export declare const NO_CARD_HERE = "A card can\u2019t be taken on this page just now. Choose another way to pay.";
/**
 * The payment step of the app's own form: tabs for the methods it allows, each started only at its press. A card goes
 * to the processor the quote gives for the amount (its fields swap at the price line, clearing a half-typed card),
 * a bank account to Stripe, PayPal to PayPal's own button. A decline is said, and the next press passes the checkout
 * the last one started as `replaces`. If a script won't load, the payer is offered the processor's page (startRedirect).
 */
export declare function OnPagePayment(props: OnPagePaymentProps): import("react").JSX.Element;
//# sourceMappingURL=onPagePayment.d.ts.map