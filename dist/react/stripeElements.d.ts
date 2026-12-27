import { type BankAccountOptions, type BankVerification, type SavedMethodType } from '../core/savedMethods.js';
import type { SavedMethodKind } from '../core/types.js';
/**
 * Stripe's Appearance API (https://docs.stripe.com/elements/appearance-api): a theme ('stripe',
 * 'night', 'flat'), variables and rules. Stripe's frames can't see the page's CSS or its theme, so
 * colors are literal; pass the dark ones when the page is dark.
 */
export interface StripeAppearance {
    theme?: 'stripe' | 'night' | 'flat';
    variables?: Record<string, string>;
    rules?: Record<string, Record<string, string>>;
    labels?: 'above' | 'floating';
}
/** The Elements options for a deferred intent (https://docs.stripe.com/payments/accept-a-payment-deferred). */
export interface StripeElementsOptions {
    mode: 'setup' | 'payment';
    currency: 'usd';
    amount?: number;
    setupFutureUsage?: 'off_session';
    allowedPaymentMethodTypes: SavedMethodType[];
    paymentMethodOptions: {
        us_bank_account?: BankAccountOptions;
    };
    appearance?: StripeAppearance;
}
export interface StripeError {
    message?: string;
    type?: string;
    code?: string;
    /** The PaymentIntent a confirm was refused for, when Stripe names it. */
    payment_intent?: {
        id?: string;
        status?: string;
    };
}
/** The Payment Element's own options: the order of the tabs, the billing details it doesn't ask for, and Link hidden. */
export interface ElementOptions {
    paymentMethodOrder: string[];
    layout: {
        type: 'accordion';
        defaultCollapsed: false;
    };
    fields?: {
        billingDetails: {
            name: 'never';
            email: 'never';
        };
    };
    wallets?: {
        link: 'never';
    };
}
/** What the Payment Element starts with (https://docs.stripe.com/js/elements_object/create_payment_element): Link's email box reads the email. */
export interface DefaultValues {
    billingDetails: {
        name: string;
        email: string;
        phone?: string;
    };
}
export interface PaymentElement {
    mount(el: HTMLElement): void;
    update(o: {
        defaultValues: DefaultValues;
    }): void;
    destroy(): void;
    on(event: 'ready' | 'change' | 'loaderror', handler: (e: {
        error?: StripeError;
    }) => void): void;
}
export interface Elements {
    create(type: 'payment', o: ElementOptions & {
        defaultValues?: DefaultValues;
    }): PaymentElement;
    submit(): Promise<{
        error?: StripeError;
    }>;
    /** Since Stripe.js dahlia, a Promise settled once every element has the change. */
    update(o: {
        appearance?: StripeAppearance;
        amount?: number;
    } | InPlace): void | Promise<unknown>;
}
interface Confirm {
    elements: Elements;
    clientSecret: string;
    redirect: 'if_required';
    confirmParams: {
        return_url: string;
        payment_method_data?: {
            billing_details: Payer;
        };
    };
}
export type SetupIntent = {
    status: string;
    payment_method: string | {
        id: string;
    } | null;
};
export type PaymentIntent = {
    id?: string;
    status: string;
    next_action?: {
        type?: string;
    } | null;
};
export interface StripeJs {
    elements(o: StripeElementsOptions): Elements;
    confirmSetup(o: Confirm): Promise<{
        error?: StripeError;
        setupIntent?: SetupIntent;
    }>;
    confirmPayment(o: Confirm): Promise<{
        error?: StripeError;
        paymentIntent?: PaymentIntent;
    }>;
    retrieveSetupIntent(clientSecret: string): Promise<{
        error?: StripeError;
        setupIntent?: SetupIntent;
    }>;
}
export declare const stripeJs: () => ((publishableKey: string) => StripeJs) | undefined;
/** Who is paying, as the app's own form already asked. */
export interface Payer {
    name: string;
    email: string;
    /**
     * Their phone number, as typed or in E.164 (+14135550123): it fills in the mobile number Link asks for when the payer
     * saves their details with Link. A US number of 10 digits (or 11 starting with 1) is sent as +1…, one starting with +
     * as + and its digits; anything else as typed.
     */
    phone?: string;
}
/**
 * For saving a method of these kinds (all of them when empty), the same as the SetupIntent
 * payments.setupPaymentMethod makes for them: usage off_session, bank accounts verified at once.
 */
export declare function saveMethodElementsOptions(methods: readonly SavedMethodKind[], appearance?: StripeAppearance): StripeElementsOptions;
/** For paying amountCents on the page, the same as the PaymentIntent payments.retryOnSession makes: a card or a bank account. */
export declare function retryPaymentElementsOptions(amountCents: number, appearance?: StripeAppearance): StripeElementsOptions;
/**
 * For a new payment of amountCents made at the press (payments.start or startScheduleCheckout with ui 'onPage'): the
 * same as the PaymentIntent the library makes for it, a card or a bank account, saved for later on a schedule's first payment.
 * bankVerification as the start's: microdeposits lets the payer type a bank account in when theirs can't be signed in to.
 */
export declare function onPagePaymentElementsOptions(amountCents: number, o?: {
    saveForLater?: boolean;
    methods?: readonly SavedMethodKind[];
    bankVerification?: BankVerification;
}, appearance?: StripeAppearance): StripeElementsOptions;
/**
 * Card first, then the bank account (SAVED_METHOD_TYPES is in that order), the first one open: with no layout, Stripe
 * sometimes starts the form collapsed, so a payer who already picked Card has to open Card again.
 */
export declare const ELEMENT_OPTIONS: ElementOptions;
/** A phone number as Stripe's fields read it (E.164) when it is plainly one; else as typed, trimmed; none when blank. */
export declare function phoneForStripe(phone: string | undefined): string | undefined;
export declare const defaultValuesFor: (payer: Payer) => DefaultValues;
/**
 * The Payment Element's options for a form: the payer's name and email not asked again when the app gives them, and Link
 * hidden when the app turns it off (link false). Link is Stripe's display only (wallets.link 'never'): the intents the
 * library makes allow card and us_bank_account, which a payment through Link is too (a card PaymentMethod), so they
 * need nothing to match.
 */
export declare const elementOptionsFor: (payer: Payer | undefined, link?: boolean) => ElementOptions;
/** The payer's name and email on the payment method at the confirm, as Stripe needs them once its fields don't ask (a bank account's name, say). */
export declare const billingFor: (payer: Payer | undefined) => {
    payment_method_data: {
        billing_details: {
            name: string;
            email: string;
        };
    };
} | {
    payment_method_data?: undefined;
};
export type Form = {
    stripe: StripeJs;
    elements: Elements;
};
/**
 * What elements.update changes on a mounted payment form (https://docs.stripe.com/js/elements_object/update), so a new
 * frequency or method keeps what the payer typed; null takes setupFutureUsage off again (Stripe.js's own types allow it).
 */
export type InPlace = Pick<StripeElementsOptions, 'allowedPaymentMethodTypes' | 'paymentMethodOptions'> & {
    setupFutureUsage: 'off_session' | null;
};
export declare const methodIdOf: (si: SetupIntent | undefined) => string | null;
export {};
//# sourceMappingURL=stripeElements.d.ts.map