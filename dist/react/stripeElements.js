// What the library's Stripe forms tell Stripe.js: the parts of Stripe.js they use, and the Elements options for each
// form. The options come from the same constants as the server's intents (core/savedMethods.ts), because Stripe refuses
// to confirm an intent whose method types or options differ from the form's.
import { SAVED_METHOD_TYPES, bankAccountOptions, stripeMethodType } from '../core/savedMethods.js';
export const stripeJs = () => window.Stripe;
/** The method options for these types only, e.g. none for a card alone; a bank account verified as the server's intent is (bankAccountOptions). */
const optionsFor = (types, verification, saveForLater) => types.includes('us_bank_account') ? { us_bank_account: bankAccountOptions(verification, saveForLater) } : {};
/**
 * For saving a method of these kinds (all of them when empty), the same as the SetupIntent
 * payments.setupPaymentMethod makes for them: usage off_session, bank accounts verified at once.
 */
export function saveMethodElementsOptions(methods, appearance) {
    const types = methods.length ? methods.map(stripeMethodType) : [...SAVED_METHOD_TYPES];
    return { mode: 'setup', currency: 'usd', setupFutureUsage: 'off_session', allowedPaymentMethodTypes: types, paymentMethodOptions: optionsFor(types), appearance };
}
/** For paying amountCents on the page, the same as the PaymentIntent payments.retryOnSession makes: a card or a bank account. */
export function retryPaymentElementsOptions(amountCents, appearance) {
    const types = [...SAVED_METHOD_TYPES];
    return { mode: 'payment', currency: 'usd', amount: amountCents, allowedPaymentMethodTypes: types, paymentMethodOptions: optionsFor(types), appearance };
}
/**
 * For a new payment of amountCents made at the press (payments.start or startScheduleCheckout with ui 'onPage'): the
 * same as the PaymentIntent the library makes for it, a card or a bank account, saved for later on a schedule's first payment.
 * bankVerification as the start's: microdeposits lets the payer type a bank account in when theirs can't be signed in to.
 */
export function onPagePaymentElementsOptions(amountCents, o = {}, appearance) {
    const types = o.methods?.length ? o.methods.map(stripeMethodType) : [...SAVED_METHOD_TYPES];
    const options = {
        mode: 'payment',
        currency: 'usd',
        amount: amountCents,
        allowedPaymentMethodTypes: types,
        paymentMethodOptions: optionsFor(types, o.bankVerification, o.saveForLater),
        appearance,
    };
    return o.saveForLater ? { ...options, setupFutureUsage: 'off_session' } : options;
}
/**
 * Card first, then the bank account (SAVED_METHOD_TYPES is in that order), the first one open: with no layout, Stripe
 * sometimes starts the form collapsed, so a payer who already picked Card has to open Card again.
 */
export const ELEMENT_OPTIONS = { paymentMethodOrder: [...SAVED_METHOD_TYPES], layout: { type: 'accordion', defaultCollapsed: false } };
/** With the payer given by the app: Stripe's fields don't ask their name and email again. */
const PAYER_FIELDS = { ...ELEMENT_OPTIONS, fields: { billingDetails: { name: 'never', email: 'never' } } };
/** A phone number as Stripe's fields read it (E.164) when it is plainly one; else as typed, trimmed; none when blank. */
export function phoneForStripe(phone) {
    const typed = phone?.trim();
    if (!typed)
        return undefined;
    const digits = typed.replace(/\D/g, '');
    if (typed.startsWith('+'))
        return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : typed;
    if (digits.length === 10)
        return `+1${digits}`;
    if (digits.length === 11 && digits.startsWith('1'))
        return `+${digits}`;
    return typed;
}
export const defaultValuesFor = (payer) => {
    const phone = phoneForStripe(payer.phone);
    return { billingDetails: { name: payer.name, email: payer.email, ...(phone ? { phone } : {}) } };
};
/**
 * The Payment Element's options for a form: the payer's name and email not asked again when the app gives them, and Link
 * hidden when the app turns it off (link false). Link is Stripe's display only (wallets.link 'never'): the intents the
 * library makes allow card and us_bank_account, which a payment through Link is too (a card PaymentMethod), so they
 * need nothing to match.
 */
export const elementOptionsFor = (payer, link = true) => {
    const base = payer ? PAYER_FIELDS : ELEMENT_OPTIONS;
    return link ? base : { ...base, wallets: { link: 'never' } };
};
/** The payer's name and email on the payment method at the confirm, as Stripe needs them once its fields don't ask (a bank account's name, say). */
export const billingFor = (payer) => (payer ? { payment_method_data: { billing_details: { name: payer.name, email: payer.email } } } : {});
export const methodIdOf = (si) => (typeof si?.payment_method === 'string' ? si.payment_method : (si?.payment_method?.id ?? null));
//# sourceMappingURL=stripeElements.js.map