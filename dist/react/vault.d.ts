import { type ReactNode } from 'react';
import { type Load } from './embedded.js';
import type { EmbeddedPayment, OnPagePayment } from '../client/index.js';
import type { CompleteReturnRef } from './types.js';
import type { Payer } from './stripeElements.js';
export declare const PAYPAL_VAULT_NAMESPACE = "paypalVault";
/** PayPal's JS SDK for saving: Card Fields and the PayPal button, no Venmo or Pay Later. */
export declare function paypalVaultSdkUrl(clientId: string): string;
/**
 * Styling inside PayPal's frames: a selector ('input', '.invalid', ':focus', …) to CSS properties, in
 * PayPal's Card Fields style format. The frames can't see the page's CSS or its theme, so colors are literal.
 */
export type PaypalFieldStyle = Record<string, Record<string, string>>;
export interface PaypalCardFieldsProps {
    /** The REST app's client id (payments.setupPaypalMethod returns it; public, and it says sandbox or live). */
    clientId: string;
    /** Calls the app's action that runs payments.setupPaypalMethod with kind 'card' and returns setupTokenId. */
    createSetupToken: () => Promise<string>;
    /**
     * The card was checked and PayPal approved the setup token: call the app's action that runs
     * payments.savePaypalMethod (and whatever the save was for, e.g. placing the bid). A throw is shown
     * under the fields, and the buyer can try again.
     */
    onSaved: (setupTokenId: string) => Promise<void>;
    /** The button's words, e.g. "Place bid". */
    submitLabel: string;
    disabled?: boolean;
    /** Said under the fields, e.g. "You're only charged if you win." */
    note?: string;
    /**
     * The payer's name and email from the app's own form, the same payer as setupPaypalMethod's: with a name, PayPal's
     * name field is left out (PayPal's fields can't be filled in) and the library puts the name on the setup token as the
     * card's. Giving or taking it away renders the fields again.
     */
    payer?: Payer;
    /**
     * Colors and fonts inside PayPal's frames, merged over the defaults; pass the dark theme's colors when
     * the page is dark (e.g. `{ input: { color: '#fafafa', background: 'transparent' } }`). Changing it renders
     * the fields again, so what the buyer typed is cleared.
     */
    style?: PaypalFieldStyle;
    className?: string;
}
/** PayPal's card fields (name, number, expiry, CVV) and one button that saves the card, then calls onSaved. */
export declare function PaypalCardFields({ clientId, createSetupToken, onSaved, submitLabel, disabled, note, payer, style, className }: PaypalCardFieldsProps): import("react").JSX.Element;
export interface PaypalSaveButtonProps {
    clientId: string;
    /** Calls the app's action that runs payments.setupPaypalMethod with kind 'paypal' and returns setupTokenId. A throw is shown. */
    createSetupToken: () => Promise<string>;
    /** The buyer agreed on PayPal's page: save it (payments.savePaypalMethod) and carry on. A throw is shown. */
    onSaved: (setupTokenId: string) => Promise<void>;
    disabled?: boolean;
    className?: string;
}
/**
 * PayPal's button: the buyer logs in to PayPal and agrees to be charged later; then onSaved. onSaved runs once at a time,
 * and once it has succeeded a press starts nothing more (a second save would place a second bid).
 */
export declare function PaypalSaveButton({ clientId, createSetupToken, onSaved, disabled, className }: PaypalSaveButtonProps): import("react").JSX.Element;
export declare const PAYPAL_CARD_PAY_NAMESPACE = "paypalCardPay";
/** PayPal's JS SDK for paying with Card Fields (an order captured at once), under its own namespace beside the buttons' and the vault's. */
export declare function paypalCardPaySdkUrl(clientId: string): string;
export interface PaypalCardPaymentProps {
    /** An embedded PayPal checkout with `only: 'card'` (payments.startScheduleCheckout with processor paypal, method card). */
    payment: Extract<EmbeddedPayment, {
        processor: 'paypal';
    }>;
    /** The app's `completeReturn` (from payments.publicApi()): captures the payment, which saves the card for the schedule. */
    completeReturn: CompleteReturnRef;
    /** The button's words, e.g. "Give $25 monthly". */
    submitLabel: string;
    /** Goes to the return page once paid, or once it is unknown whether it was. Default: a full page load. */
    navigate?: (url: string) => void;
    /** Said under the fields, e.g. "Charged on the 21st of every month until you cancel." */
    note?: string;
    disabled?: boolean;
    /** The payer, the same as startScheduleCheckout's: with a name, PayPal's name field is left out and the library puts the name on the order. */
    payer?: Payer;
    /** Colors and fonts inside PayPal's frames, merged over the defaults, as for PaypalCardFields. */
    style?: PaypalFieldStyle;
    className?: string;
}
/**
 * PayPal's card fields paying an order that also saves the card (vault with purchase), for a
 * schedule's first payment: the card stays in PayPal's frames, PayPal checks it (3-D Secure only when
 * the bank asks), the payment is captured, and the buyer goes to the return page. A declined card is
 * said under the fields, and the buyer can try another. Once the capture has started, anything but a
 * decline (paid, an error, no answer) goes to the return page, which asks the server how it stands:
 * a capture whose answer was lost may well have taken the money, and a payer told it failed would pay again.
 */
export declare function PaypalCardPayment({ payment, completeReturn, submitLabel, navigate, note, disabled, payer, style, className }: PaypalCardPaymentProps): import("react").JSX.Element;
export interface PaypalOnPagePaymentProps {
    /** The REST app's client id (public; it says sandbox or live), so the fields show before anything is started. */
    clientId: string;
    /**
     * Calls the app's action that prices the payment and runs payments.start (or startScheduleCheckout) with ui 'onPage',
     * processor paypal and method card, returning its onPage. Called only when the payer presses the button; after a
     * decline the next press calls it again, and the app passes the checkoutId its last call returned as `replaces`.
     */
    start: () => Promise<OnPagePayment>;
    /** The app's `completeReturn` (from payments.publicApi()): captures the payment (saving the card on a schedule's first payment). */
    completeReturn: CompleteReturnRef;
    /** The button's words, e.g. "Give $25". */
    submitLabel: ReactNode;
    /** Goes to the order's return page once paid, or once it is unknown whether it was. Default: a full page load. */
    navigate?: (url: string) => void;
    note?: string;
    disabled?: boolean;
    /**
     * The payer's name and email from the app's own form, the same payer as start's: with a name, PayPal's name field is
     * left out (PayPal's fields can't be filled in) and the library puts the name on the order, which PayPal puts on the card.
     */
    payer?: Payer;
    /** Colors and fonts inside PayPal's frames (usePageTheme's paypal), merged over the defaults; a new one draws the fields again, clearing them. */
    style?: PaypalFieldStyle;
    /** How PayPal's script and the fields are loading ('slow' or 'failed': offer the processor's own page, as OnPagePayment does). */
    onLoad?: (load: Load) => void;
    /** True while a press is under way (OnPagePayment holds its tabs then). */
    onBusy?: (busy: boolean) => void;
    className?: string;
}
/**
 * PayPal's card fields for a new payment on the app's own page: nothing is made at PayPal until the press, when the
 * app's start makes the order, PayPal checks the card and the payment is captured, as PaypalCardPayment does. A
 * declined card is said under the fields, whether PayPal let the checkout take another order (declined, reordered)
 * or the checkout failed (PayPal answers a declined card with a COMPLETED order that takes no other card); either
 * way the next press calls start again.
 */
export declare function PaypalOnPagePayment({ clientId, start, completeReturn, submitLabel, navigate, note, disabled, payer, style, onLoad, onBusy, className }: PaypalOnPagePaymentProps): import("react").JSX.Element;
//# sourceMappingURL=vault.d.ts.map