import { type RefObject } from 'react';
import type { EmbeddedPayment } from '../client/index.js';
import type { Processor } from '../core/types.js';
type StripePayment = Extract<EmbeddedPayment, {
    processor: 'stripe';
}>;
/** Stripe.js for the API version the library calls (2026-10-28.endive); Stripe versions its script by name. */
export declare const STRIPE_JS = "https://js.stripe.com/endive/stripe.js";
/**
 * How long a script or Stripe's embedded Checkout may take before it is given up as failed, so one
 * that never answers can't hold up the next (a reload isn't needed to try again).
 */
export declare const GIVE_UP_MS = 30000;
/** PayPal's JS SDK for one REST app: buttons only, card and PayPal, no Venmo or Pay Later. */
export declare function paypalSdkUrl(clientId: string): string;
/** @internal For tests: forget every script loaded so far, and the embedded Checkout. */
export declare function forgetScripts(): void;
/**
 * Loads a script once per address (every mount shares it); resolves once it has run and set `global`
 * on window. A failed load, one with no answer after GIVE_UP_MS, or one that ran without setting
 * `global` (a blocker that stubs the script out) is forgotten, so a later mount tries again.
 */
export declare function loadScript(src: string, global: string, attributes?: Record<string, string>): Promise<void>;
export type Load = 'loading' | 'slow' | 'ready' | 'failed';
/**
 * "Having trouble?" with the processor's own page, shown when its script is slow or failed: the one fallback of every
 * form on the page (the embedded ones, OnPagePayment's). `error` is what the press got back, when the caller starts the redirect itself.
 */
export declare function Fallback(a: {
    load: Load;
    processor: Processor;
    onFallback?: () => void;
    disabled?: boolean;
    error?: string | null;
    className?: string;
}): import("react").JSX.Element | null;
/** Tells the app how a processor's form is loading (onLoad), e.g. so it can offer the processor's own page when it fails. */
export declare function useReportLoad(load: Load, onLoad: ((load: Load) => void) | undefined): void;
/** Tells the app (OnPagePayment) whether a press is under way on a form, so it can hold what would change the form under it. */
export declare function useReportBusy(busy: boolean, onBusy: ((busy: boolean) => void) | undefined): void;
/**
 * useReportBusy for the form that has the press. A form taken off the page during a press reports false itself, as its
 * state no longer can: at once when nothing is in flight (PayPal's window closed with its button), else when `inFlight`
 * (the payment being confirmed or captured) has settled, so the app never hears that a payment under way is over.
 */
export declare function useReportPress(busy: boolean, onBusy: ((busy: boolean) => void) | undefined, inFlight: RefObject<Promise<unknown> | null>): void;
/** Marks the load slow after SLOW_MS unless it settled first, or while `waiting` (nothing is being loaded yet). */
export declare function useSlow(load: Load, setLoad: (l: Load) => void, waiting?: boolean): void;
export interface StripeEmbeddedCheckoutProps {
    payment: StripePayment;
    /** The app's Stripe publishable key (pk_test_… / pk_live_…), the same account as its secret key. */
    publishableKey: string;
    /** Starts the same payment as a redirect and sends the buyer there; offered if Stripe.js doesn't load. */
    onFallback?: () => void;
    className?: string;
}
/**
 * Stripe's embedded Checkout for an embedded Stripe checkout (a card or a bank account, whichever the
 * checkout was started for). Stripe sends the buyer to the return page when they have paid.
 */
export declare function StripeEmbeddedCheckout({ payment, publishableKey, onFallback, className }: StripeEmbeddedCheckoutProps): import("react").JSX.Element;
export {};
//# sourceMappingURL=embedded.d.ts.map