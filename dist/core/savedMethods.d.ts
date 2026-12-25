import type { SavedMethodKind } from './types.js';
/**
 * What a saved method may be: a card or a US bank account. Since 2026-09-30.endive PaymentIntents and
 * SetupIntents take `allowed_payment_method_types` (`payment_method_types` answers 400
 * payment_method_types_no_longer_supported); Stripe drops a listed type the account hasn't switched on.
 */
export declare const SAVED_METHOD_TYPES: readonly ["card", "us_bank_account"];
export type SavedMethodType = (typeof SAVED_METHOD_TYPES)[number];
/** Stripe's payment method type for a kind. */
export declare const stripeMethodType: (kind: SavedMethodKind) => SavedMethodType;
/**
 * How a new bank payment's account is verified (a start's bankVerification): instant, through Financial Connections only
 * (the default), or microdeposits, which lets a payer whose bank Stripe can't connect to type the account in and confirm
 * two small deposits days later (Stripe's automatic). A payment that also saves the method for later stays instant,
 * as saved methods are charged with nobody there to confirm anything.
 */
export type BankVerification = 'instant' | 'microdeposits';
export type BankAccountOptions = {
    verification_method: 'instant' | 'automatic';
    financial_connections: {
        permissions: 'payment_method'[];
    };
};
/** The us_bank_account options for a new payment, the same on the server's intent or session and the browser's form. */
export declare const bankAccountOptions: (verification: BankVerification | undefined, saveForLater?: boolean) => BankAccountOptions;
/**
 * Saved methods' bank accounts are verified at once through Financial Connections only: micro-deposits take a day or
 * two, and a saved method is charged later with nobody there to confirm them.
 */
export declare const SAVED_METHOD_OPTIONS: {
    us_bank_account: BankAccountOptions;
};
//# sourceMappingURL=savedMethods.d.ts.map