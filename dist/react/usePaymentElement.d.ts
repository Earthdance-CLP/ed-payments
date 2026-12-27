import { type RefObject } from 'react';
import { type Load } from './embedded.js';
import { type ElementOptions, type Form, type Payer, type StripeAppearance, type StripeElementsOptions } from './stripeElements.js';
export interface PaymentElementProps {
    publishableKey: string;
    options: Omit<StripeElementsOptions, 'appearance'>;
    appearance?: StripeAppearance;
    /** The payer changed the fields. */
    onChange?: () => void;
    /** The Payment Element's own options: its tabs' order, the billing details it doesn't ask for. */
    element?: ElementOptions;
    /** A new payment's form, whose intent isn't made yet: new methods or setupFutureUsage are applied in place. */
    inPlace?: boolean;
    /** A press is under way: changes in place wait, so the form stays what the intent is made for. */
    hold?: boolean;
    /** The payer's name and email, filled in for Link and any field Stripe still shows; a new one is filled in in place. */
    payer?: Payer;
}
/**
 * Loads Stripe.js and mounts a Payment Element in `box` for these options. Changing the options mounts
 * it again; changing only the appearance or the amount updates it in place, keeping what the payer typed, as does
 * changing the methods or setupFutureUsage when `inPlace` (a new payment's form, whose intent isn't made yet): held
 * while `hold` (a press under way, so the form stays what the intent is made for), mounted again if Stripe.js refuses
 * it, and `updated()` waits for one Stripe is still applying. A
 * payment form waits for an amount Stripe takes (a whole number of cents above zero) before it mounts, and an amount
 * that isn't one later leaves the form at the last one; `amountOk` says whether the current one is.
 */
export declare function usePaymentElement({ publishableKey, options: { amount: amountNow, ...options }, appearance, onChange, element, inPlace, hold, payer, }: PaymentElementProps): {
    box: RefObject<HTMLDivElement | null>;
    form: RefObject<Form | null>;
    load: Load;
    amountOk: boolean;
    updated: () => Promise<unknown> | null;
    waiting: boolean;
};
//# sourceMappingURL=usePaymentElement.d.ts.map