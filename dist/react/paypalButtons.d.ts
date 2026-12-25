import { type ReactNode } from 'react';
import type { EmbeddedPayment } from '../client/index.js';
import { type Load } from './embedded.js';
import type { CompleteReturnRef } from './types.js';
/** Said when PayPal declined what the payer chose; the button stays, and its next press tries again. */
export declare const PAYPAL_DECLINED_NOTE = "PayPal couldn\u2019t take that payment. Try again, or choose another way to pay.";
export type PaypalButtonStyle = Record<string, string | number>;
type Approval = {
    orderID?: string;
    vaultSetupToken?: string;
};
type ApproveActions = {
    restart?: () => Promise<void>;
};
interface Rendered {
    render(el: HTMLElement): Promise<void>;
    close?(): Promise<void>;
}
export interface PaypalButtonsSdk {
    FUNDING?: {
        PAYPAL?: string;
    };
    Buttons(o: {
        fundingSource?: string;
        style: PaypalButtonStyle;
        createOrder?: () => Promise<string>;
        createVaultSetupToken?: () => Promise<string>;
        onApprove: (data: Approval, actions?: ApproveActions) => Promise<void>;
        onCancel: () => void;
        onError: (err: unknown) => void;
    }): Rendered;
}
/** The words of one use: a refused start without words of its own, PayPal's own error, and a script that didn't load. */
export interface ButtonWords {
    startFailed: string;
    problem: string;
    failed: string;
}
interface PaypalButtonProps {
    /** The button is rendered again when this changes (the client id, a fixed order, the style), and only then. */
    renderKey: string;
    /** Loads PayPal's script and gives its global: window.paypal to pay, the vault's namespace to save. */
    sdk: () => Promise<PaypalButtonsSdk | undefined>;
    /** What a press makes: an order to pay, or a vault setup token to save (PayPal names its callback after it). */
    makes: 'order' | 'setupToken';
    /** Makes it at the press, returning its id; a throw is said in the app's words. */
    create: () => Promise<string>;
    /** PayPal approved the order or setup token with this id; `say` puts a note under the button. */
    approve: (id: string, actions: ApproveActions, say: (note: string) => void) => Promise<void>;
    /** A press is refused while this says so (as while disabled), e.g. once paid. */
    refused?: () => boolean;
    /** True from a press the page let through (its create) until it ends: create threw, PayPal's window closed or erred, or approve settled. */
    onPress?: (pressing: boolean) => void;
    /** Only PayPal's own button, not its "Debit or Credit Card" as well. */
    paypalOnly: boolean;
    style: PaypalButtonStyle;
    words: ButtonWords;
    disabled?: boolean;
    note?: string;
    onLoad?: (load: Load) => void;
    className?: string;
    /** Under the button, e.g. the fallback. */
    children?: ReactNode;
}
/**
 * PayPal's button for one use. The callbacks it is given are read when PayPal calls them, so a fresh closure on every
 * render never renders the button again (which would lose a press under way); only a new `renderKey` does, from a fresh start.
 */
export declare function PaypalButton(a: PaypalButtonProps): import("react").JSX.Element;
export type Capture = (a: {
    processor: 'paypal';
    token: string;
}) => Promise<{
    status: string;
    declined?: true;
    reordered?: true;
} | null>;
/**
 * How a capture after PayPal's approval came out, for every PayPal payment on the page (the buttons and the card fields).
 * declined: PayPal declined what the payer chose, so they may try again here. reordered: declined too, and the checkout
 * has a new order, which the app's start gives at the next press: this one can't be paid any more. failed: the checkout failed (an order made at
 * the press is simply made again at the next one). unknown_or_paid: paid, an error or no answer, for the order's return
 * page, which asks the server how it stands: a capture whose answer was lost may well have taken the money, and a payer
 * told it failed would pay again.
 */
export type CaptureOutcome = 'declined' | 'reordered' | 'failed' | 'unknown_or_paid';
export declare function captureOutcome(capture: Capture, orderId: string): Promise<CaptureOutcome>;
/** An order to pay and the return page it ends on. */
export type PaypalOrder = {
    orderId: string;
    returnUrl: string;
};
/**
 * PayPal's button paying an order, captured with the app's completeReturn on approval. The order is either made before
 * the page showed (an embedded checkout) or made at each press by the app's start. A decline is said and the payer stays:
 * a made order is restarted by PayPal on the same order (where PayPal can't, when the checkout moved to a new order, as a
 * retry's does, and when it failed, the payer goes to the return page, which lets them start again); an order made at the press is simply made again at the
 * next press, so a failed checkout is said like a decline. Once paid, or gone to the return page to find out, no press
 * starts another payment.
 */
export declare function PaypalCaptureButton(a: {
    clientId: string;
    order: PaypalOrder | (() => Promise<PaypalOrder>);
    completeReturn: CompleteReturnRef;
    /** Only PayPal's own button (an order made at the press, or one whose payment_source is PayPal), not its card button too. */
    paypalOnly: boolean;
    navigate?: (url: string) => void;
    disabled?: boolean;
    style?: PaypalButtonStyle;
    note?: string;
    onLoad?: (load: Load) => void;
    /** True from a press (the order made, PayPal's window, the capture) until it ends (OnPagePayment holds its tabs then). */
    onBusy?: (busy: boolean) => void;
    onFallback?: () => void;
    className?: string;
}): import("react").JSX.Element;
type PaypalPayment = Extract<EmbeddedPayment, {
    processor: 'paypal';
}>;
export interface PaypalButtonsProps {
    payment: PaypalPayment;
    /** The app's `completeReturn` (from payments.publicApi()): captures the payment when the buyer approves. */
    completeReturn: CompleteReturnRef;
    /** Starts the same payment as a redirect and sends the buyer there; offered if PayPal's script doesn't load. */
    onFallback?: () => void;
    /** Goes to the return page once paid. Default: a full page load (the app's return page asks again). */
    navigate?: (url: string) => void;
    className?: string;
}
/**
 * PayPal's buttons for an embedded PayPal checkout: the PayPal button and "Debit or Credit Card"
 * (which opens PayPal's card form in the page). On approval the payment is captured at once; if
 * PayPal declines the card, the buyer is told and the buttons let them choose again. Then the buyer
 * goes to the return page with PayPal's token, which shows the outcome as after a redirect.
 */
export declare function PaypalButtons({ payment, completeReturn, onFallback, navigate, className }: PaypalButtonsProps): import("react").JSX.Element;
export {};
//# sourceMappingURL=paypalButtons.d.ts.map