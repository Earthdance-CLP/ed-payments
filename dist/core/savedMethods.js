// What a saved method may be. One source for the server (SetupIntents, on-session PaymentIntents)
// and the browser (the Payment Element in deferred-intent mode, see src/react/stripeElements.ts): Stripe
// refuses to confirm an intent whose method types or options differ from the form's.
/**
 * What a saved method may be: a card or a US bank account. Since 2026-09-30.endive PaymentIntents and
 * SetupIntents take `allowed_payment_method_types` (`payment_method_types` answers 400
 * payment_method_types_no_longer_supported); Stripe drops a listed type the account hasn't switched on.
 */
export const SAVED_METHOD_TYPES = ['card', 'us_bank_account'];
/** Stripe's payment method type for a kind. */
export const stripeMethodType = (kind) => (kind === 'ach' ? 'us_bank_account' : 'card');
/** The us_bank_account options for a new payment, the same on the server's intent or session and the browser's form. */
export const bankAccountOptions = (verification, saveForLater) => ({
    verification_method: verification === 'microdeposits' && !saveForLater ? 'automatic' : 'instant',
    financial_connections: { permissions: ['payment_method'] },
});
/**
 * Saved methods' bank accounts are verified at once through Financial Connections only: micro-deposits take a day or
 * two, and a saved method is charged later with nobody there to confirm them.
 */
export const SAVED_METHOD_OPTIONS = { us_bank_account: bankAccountOptions('instant') };
//# sourceMappingURL=savedMethods.js.map