import { type Fetch } from './types.js';
export declare const PAYPAL_SANDBOX_API = "https://api-m.sandbox.paypal.com";
export declare const PAYPAL_LIVE_API = "https://api-m.paypal.com";
export interface PaypalKeys {
    clientId: string;
    clientSecret: string;
    webhookId: string;
    /** PAYPAL_SANDBOX_API or PAYPAL_LIVE_API. */
    apiBase: string;
}
export interface PaypalMoney {
    currency_code: string;
    value: string;
}
export interface PaypalLink {
    href: string;
    rel: string;
    method?: string;
}
export interface PaypalCapture {
    id: string;
    status: 'COMPLETED' | 'DECLINED' | 'PARTIALLY_REFUNDED' | 'PENDING' | 'REFUNDED' | 'FAILED';
    amount?: PaypalMoney;
    custom_id?: string;
    seller_receivable_breakdown?: {
        paypal_fee?: PaypalMoney;
        gross_amount?: PaypalMoney;
        net_amount?: PaypalMoney;
    };
    /** A card payment's reference at the card network, sent with later merchant-initiated charges of the saved card. */
    network_transaction_reference?: {
        id?: string;
        network?: string;
        date?: string;
    };
    supplementary_data?: {
        related_ids?: {
            order_id?: string;
        };
    };
    links?: PaypalLink[];
}
/** What a payment saved with it (vault with purchase): the payment token, VAULTED once saved. */
export interface PaypalVaultAttribute {
    id?: string;
    status?: string;
    customer?: {
        id?: string;
    };
}
export interface PaypalOrder {
    id: string;
    status: 'CREATED' | 'SAVED' | 'APPROVED' | 'VOIDED' | 'COMPLETED' | 'PAYER_ACTION_REQUIRED';
    links?: PaypalLink[];
    payment_source?: {
        card?: {
            brand?: string;
            last_digits?: string;
            attributes?: {
                vault?: PaypalVaultAttribute;
            };
        };
        paypal?: {
            email_address?: string;
            attributes?: {
                vault?: PaypalVaultAttribute;
            };
        };
    };
    purchase_units?: {
        custom_id?: string;
        reference_id?: string;
        amount?: PaypalMoney;
        payments?: {
            captures?: PaypalCapture[];
            refunds?: PaypalRefund[];
        };
    }[];
}
export interface PaypalRefund {
    id: string;
    status: 'CANCELLED' | 'FAILED' | 'PENDING' | 'COMPLETED';
    amount?: PaypalMoney;
    custom_id?: string;
    links?: PaypalLink[];
}
export interface PaypalDispute {
    dispute_id: string;
    status?: string;
    reason?: string;
    dispute_amount?: PaypalMoney;
    disputed_transactions?: {
        seller_transaction_id?: string;
        custom?: string;
    }[];
    dispute_outcome?: {
        outcome_code?: string;
    };
}
export interface PaypalEvent {
    id: string;
    event_type: string;
    create_time?: string;
    resource_type?: string;
    resource: Record<string, unknown>;
}
export interface PaypalOptions {
    fetch: Fetch;
}
/** A client-credentials access token and when it stops working (ms). */
export declare function paypalToken(keys: Pick<PaypalKeys, 'clientId' | 'clientSecret' | 'apiBase'>, now: number, o: PaypalOptions): Promise<{
    token: string;
    expiresAt: number;
}>;
/** One PayPal API call with a token; an error answer becomes a ProcessorError carrying PayPal's first issue (e.g. ORDER_ALREADY_CAPTURED). */
export declare function paypalCall<T>(apiBase: string, token: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body: unknown, o: PaypalOptions & {
    requestId?: string;
    representation?: boolean;
    rawBody?: string;
}): Promise<T>;
export interface OrderInput {
    /** `<app>:<checkoutId>`, the tag every webhook and the reconciliation read back. */
    customId: string;
    description: string;
    amountCents: number;
    returnUrl: string;
    cancelUrl: string;
    brandName?: string;
    /**
     * For PayPal's buttons on the app's own page (JS SDK) instead of a redirect. The order then names no
     * payment_source: the button the buyer presses decides it (PayPal or a card), and a payment_source of
     * paypal would turn the card button away. What experience_context carried goes in application_context,
     * which the buttons still read: no shipping address asked, "Pay Now", the brand name.
     */
    embedded?: boolean;
    /**
     * Save what pays it in PayPal's vault, for a schedule's later charges (vault with purchase). A PayPal
     * account agrees on PayPal's page to recurring charges (RECURRING_PREPAID: the amount may change);
     * a card, typed into Card Fields, is checked (3-D Secure only when the bank asks) and its first
     * payment marked the first of a recurring series, as the card networks ask. The order then names
     * its payment_source, so only that kind of button can pay it.
     */
    save?: {
        kind: 'card' | 'paypal';
        customerId?: string;
        description: string;
    };
    /**
     * The payer's name from the app's form. Card Fields leave out their name field when the page knows it (PayPal's fields
     * can't be filled in), so it goes on the order: the card's name on a saving card order, and `payer` on an order for the
     * page's buttons, which PayPal puts on a card that comes without one (seen in the sandbox, 2026-11-30). A name typed
     * into the field still wins. Not sent on an order paid on PayPal's own page; the library passes it for card orders only.
     */
    payerName?: string;
}
/** The agreement a PayPal account saved for a schedule is made under: recurring, prepaid, the amount free to change. */
export declare const RECURRING_USAGE_PATTERN = "RECURRING_PREPAID";
export declare function orderBody(i: OrderInput): {
    intent: string;
    purchase_units: {
        custom_id: string;
        description: string;
        amount: {
            currency_code: string;
            value: string;
        };
    }[];
    payment_source: {
        card: {
            attributes: {
                customer: {
                    id: string;
                };
                vault: {
                    store_in_vault: string;
                };
                verification: {
                    method: string;
                };
            } | {
                customer?: undefined;
                vault: {
                    store_in_vault: string;
                };
                verification: {
                    method: string;
                };
            };
            stored_credential: {
                payment_initiator: string;
                payment_type: string;
                usage: string;
            };
            experience_context: {
                brand_name?: string | undefined;
                return_url: string;
                cancel_url: string;
            };
            name?: string | undefined;
        };
        paypal?: undefined;
    };
} | {
    intent: string;
    purchase_units: {
        custom_id: string;
        description: string;
        amount: {
            currency_code: string;
            value: string;
        };
    }[];
    payment_source: {
        paypal: {
            attributes: {
                customer: {
                    id: string;
                };
                vault: {
                    store_in_vault: string;
                    usage_type: string;
                    customer_type: string;
                    usage_pattern: string;
                    permit_multiple_payment_tokens: boolean;
                    description: string;
                };
            } | {
                customer?: undefined;
                vault: {
                    store_in_vault: string;
                    usage_type: string;
                    customer_type: string;
                    usage_pattern: string;
                    permit_multiple_payment_tokens: boolean;
                    description: string;
                };
            };
            experience_context: {
                user_action: string;
                shipping_preference: string;
                brand_name?: string | undefined;
                return_url: string;
                cancel_url: string;
            };
        };
        card?: undefined;
    };
} | {
    application_context: {
        brand_name?: string | undefined;
        shipping_preference: string;
        user_action: string;
    };
    payer?: {
        name: {
            given_name: string;
            surname?: string;
        };
    } | undefined;
    intent: string;
    purchase_units: {
        custom_id: string;
        description: string;
        amount: {
            currency_code: string;
            value: string;
        };
    }[];
    payment_source?: undefined;
} | {
    intent: string;
    purchase_units: {
        custom_id: string;
        description: string;
        amount: {
            currency_code: string;
            value: string;
        };
    }[];
    payment_source: {
        paypal: {
            experience_context: {
                brand_name?: string | undefined;
                return_url: string;
                cancel_url: string;
                user_action: string;
                shipping_preference: string;
            };
            attributes?: undefined;
        };
        card?: undefined;
    };
};
/** Where to send the buyer: `payer-action` for orders with experience_context, `approve` for older ones. */
export declare function approveUrl(order: PaypalOrder): string | null;
/** A saved method in PayPal's vault (Payment Method Tokens v3); the parts the library reads. */
export interface PaypalPaymentToken {
    id: string;
    customer?: {
        id?: string;
        merchant_customer_id?: string;
    };
    payment_source?: {
        card?: {
            brand?: string;
            last_digits?: string;
            expiry?: string;
            /** VERIFIED or FAILED (the $0 check at saving). */
            verification_status?: string;
            network_transaction_reference?: {
                id?: string;
                network?: string;
            };
        };
        paypal?: {
            email_address?: string;
            payer_id?: string;
        };
    };
    /** In VAULT.PAYMENT-TOKEN.CREATED for a method saved with a purchase: the order that saved it (not in PayPal's published sample). */
    metadata?: {
        order_id?: string;
    };
}
export interface PaypalSetupToken {
    id: string;
    /** CREATED, PAYER_ACTION_REQUIRED (the buyer approves on PayPal, or 3-D Secure), APPROVED, VAULTED, TOKENIZED. */
    status: string;
    customer?: {
        id?: string;
        merchant_customer_id?: string;
    };
    /** A PayPal account's also says the agreement the payer is asked to approve (usage_pattern). */
    payment_source?: PaypalPaymentToken['payment_source'] & {
        paypal?: {
            usage_pattern?: string;
        };
    };
    links?: PaypalLink[];
}
export interface SetupTokenInput {
    kind: 'card' | 'paypal';
    /** The owner's PayPal customer, once they have one, so every method they save is under it. */
    customerId?: string;
    /**
     * The app's own tag for the owner (`<app>.<type>.<id>`), stored by PayPal on the setup token and every
     * saved method. Saving checks it, so a setup token from someone else's browser can't be saved as yours.
     */
    merchantCustomerId: string;
    /** For a PayPal account: what the buyer agrees to, shown on PayPal's page. */
    description: string;
    returnUrl: string;
    cancelUrl: string;
    brandName?: string;
    /** The payer's name, the card's when Card Fields leave out their name field (a name typed into it still wins); unused for a PayPal account. */
    payerName?: string;
    /** A PayPal account's agreement; default UNSCHEDULED_POSTPAID (charged when something is owed), RECURRING_USAGE_PATTERN for a schedule. */
    usagePattern?: string;
}
/**
 * A card is checked when it is saved: PayPal runs a $0 authorization (or a small one where the bank
 * has no $0 check) and 3-D Secure only where the bank requires it. A PayPal account is saved for
 * unscheduled charges after the fact (UNSCHEDULED_POSTPAID: we charge when a bid wins), the buyer
 * agreeing on PayPal's page; several saved accounts per customer are allowed (the default is one).
 */
export declare function setupTokenBody(i: SetupTokenInput): {
    customer: {
        merchant_customer_id: string;
        id?: string | undefined;
    };
    payment_source: {
        card: {
            verification_method: string;
            experience_context: {
                brand_name?: string | undefined;
                return_url: string;
                cancel_url: string;
            };
            name?: string | undefined;
        };
        paypal?: undefined;
    };
} | {
    customer: {
        merchant_customer_id: string;
        id?: string | undefined;
    };
    payment_source: {
        paypal: {
            description: string;
            usage_pattern: string;
            usage_type: string;
            customer_type: string;
            permit_multiple_payment_tokens: boolean;
            experience_context: {
                shipping_preference: string;
                brand_name?: string | undefined;
                return_url: string;
                cancel_url: string;
            };
        };
        card?: undefined;
    };
};
export interface VaultChargeInput {
    customId: string;
    description: string;
    amountCents: number;
    kind: 'card' | 'paypal';
    /** The saved method's payment token id. */
    vaultId: string;
    /**
     * A schedule's charge: a card is marked RECURRING (not UNSCHEDULED), with its first payment's
     * network reference when known; a PayPal account saved under a usage pattern says it again.
     */
    recurring?: {
        usagePattern?: string;
        networkRef?: {
            id: string;
            network?: string;
            date?: string;
        };
    };
}
/**
 * An order on a saved method, captured at once. A card is marked a merchant-initiated, unscheduled
 * charge of a stored card (the card networks require it; PayPal fills in the earlier transaction).
 */
export declare function vaultChargeBody(i: VaultChargeInput): {
    intent: string;
    purchase_units: {
        custom_id: string;
        invoice_id: string;
        description: string;
        amount: {
            currency_code: string;
            value: string;
        };
    }[];
    payment_source: {
        card: {
            vault_id: string;
            stored_credential: {
                previous_network_transaction_reference?: {
                    date?: string | undefined;
                    network?: string | undefined;
                    id: string;
                } | undefined;
                payment_initiator: string;
                payment_type: string;
                usage: string;
            };
        };
        paypal?: undefined;
    } | {
        paypal: {
            stored_credential?: {
                payment_initiator: string;
                usage: string;
                usage_pattern: string;
            } | undefined;
            vault_id: string;
        };
        card?: undefined;
    };
};
/**
 * PayPal's issues that mean the card or account said no to a charge; asking again won't change it.
 * From the Orders v2 error reference (UNPROCESSABLE_ENTITY), looked up 2026-11-19.
 */
export declare const PAYPAL_DECLINE_ISSUES: ReadonlySet<string>;
/** "Visa •••• 4242" for a saved card, "PayPal (jo@example.com)" for an account; null when PayPal said too little. */
export declare function paymentTokenLabel(t: Pick<PaypalPaymentToken, 'payment_source'>): {
    kind: 'card' | 'paypal';
    label: string;
} | null;
type Call = {
    apiBase: string;
    token: string;
    fetch: Fetch;
};
export declare const paypal: {
    createOrder: (c: Call, i: OrderInput, requestId: string) => Promise<PaypalOrder>;
    getOrder: (c: Call, id: string) => Promise<PaypalOrder>;
    /** Throws ProcessorError with code ORDER_ALREADY_CAPTURED (422) when it was captured before. */
    captureOrder: (c: Call, id: string, requestId: string) => Promise<PaypalOrder>;
    getCapture: (c: Call, id: string) => Promise<PaypalCapture>;
    refundCapture: (c: Call, captureId: string, r: {
        amountCents: number;
        customId: string;
        note?: string;
    }, requestId: string) => Promise<PaypalRefund>;
    getRefund: (c: Call, id: string) => Promise<PaypalRefund>;
    createSetupToken: (c: Call, i: SetupTokenInput, requestId: string) => Promise<PaypalSetupToken>;
    getSetupToken: (c: Call, id: string) => Promise<PaypalSetupToken>;
    /** Turns an approved setup token into a saved method (its id is the vault_id later charges use). */
    createPaymentToken: (c: Call, setupTokenId: string, requestId: string) => Promise<PaypalPaymentToken>;
    /** 204 even for a token already deleted (checked in the sandbox, 2026-11-19). */
    deletePaymentToken: (c: Call, id: string) => Promise<null>;
    /** Charges a saved card or PayPal account; PayPal captures at once and answers with the captured order. */
    chargeVaulted: (c: Call, i: VaultChargeInput, requestId: string) => Promise<PaypalOrder>;
    listWebhooks: (c: Call) => Promise<{
        webhooks?: PaypalWebhook[];
    }>;
    createWebhook: (c: Call, url: string, events: readonly string[]) => Promise<PaypalWebhook>;
    /** Only `replace` of /url and /event_types is allowed; the same list again answers 400 WEBHOOK_PATCH_REQUEST_NO_CHANGE. */
    setWebhookEvents: (c: Call, id: string, events: readonly string[]) => Promise<PaypalWebhook>;
    deleteWebhook: (c: Call, id: string) => Promise<null>;
};
export interface PaypalWebhook {
    id: string;
    url: string;
    event_types: {
        name: string;
    }[];
}
/**
 * Every PayPal event the library acts on; the webhook is registered with exactly these. DECLINED is
 * the v2 capture failure and DENIED the v1 one; both are taken.
 */
export declare const PAYPAL_EVENTS: readonly ["CHECKOUT.ORDER.APPROVED", "PAYMENT.CAPTURE.COMPLETED", "PAYMENT.CAPTURE.PENDING", "PAYMENT.CAPTURE.DECLINED", "PAYMENT.CAPTURE.DENIED", "PAYMENT.CAPTURE.REFUNDED", "PAYMENT.CAPTURE.REVERSED", "CUSTOMER.DISPUTE.CREATED", "CUSTOMER.DISPUTE.RESOLVED", "VAULT.PAYMENT-TOKEN.DELETED", "VAULT.PAYMENT-TOKEN.CREATED"];
/** The order, or null when PayPal doesn't know it (it forgets orders nobody approved after a while). */
export declare function getOrderOrNull(c: Call, id: string): Promise<PaypalOrder | null>;
/**
 * A capture from a webhook (PAYMENT.CAPTURE.*), or read by its id, as the order the settle path reads: its order id and the capture alone. The
 * event doesn't say how the order stands, so it is COMPLETED only when the capture completed; a pending or declined
 * capture is an APPROVED order (the payer approved, no money taken yet), never a completed one.
 */
export declare function captureEventOrder(capture: PaypalCapture, orderId: string): PaypalOrder;
/** The capture of a captured order (the first unit's first capture). */
export declare function orderCapture(order: PaypalOrder): PaypalCapture | null;
/**
 * What an order paid with vault-with-purchase saved: the payment token (once VAULTED), its customer,
 * a label, and a card's network reference from the capture. Null when nothing was saved (yet).
 */
export declare function orderVault(order: PaypalOrder): {
    paymentTokenId: string;
    customerId: string;
    kind: 'card' | 'paypal';
    label: string;
    networkRef?: {
        id: string;
        network?: string;
        date?: string;
    };
} | null;
/** How an order was paid, from its payment_source: PayPal's own button (paypal) or a card (Card Fields, the buttons' card form). Null when it doesn't say. */
export declare function orderMethod(order: PaypalOrder): 'card' | 'paypal' | null;
/** A card's network reference from an order's capture, which later recurring charges quote. */
export declare function orderNetworkRef(order: PaypalOrder): {
    id: string;
    network?: string;
    date?: string;
} | null;
/**
 * What an order says about a save PayPal hasn't finished: its customer, when it names one (the
 * documented APPROVED answer doesn't), and the card's network reference, which the token sent later
 * by VAULT.PAYMENT-TOKEN.CREATED may not carry.
 */
export declare function orderVaultWaiting(order: PaypalOrder): {
    customerId?: string;
    networkRef?: {
        id: string;
        network?: string;
        date?: string;
    };
};
export declare function orderCustomId(order: PaypalOrder): string | null;
/** The order a capture belongs to. */
export declare const captureOrderId: (c: PaypalCapture) => string | null;
/** The capture a refund belongs to. */
export declare const refundCaptureId: (r: PaypalRefund) => string | null;
export declare const moneyCents: (m: PaypalMoney | undefined) => number | null;
/** What PayPal kept on a capture, when it says. */
export declare const captureFee: (c: PaypalCapture) => number | null;
/** The transmission headers PayPal signs a webhook with. */
export declare const PAYPAL_SIGNATURE_HEADERS: readonly ["paypal-auth-algo", "paypal-cert-url", "paypal-transmission-id", "paypal-transmission-sig", "paypal-transmission-time"];
/**
 * Asks PayPal whether a webhook is genuine (POST /v1/notifications/verify-webhook-signature). The
 * raw body is spliced into the request as it came, not parsed and serialised again, so PayPal checks
 * the exact bytes it signed.
 */
export declare function verifyPaypalWebhook(keys: PaypalKeys, token: string, headers: Headers, rawBody: string, o: PaypalOptions): Promise<boolean>;
export declare function parsePaypalEvent(payload: string): PaypalEvent | null;
export interface FoundTransaction {
    /** The capture id (or refund id, for a refund). */
    transactionId: string;
    customField: string | null;
    amountCents: number;
    /** D denied (no money taken), P pending, S completed, V completed, then given back in full. */
    status: string;
    eventCode: string;
}
/**
 * Transaction Search (GET /v1/reporting/transactions), one page. It needs the Transaction Search
 * permission on the REST app; without it PayPal answers 403 NOT_AUTHORIZED, which callers treat as
 * "not available here". Transactions show up there up to three hours late. Windows are at most 31 days.
 */
export declare function searchTransactions(c: Call, q: {
    start: number;
    end: number;
    page: number;
}): Promise<{
    transactions: FoundTransaction[];
    totalPages: number;
}>;
/** One line of the PayPal account's history, with the other party (PayPal calls them the payer, whichever way the money went). */
export interface PaypalActivity {
    transactionId: string;
    /** When it was made (ms). */
    at: number;
    eventCode: string;
    /** The event code in words ("Website payment", "Refund"). */
    type: string;
    /** in: money to the account; out: money from it (refunds, payments sent). */
    direction: 'in' | 'out';
    /** Signed, as PayPal reports it: negative is money out. */
    amountCents: number;
    /** PayPal's fee, signed (negative is a fee taken); null when none. */
    feeCents: number | null;
    currency: string;
    /** S success, P pending, V reversed, D denied. */
    status: string;
    name: string | null;
    /** Lower-cased. */
    email: string | null;
    subject: string | null;
    note: string | null;
    /** Item names from the cart, in order. */
    items: string[];
    invoiceId: string | null;
    customField: string | null;
    /** The transaction this one refers to (a refund's payment). */
    referenceId: string | null;
}
/** A Transaction Search event code in words: the code itself when PayPal's list has nothing plainer. */
export declare const paypalEventType: (code: string) => string;
/**
 * Transaction Search with the other party and cart, one page: the whole account's history, not only
 * this library's payments. Same limits as searchTransactions (the permission, 31-day windows, three
 * hours late), and PayPal keeps three years. It can't filter by email: callers filter what comes back.
 */
export declare function searchActivity(c: Call, q: {
    start: number;
    end: number;
    page: number;
}): Promise<{
    activity: PaypalActivity[];
    totalPages: number;
}>;
/** The transaction on PayPal's own site, for an admin to open. */
export declare const paypalActivityUrl: (apiBase: string, transactionId: string) => string;
/**
 * The id the library gives a method saved in PayPal's vault, `paypal:<payment token id>`, so one
 * `paymentMethodId` names either processor's methods (Stripe's start `pm_`).
 */
export declare const paypalMethodId: (paymentTokenId: string) => string;
/** The payment token id in a library method id, or null when it isn't a PayPal one. */
export declare function paypalTokenOf(paymentMethodId: string): string | null;
export {};
//# sourceMappingURL=paypal.d.ts.map