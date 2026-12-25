import { type ReactNode } from 'react';
import type { CancelCheckoutRef } from './types.js';
import type { Verification } from './useCheckoutReturn.js';
/** The default words; pass any of them in `words` to say it the app's way. */
export declare const VERIFYING_WORDS: {
    heading: string;
    body: string;
    link: string;
    /** arrives and deadline as dates already written out (e.g. "Friday, December 4"). */
    dates: (arrives: string, deadline: string) => string;
    giveUp: string;
    giveUpButton: string;
    giveUpConfirm: string;
    giveUpFailed: string;
    giveUpUnknown: string;
    checkAgain: string;
};
export type VerifyingWords = typeof VERIFYING_WORDS;
/**
 * What the payer needs to give the payment up and pay another way. Only for payments made on the app's own page
 * (ui: 'onPage'): Stripe can't cancel one made in its Checkout, redirected to or embedded, so the server refuses that.
 */
export interface GiveUpVerifying {
    /** The app's `cancelCheckout` (from payments.publicApi()). */
    cancelCheckout: CancelCheckoutRef;
    /** What the app's start returned to this payer, which the app kept for its return page (completeReturn doesn't tell it). */
    checkoutId: string;
    /**
     * The server answered: `abandoned` (cancelled: they can pay another way), or `processing` or `paid` when they had
     * confirmed the deposits after all. `unknown` when its answer never came and the payer pressed Check again. Pass useCheckoutReturn's `retry`, so the page shows how the payment stands now.
     */
    onDone: (status: string) => void;
}
/**
 * What useCheckoutReturn's verifying state shows: a heading, what to do, Stripe's link and the dates. verification null
 * (Stripe gave none): the words without link or dates; Stripe's email still has the link. With `giveUp`, a button for a
 * payer who won't wait or typed the wrong account, asked twice.
 */
export declare function CheckoutVerifying({ verification, words, giveUp, className, }: {
    verification: Verification | null;
    words?: Partial<VerifyingWords>;
    giveUp?: GiveUpVerifying;
    className?: string;
}): ReactNode;
//# sourceMappingURL=CheckoutVerifying.d.ts.map