// PayPal over plain fetch: OAuth client-credentials tokens, Orders v2, Payments v2 refunds, the
// webhook-signature check (an API call; PayPal has no local HMAC), and Transaction Search. Shapes
// follow PayPal's published OpenAPI specs (Orders 2.36, Payments v2, Webhooks v1, Transaction
// Search v1), looked up 2026-11-16.
//
// Two things those specs say that the old ed-market code didn't do: an order made with
// `payment_source.paypal.experience_context` (which replaces the deprecated `application_context`)
// answers PAYER_ACTION_REQUIRED with a `payer-action` link, not `approve`; and `PayPal-Request-Id`
// makes create, capture and refund safe to repeat.
import { centsToDecimal, decimalToCents } from './money.js';
import { ProcessorError, processorTimeout } from './types.js';
export const PAYPAL_SANDBOX_API = 'https://api-m.sandbox.paypal.com';
export const PAYPAL_LIVE_API = 'https://api-m.paypal.com';
/** A client-credentials access token and when it stops working (ms). */
export async function paypalToken(keys, now, o) {
    let res;
    try {
        res = await o.fetch(`${keys.apiBase}/v1/oauth2/token`, {
            method: 'POST',
            headers: { Authorization: `Basic ${btoa(`${keys.clientId}:${keys.clientSecret}`)}`, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'grant_type=client_credentials',
            signal: processorTimeout(),
        });
    }
    catch (err) {
        throw new ProcessorError('paypal', 0, `PayPal couldn’t be reached: ${err instanceof Error ? err.message : String(err)}`);
    }
    const json = (await res.json().catch(() => null));
    if (res.ok && (json === null || typeof json !== 'object'))
        throw new ProcessorError('paypal', 0, `PayPal answered ${res.status} to the sign-in with something that isn’t its JSON.`);
    if (!res.ok || !json?.access_token)
        throw new ProcessorError('paypal', res.status, `PayPal refused the sign-in: ${json?.error_description ?? res.status}`);
    return { token: json.access_token, expiresAt: now + (json.expires_in ?? 300) * 1000 };
}
/** One PayPal API call with a token; an error answer becomes a ProcessorError carrying PayPal's first issue (e.g. ORDER_ALREADY_CAPTURED). */
export async function paypalCall(apiBase, token, method, path, body, o) {
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    if (o.requestId)
        headers['PayPal-Request-Id'] = o.requestId;
    if (o.representation)
        headers.Prefer = 'return=representation';
    let res;
    let text;
    try {
        res = await o.fetch(`${apiBase}${path}`, { method, headers, body: o.rawBody ?? (body === undefined ? undefined : JSON.stringify(body)), signal: processorTimeout() });
        // Read inside the try: the time can run out half way through the answer, and then nobody knows what it said.
        text = await res.text();
    }
    catch (err) {
        throw new ProcessorError('paypal', 0, `PayPal couldn’t be reached: ${err instanceof Error ? err.message : String(err)}`);
    }
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    }
    catch {
        // A 2xx that isn't JSON (a proxy's page) mustn't be taken for an answer; an empty one (204) is null.
        if (res.ok)
            throw new ProcessorError('paypal', 0, `PayPal answered ${res.status} with something that isn’t its JSON.`);
    }
    if (!res.ok) {
        const e = json;
        const detail = e?.details?.[0];
        const issue = detail?.issue ?? e?.name;
        const field = detail?.field && detail.issue ? ` (${detail.field} ${detail.issue})` : '';
        throw new ProcessorError('paypal', res.status, `PayPal: ${detail?.description ?? (e?.message ? e.message + field : `answered ${res.status}`)}`, issue);
    }
    return json;
}
/** The agreement a PayPal account saved for a schedule is made under: recurring, prepaid, the amount free to change. */
export const RECURRING_USAGE_PATTERN = 'RECURRING_PREPAID';
export function orderBody(i) {
    const name = i.payerName?.trim().replace(/\s+/g, ' ') || undefined;
    const unit = { custom_id: i.customId, description: i.description.slice(0, 127) || 'Payment', amount: { currency_code: 'USD', value: centsToDecimal(i.amountCents) } };
    if (i.save) {
        const experience = { return_url: i.returnUrl, cancel_url: i.cancelUrl, ...(i.brandName ? { brand_name: i.brandName.slice(0, 127) } : {}) };
        const customer = i.save.customerId ? { customer: { id: i.save.customerId } } : {};
        if (i.save.kind === 'card') {
            return {
                intent: 'CAPTURE',
                purchase_units: [unit],
                payment_source: {
                    card: {
                        ...(name ? { name: name.slice(0, 300) } : {}),
                        attributes: { vault: { store_in_vault: 'ON_SUCCESS' }, verification: { method: 'SCA_WHEN_REQUIRED' }, ...customer },
                        stored_credential: { payment_initiator: 'CUSTOMER', payment_type: 'RECURRING', usage: 'FIRST' },
                        experience_context: experience,
                    },
                },
            };
        }
        return {
            intent: 'CAPTURE',
            purchase_units: [unit],
            payment_source: {
                paypal: {
                    attributes: {
                        vault: {
                            store_in_vault: 'ON_SUCCESS',
                            usage_type: 'MERCHANT',
                            customer_type: 'CONSUMER',
                            usage_pattern: RECURRING_USAGE_PATTERN,
                            permit_multiple_payment_tokens: true,
                            description: i.save.description.slice(0, 128) || 'Recurring payments',
                        },
                        ...customer,
                    },
                    experience_context: { ...experience, user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING' },
                },
            },
        };
    }
    if (i.embedded) {
        return {
            intent: 'CAPTURE',
            purchase_units: [unit],
            ...(name ? { payer: { name: payerNameParts(name) } } : {}),
            application_context: { shipping_preference: 'NO_SHIPPING', user_action: 'PAY_NOW', ...(i.brandName ? { brand_name: i.brandName.slice(0, 127) } : {}) },
        };
    }
    return {
        intent: 'CAPTURE',
        purchase_units: [unit],
        payment_source: {
            paypal: {
                experience_context: {
                    return_url: i.returnUrl,
                    cancel_url: i.cancelUrl,
                    user_action: 'PAY_NOW',
                    shipping_preference: 'NO_SHIPPING',
                    ...(i.brandName ? { brand_name: i.brandName.slice(0, 127) } : {}),
                },
            },
        },
    };
}
/** PayPal's payer name: the last word the surname, the rest the given name; a one-word name is a given name only. */
function payerNameParts(name) {
    const words = name.split(' ');
    const surname = words.length > 1 ? words.pop() : undefined;
    return { given_name: words.join(' ').slice(0, 140), ...(surname ? { surname: surname.slice(0, 140) } : {}) };
}
/** Where to send the buyer: `payer-action` for orders with experience_context, `approve` for older ones. */
export function approveUrl(order) {
    return order.links?.find((l) => l.rel === 'payer-action')?.href ?? order.links?.find((l) => l.rel === 'approve')?.href ?? null;
}
/**
 * A card is checked when it is saved: PayPal runs a $0 authorization (or a small one where the bank
 * has no $0 check) and 3-D Secure only where the bank requires it. A PayPal account is saved for
 * unscheduled charges after the fact (UNSCHEDULED_POSTPAID: we charge when a bid wins), the buyer
 * agreeing on PayPal's page; several saved accounts per customer are allowed (the default is one).
 */
export function setupTokenBody(i) {
    const experience = { return_url: i.returnUrl, cancel_url: i.cancelUrl, ...(i.brandName ? { brand_name: i.brandName.slice(0, 127) } : {}) };
    const customer = { ...(i.customerId ? { id: i.customerId } : {}), merchant_customer_id: i.merchantCustomerId.slice(0, 64) };
    const name = i.payerName?.trim().replace(/\s+/g, ' ');
    if (i.kind === 'card')
        return { customer, payment_source: { card: { ...(name ? { name: name.slice(0, 300) } : {}), verification_method: 'SCA_WHEN_REQUIRED', experience_context: experience } } };
    return {
        customer,
        payment_source: {
            paypal: {
                description: i.description.slice(0, 128) || 'Payments',
                usage_pattern: i.usagePattern ?? 'UNSCHEDULED_POSTPAID',
                usage_type: 'MERCHANT',
                customer_type: 'CONSUMER',
                permit_multiple_payment_tokens: true,
                experience_context: { ...experience, shipping_preference: 'NO_SHIPPING' },
            },
        },
    };
}
/**
 * An order on a saved method, captured at once. A card is marked a merchant-initiated, unscheduled
 * charge of a stored card (the card networks require it; PayPal fills in the earlier transaction).
 */
export function vaultChargeBody(i) {
    // invoice_id too: PayPal refuses a second payment with the same one (DUPLICATE_INVOICE_ID, seen in the
    // sandbox), so a retry after PayPal has forgotten the request id can't charge twice.
    const unit = {
        custom_id: i.customId,
        invoice_id: i.customId.slice(0, 127),
        description: i.description.slice(0, 127) || 'Payment',
        amount: { currency_code: 'USD', value: centsToDecimal(i.amountCents) },
    };
    const ref = i.recurring?.networkRef;
    const payment_source = i.kind === 'card'
        ? {
            card: {
                vault_id: i.vaultId,
                stored_credential: {
                    payment_initiator: 'MERCHANT',
                    payment_type: i.recurring ? 'RECURRING' : 'UNSCHEDULED',
                    usage: 'SUBSEQUENT',
                    ...(ref ? { previous_network_transaction_reference: { id: ref.id, ...(ref.network ? { network: ref.network } : {}), ...(ref.date ? { date: ref.date } : {}) } } : {}),
                },
            },
        }
        : {
            paypal: {
                vault_id: i.vaultId,
                ...(i.recurring?.usagePattern ? { stored_credential: { payment_initiator: 'MERCHANT', usage: 'SUBSEQUENT', usage_pattern: i.recurring.usagePattern } } : {}),
            },
        };
    return { intent: 'CAPTURE', purchase_units: [unit], payment_source };
}
/**
 * PayPal's issues that mean the card or account said no to a charge; asking again won't change it.
 * From the Orders v2 error reference (UNPROCESSABLE_ENTITY), looked up 2026-11-19.
 */
export const PAYPAL_DECLINE_ISSUES = new Set([
    'INSTRUMENT_DECLINED',
    'TRANSACTION_REFUSED',
    'PAYMENT_DENIED',
    'CARD_EXPIRED',
    'PAYER_CANNOT_PAY',
    'PAYER_ACCOUNT_RESTRICTED',
    'PAYER_ACCOUNT_LOCKED_OR_CLOSED',
    'PAYER_ACTION_REQUIRED',
    'TRANSACTION_LIMIT_EXCEEDED',
    'MAX_NUMBER_OF_PAYMENT_ATTEMPTS_EXCEEDED',
    'INVALID_PREVIOUS_TRANSACTION_REFERENCE',
    'MISSING_PREVIOUS_REFERENCE',
    'INVALID_PAYMENT_SOURCE',
]);
/** "Visa •••• 4242" for a saved card, "PayPal (jo@example.com)" for an account; null when PayPal said too little. */
export function paymentTokenLabel(t) {
    const card = t.payment_source?.card;
    if (card?.last_digits) {
        const brand = (card.brand ?? 'Card').toLowerCase().replace(/_/g, ' ');
        const name = brand === 'amex' ? 'American Express' : brand === 'mastercard' ? 'Mastercard' : brand.replace(/\b\w/g, (ch) => ch.toUpperCase());
        return { kind: 'card', label: `${name} •••• ${card.last_digits}` };
    }
    const pp = t.payment_source?.paypal;
    if (pp)
        return { kind: 'paypal', label: pp.email_address ? `PayPal (${pp.email_address})` : 'PayPal account' };
    return null;
}
const opts = (c) => ({ fetch: c.fetch });
export const paypal = {
    createOrder: (c, i, requestId) => paypalCall(c.apiBase, c.token, 'POST', '/v2/checkout/orders', orderBody(i), { ...opts(c), requestId, representation: true }),
    getOrder: (c, id) => paypalCall(c.apiBase, c.token, 'GET', `/v2/checkout/orders/${encodeURIComponent(id)}`, undefined, opts(c)),
    /** Throws ProcessorError with code ORDER_ALREADY_CAPTURED (422) when it was captured before. */
    captureOrder: (c, id, requestId) => paypalCall(c.apiBase, c.token, 'POST', `/v2/checkout/orders/${encodeURIComponent(id)}/capture`, undefined, { ...opts(c), requestId, representation: true }),
    getCapture: (c, id) => paypalCall(c.apiBase, c.token, 'GET', `/v2/payments/captures/${encodeURIComponent(id)}`, undefined, opts(c)),
    refundCapture: (c, captureId, r, requestId) => paypalCall(c.apiBase, c.token, 'POST', `/v2/payments/captures/${encodeURIComponent(captureId)}/refund`, { amount: { currency_code: 'USD', value: centsToDecimal(r.amountCents) }, custom_id: r.customId.slice(0, 127), ...(r.note ? { note_to_payer: r.note.slice(0, 255) } : {}) }, { ...opts(c), requestId, representation: true }),
    getRefund: (c, id) => paypalCall(c.apiBase, c.token, 'GET', `/v2/payments/refunds/${encodeURIComponent(id)}`, undefined, opts(c)),
    // Payment Method Tokens v3 (https://developer.paypal.com/docs/api/payment-tokens/v3/): saving a card
    // or PayPal account without a payment, to charge later with nobody present.
    createSetupToken: (c, i, requestId) => paypalCall(c.apiBase, c.token, 'POST', '/v3/vault/setup-tokens', setupTokenBody(i), { ...opts(c), requestId }),
    getSetupToken: (c, id) => paypalCall(c.apiBase, c.token, 'GET', `/v3/vault/setup-tokens/${encodeURIComponent(id)}`, undefined, opts(c)),
    /** Turns an approved setup token into a saved method (its id is the vault_id later charges use). */
    createPaymentToken: (c, setupTokenId, requestId) => paypalCall(c.apiBase, c.token, 'POST', '/v3/vault/payment-tokens', { payment_source: { token: { id: setupTokenId, type: 'SETUP_TOKEN' } } }, { ...opts(c), requestId }),
    /** 204 even for a token already deleted (checked in the sandbox, 2026-11-19). */
    deletePaymentToken: (c, id) => paypalCall(c.apiBase, c.token, 'DELETE', `/v3/vault/payment-tokens/${encodeURIComponent(id)}`, undefined, opts(c)),
    /** Charges a saved card or PayPal account; PayPal captures at once and answers with the captured order. */
    chargeVaulted: (c, i, requestId) => paypalCall(c.apiBase, c.token, 'POST', '/v2/checkout/orders', vaultChargeBody(i), { ...opts(c), requestId, representation: true }),
    // Webhooks Management v1 (https://developer.paypal.com/docs/api/webhooks/v1/). An app may have ten webhooks.
    listWebhooks: (c) => paypalCall(c.apiBase, c.token, 'GET', '/v1/notifications/webhooks', undefined, opts(c)),
    createWebhook: (c, url, events) => paypalCall(c.apiBase, c.token, 'POST', '/v1/notifications/webhooks', { url, event_types: events.map((name) => ({ name })) }, opts(c)),
    /** Only `replace` of /url and /event_types is allowed; the same list again answers 400 WEBHOOK_PATCH_REQUEST_NO_CHANGE. */
    setWebhookEvents: (c, id, events) => paypalCall(c.apiBase, c.token, 'PATCH', `/v1/notifications/webhooks/${encodeURIComponent(id)}`, [{ op: 'replace', path: '/event_types', value: events.map((name) => ({ name })) }], opts(c)),
    deleteWebhook: (c, id) => paypalCall(c.apiBase, c.token, 'DELETE', `/v1/notifications/webhooks/${encodeURIComponent(id)}`, undefined, opts(c)),
};
/**
 * Every PayPal event the library acts on; the webhook is registered with exactly these. DECLINED is
 * the v2 capture failure and DENIED the v1 one; both are taken.
 */
export const PAYPAL_EVENTS = [
    'CHECKOUT.ORDER.APPROVED',
    'PAYMENT.CAPTURE.COMPLETED',
    'PAYMENT.CAPTURE.PENDING',
    'PAYMENT.CAPTURE.DECLINED',
    'PAYMENT.CAPTURE.DENIED',
    'PAYMENT.CAPTURE.REFUNDED',
    'PAYMENT.CAPTURE.REVERSED',
    'CUSTOMER.DISPUTE.CREATED',
    'CUSTOMER.DISPUTE.RESOLVED',
    'VAULT.PAYMENT-TOKEN.DELETED',
    'VAULT.PAYMENT-TOKEN.CREATED',
];
/** The order, or null when PayPal doesn't know it (it forgets orders nobody approved after a while). */
export async function getOrderOrNull(c, id) {
    try {
        return await paypal.getOrder(c, id);
    }
    catch (err) {
        if (err instanceof ProcessorError && err.status === 404)
            return null;
        throw err;
    }
}
/**
 * A capture from a webhook (PAYMENT.CAPTURE.*), or read by its id, as the order the settle path reads: its order id and the capture alone. The
 * event doesn't say how the order stands, so it is COMPLETED only when the capture completed; a pending or declined
 * capture is an APPROVED order (the payer approved, no money taken yet), never a completed one.
 */
export function captureEventOrder(capture, orderId) {
    return { id: orderId, status: capture.status === 'COMPLETED' ? 'COMPLETED' : 'APPROVED', purchase_units: [{ payments: { captures: [capture] } }] };
}
/** The capture of a captured order (the first unit's first capture). */
export function orderCapture(order) {
    return order.purchase_units?.[0]?.payments?.captures?.[0] ?? null;
}
/**
 * What an order paid with vault-with-purchase saved: the payment token (once VAULTED), its customer,
 * a label, and a card's network reference from the capture. Null when nothing was saved (yet).
 */
export function orderVault(order) {
    const card = order.payment_source?.card;
    const pp = order.payment_source?.paypal;
    const vault = card?.attributes?.vault ?? pp?.attributes?.vault;
    if (!vault?.id || !vault.customer?.id || vault.status !== 'VAULTED')
        return null;
    const what = paymentTokenLabel({ payment_source: card ? { card } : { paypal: pp } });
    if (!what)
        return null;
    const networkRef = orderNetworkRef(order);
    return { paymentTokenId: vault.id, customerId: vault.customer.id, kind: what.kind, label: what.label, ...(networkRef ? { networkRef } : {}) };
}
/** How an order was paid, from its payment_source: PayPal's own button (paypal) or a card (Card Fields, the buttons' card form). Null when it doesn't say. */
export function orderMethod(order) {
    return order.payment_source?.paypal ? 'paypal' : order.payment_source?.card ? 'card' : null;
}
/** A card's network reference from an order's capture, which later recurring charges quote. */
export function orderNetworkRef(order) {
    const ntr = order.payment_source?.card ? orderCapture(order)?.network_transaction_reference : undefined;
    return ntr?.id ? { id: ntr.id, ...(ntr.network ? { network: ntr.network } : {}), ...(ntr.date ? { date: ntr.date } : {}) } : null;
}
/**
 * What an order says about a save PayPal hasn't finished: its customer, when it names one (the
 * documented APPROVED answer doesn't), and the card's network reference, which the token sent later
 * by VAULT.PAYMENT-TOKEN.CREATED may not carry.
 */
export function orderVaultWaiting(order) {
    const vault = order.payment_source?.card?.attributes?.vault ?? order.payment_source?.paypal?.attributes?.vault;
    const networkRef = orderNetworkRef(order);
    return { ...(vault?.customer?.id ? { customerId: vault.customer.id } : {}), ...(networkRef ? { networkRef } : {}) };
}
export function orderCustomId(order) {
    return order.purchase_units?.[0]?.custom_id ?? null;
}
const idFromUpLink = (links, segment) => {
    const href = links?.find((l) => l.rel === 'up')?.href;
    const m = href ? new RegExp(`/${segment}/([^/?#]+)`).exec(href) : null;
    return m ? decodeURIComponent(m[1]) : null;
};
/** The order a capture belongs to. */
export const captureOrderId = (c) => c.supplementary_data?.related_ids?.order_id ?? idFromUpLink(c.links, 'orders');
/** The capture a refund belongs to. */
export const refundCaptureId = (r) => idFromUpLink(r.links, 'captures');
export const moneyCents = (m) => (m && m.currency_code === 'USD' ? decimalToCents(m.value) : null);
/** What PayPal kept on a capture, when it says. */
export const captureFee = (c) => moneyCents(c.seller_receivable_breakdown?.paypal_fee);
/** The transmission headers PayPal signs a webhook with. */
export const PAYPAL_SIGNATURE_HEADERS = ['paypal-auth-algo', 'paypal-cert-url', 'paypal-transmission-id', 'paypal-transmission-sig', 'paypal-transmission-time'];
/**
 * Asks PayPal whether a webhook is genuine (POST /v1/notifications/verify-webhook-signature). The
 * raw body is spliced into the request as it came, not parsed and serialised again, so PayPal checks
 * the exact bytes it signed.
 */
export async function verifyPaypalWebhook(keys, token, headers, rawBody, o) {
    const h = Object.fromEntries(PAYPAL_SIGNATURE_HEADERS.map((name) => [name, headers.get(name)]));
    if (Object.values(h).some((x) => !x) || !keys.webhookId)
        return false;
    const head = JSON.stringify({
        auth_algo: h['paypal-auth-algo'],
        cert_url: h['paypal-cert-url'],
        transmission_id: h['paypal-transmission-id'],
        transmission_sig: h['paypal-transmission-sig'],
        transmission_time: h['paypal-transmission-time'],
        webhook_id: keys.webhookId,
    });
    const res = await paypalCall(keys.apiBase, token, 'POST', '/v1/notifications/verify-webhook-signature', undefined, {
        ...o,
        rawBody: `${head.slice(0, -1)},"webhook_event":${rawBody}}`,
    });
    return res.verification_status === 'SUCCESS';
}
export function parsePaypalEvent(payload) {
    try {
        const e = JSON.parse(payload);
        return e && typeof e.id === 'string' && typeof e.event_type === 'string' && e.resource && typeof e.resource === 'object' ? e : null;
    }
    catch {
        return null;
    }
}
/**
 * Transaction Search (GET /v1/reporting/transactions), one page. It needs the Transaction Search
 * permission on the REST app; without it PayPal answers 403 NOT_AUTHORIZED, which callers treat as
 * "not available here". Transactions show up there up to three hours late. Windows are at most 31 days.
 */
export async function searchTransactions(c, q) {
    const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
    const query = `start_date=${iso(q.start)}&end_date=${iso(q.end)}&fields=transaction_info&page_size=500&page=${q.page}`;
    const res = await paypalCall(c.apiBase, c.token, 'GET', `/v1/reporting/transactions?${query}`, undefined, opts(c));
    const transactions = (res.transaction_details ?? []).flatMap((d) => {
        const t = d.transaction_info;
        const value = t?.transaction_amount?.value;
        if (!t?.transaction_id || !value || t.transaction_amount?.currency_code !== 'USD')
            return [];
        const negative = value.trim().startsWith('-');
        const cents = decimalToCents(value.replace('-', ''));
        if (cents === null)
            return [];
        return [
            { transactionId: t.transaction_id, customField: t.custom_field ?? null, amountCents: negative ? -cents : cents, status: t.transaction_status ?? '', eventCode: t.transaction_event_code ?? '' },
        ];
    });
    return { transactions, totalPages: res.total_pages ?? 1 };
}
const EVENT_TYPES = {
    T0000: 'Payment',
    T0001: 'Mass payment',
    T0002: 'Subscription payment',
    T0003: 'Pre-approved payment',
    T0005: 'Card payment',
    T0006: 'Checkout payment',
    T0007: 'Website payment',
    T0011: 'Mobile payment',
    T0012: 'Virtual terminal payment',
    T0013: 'Donation',
    T1106: 'Payment reversal',
    T1107: 'Refund',
    T1110: 'Hold for dispute',
    T1111: 'Dispute hold released',
    T1201: 'Chargeback',
};
const EVENT_GROUPS = {
    T00: 'Payment',
    T01: 'Fee',
    T03: 'Bank deposit',
    T04: 'Bank withdrawal',
    T11: 'Reversal',
    T12: 'Adjustment',
    T15: 'Hold',
    T21: 'Reserve',
    T22: 'Transfer',
};
/** A Transaction Search event code in words: the code itself when PayPal's list has nothing plainer. */
export const paypalEventType = (code) => EVENT_TYPES[code] ?? EVENT_GROUPS[code.slice(0, 3)] ?? code;
/** "-12.34" → -1234; null when it isn't money. */
const signedCents = (value) => {
    const v = value?.trim();
    const cents = decimalToCents(v?.replace(/^-/, ''));
    return cents === null || v === undefined ? null : v.startsWith('-') ? -cents : cents;
};
/** PayPal's "2026-11-01T12:00:00+0000" → ms. */
const paypalTime = (s) => (s ? Date.parse(s.replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) : NaN);
const payerName = (n) => n?.alternate_full_name?.trim() || [n?.given_name, n?.surname].filter(Boolean).join(' ').trim() || null;
function toActivity(d) {
    const t = d.transaction_info;
    const amountCents = signedCents(t?.transaction_amount?.value);
    const at = paypalTime(t?.transaction_initiation_date);
    if (!t?.transaction_id || amountCents === null || Number.isNaN(at))
        return [];
    const code = t.transaction_event_code ?? '';
    return [
        {
            transactionId: t.transaction_id,
            at,
            eventCode: code,
            type: paypalEventType(code),
            direction: amountCents < 0 ? 'out' : 'in',
            amountCents,
            feeCents: signedCents(t.fee_amount?.value),
            currency: t.transaction_amount?.currency_code ?? 'USD',
            status: t.transaction_status ?? '',
            name: payerName(d.payer_info?.payer_name),
            email: d.payer_info?.email_address?.trim().toLowerCase() || null,
            subject: t.transaction_subject || null,
            note: t.transaction_note || null,
            items: (d.cart_info?.item_details ?? []).flatMap((i) => (i.item_name ? [i.item_name] : [])),
            invoiceId: t.invoice_id || null,
            customField: t.custom_field || null,
            referenceId: t.paypal_reference_id || null,
        },
    ];
}
/**
 * Transaction Search with the other party and cart, one page: the whole account's history, not only
 * this library's payments. Same limits as searchTransactions (the permission, 31-day windows, three
 * hours late), and PayPal keeps three years. It can't filter by email: callers filter what comes back.
 */
export async function searchActivity(c, q) {
    const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
    const query = `start_date=${iso(q.start)}&end_date=${iso(q.end)}&fields=transaction_info,payer_info,cart_info&page_size=500&page=${q.page}`;
    const res = await paypalCall(c.apiBase, c.token, 'GET', `/v1/reporting/transactions?${query}`, undefined, opts(c));
    return { activity: (res.transaction_details ?? []).flatMap(toActivity), totalPages: res.total_pages ?? 1 };
}
/** The transaction on PayPal's own site, for an admin to open. */
export const paypalActivityUrl = (apiBase, transactionId) => `${apiBase.includes('sandbox') ? 'https://www.sandbox.paypal.com' : 'https://www.paypal.com'}/activity/payment/${encodeURIComponent(transactionId)}`;
/**
 * The id the library gives a method saved in PayPal's vault, `paypal:<payment token id>`, so one
 * `paymentMethodId` names either processor's methods (Stripe's start `pm_`).
 */
export const paypalMethodId = (paymentTokenId) => `paypal:${paymentTokenId}`;
/** The payment token id in a library method id, or null when it isn't a PayPal one. */
export function paypalTokenOf(paymentMethodId) {
    const m = /^paypal:([A-Za-z0-9_-]{1,64})$/.exec(paymentMethodId);
    return m ? m[1] : null;
}
//# sourceMappingURL=paypal.js.map