import type { Id } from './_generated/dataModel.js';
export declare const create: import("convex/server").RegisteredMutation<"public", {
    kind?: "hosted" | "offSession" | "onSession" | "onPage" | undefined;
    chargeKey?: string | undefined;
    bankVerification?: "microdeposits" | undefined;
    context?: any;
    limits?: {
        message: string;
        max: number;
        key: string;
        windowMs: number;
    }[] | undefined;
    paymentMethodId?: string | undefined;
    retryOf?: string | undefined;
    scheduleId?: string | undefined;
    schedulePeriod?: string | undefined;
    startLimit?: {
        key: string;
        windowMs: number;
    } | undefined;
    stripeCustomerId?: string | undefined;
    method: "paypal" | "card" | "ach";
    expiresAt: number;
    payer: {
        name?: string | undefined;
        email: string;
    };
    description: string;
    app: string;
    now: number;
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    callbacks: {
        onVerifying?: string | undefined;
        onAbandoned?: string | undefined;
        onPaid?: string | undefined;
        onFailed?: string | undefined;
        onRefunded?: string | undefined;
        onRefundNeeded?: string | undefined;
        onDispute?: string | undefined;
        onProcessing?: string | undefined;
    };
    cancelUrl: string;
    processor: "stripe" | "paypal";
    purpose: string;
    returnUrl: string;
}, Promise<Id<"checkouts">>>;
/**
 * create, saying whether this call made the checkout, so a repeat of a charge doesn't queue it again.
 * With `failed` (chargeSaved found the method isn't saved for the payer) the charge is recorded as
 * failed in the same transaction, onFailed included, so the payer can be asked to pay on the app's
 * page (a retry needs a failed charge). A repeat finds it already failed and calls nothing again.
 */
export declare const createCharge: import("convex/server").RegisteredMutation<"public", {
    kind?: "hosted" | "offSession" | "onSession" | "onPage" | undefined;
    failed?: {
        declineCode: string;
        reason: string;
    } | undefined;
    chargeKey?: string | undefined;
    bankVerification?: "microdeposits" | undefined;
    context?: any;
    limits?: {
        message: string;
        max: number;
        key: string;
        windowMs: number;
    }[] | undefined;
    paymentMethodId?: string | undefined;
    retryOf?: string | undefined;
    scheduleId?: string | undefined;
    schedulePeriod?: string | undefined;
    startLimit?: {
        key: string;
        windowMs: number;
    } | undefined;
    stripeCustomerId?: string | undefined;
    method: "paypal" | "card" | "ach";
    expiresAt: number;
    payer: {
        name?: string | undefined;
        email: string;
    };
    description: string;
    app: string;
    now: number;
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    callbacks: {
        onVerifying?: string | undefined;
        onAbandoned?: string | undefined;
        onPaid?: string | undefined;
        onFailed?: string | undefined;
        onRefunded?: string | undefined;
        onRefundNeeded?: string | undefined;
        onDispute?: string | undefined;
        onProcessing?: string | undefined;
    };
    cancelUrl: string;
    processor: "stripe" | "paypal";
    purpose: string;
    returnUrl: string;
}, Promise<{
    id: Id<"checkouts">;
    created: boolean;
}>>;
/**
 * create for start and startScheduleCheckout: one payment per thing, an app's ref and purpose. Decided in this
 * transaction, so two starts at once (two tabs, a reload, a double press) make one checkout:
 * - a payment for the thing that is paid or on its way, or waiting for its payer to confirm micro-deposits (paidForRef; a paid first payment of a cancelled schedule no longer counts), or a schedule
 *   for it (scheduleForThing, whatever started it), refuses the start, nothing made ({ paid });
 * - with replaces, the earlier checkout (when it is this app's for the same ref and purpose) is marked replacedBy, and one
 *   already replaced gives the replacing checkout's id back (created: false), with nothing made and no start counted;
 * - another checkout for the thing still open gives its id back the same way, for the caller to start again with it as replaces.
 */
export declare const createForRef: import("convex/server").RegisteredMutation<"public", {
    kind?: "hosted" | "offSession" | "onSession" | "onPage" | undefined;
    chargeKey?: string | undefined;
    bankVerification?: "microdeposits" | undefined;
    context?: any;
    limits?: {
        message: string;
        max: number;
        key: string;
        windowMs: number;
    }[] | undefined;
    paymentMethodId?: string | undefined;
    retryOf?: string | undefined;
    scheduleId?: string | undefined;
    schedulePeriod?: string | undefined;
    startLimit?: {
        key: string;
        windowMs: number;
    } | undefined;
    stripeCustomerId?: string | undefined;
    replaces?: string | undefined;
    method: "paypal" | "card" | "ach";
    expiresAt: number;
    payer: {
        name?: string | undefined;
        email: string;
    };
    description: string;
    app: string;
    now: number;
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    callbacks: {
        onVerifying?: string | undefined;
        onAbandoned?: string | undefined;
        onPaid?: string | undefined;
        onFailed?: string | undefined;
        onRefunded?: string | undefined;
        onRefundNeeded?: string | undefined;
        onDispute?: string | undefined;
        onProcessing?: string | undefined;
    };
    cancelUrl: string;
    processor: "stripe" | "paypal";
    purpose: string;
    returnUrl: string;
}, Promise<{
    id: Id<"checkouts">;
    created: boolean;
} | {
    paid: "processing" | "paid" | "verifying";
}>>;
/** The last checkout in a chain of presses (replacedBy), from the one an app kept; the id itself when it wasn't replaced. */
export declare const latest: import("convex/server").RegisteredQuery<"public", {
    id: string;
}, Promise<string>>;
/** The processor made its checkout: remember its id; the buyer is on their way. */
export declare const attach: import("convex/server").RegisteredMutation<"public", {
    id: string;
    processorCheckoutId: string;
}, Promise<{
    outcome: "already_handled";
    status: "processing" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
} | {
    outcome: "attached";
    status?: undefined;
}>>;
/**
 * A PayPal checkout on the app's page (onPage, or onSession's retry) whose order PayPal won't take again (too many tries, expired): the
 * payment goes on under a new order. The old order is never captured (capturePaypal takes only the
 * checkout's own), and its decline was the old order's, so the new one may be captured by the
 * webhook or the sweep once the buyer approves it. Refused while a capture holds the checkout; a stale
 * claim is ignored, as the caller has just found the old order unpaid at PayPal (gone, voided or spent).
 */
export declare const reorder: import("convex/server").RegisteredMutation<"public", {
    id: string;
    now: number;
    processorCheckoutId: string;
}, Promise<{
    outcome: "already_handled";
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
} | {
    outcome: "reordered";
    status?: undefined;
}>>;
/** The processor couldn't make its checkout; start throws to the buyer, and the row is closed. */
export declare const failStart: import("convex/server").RegisteredMutation<"public", {
    id: string;
    now: number;
    error: string;
}, Promise<null>>;
/** A bank payment was accepted and the money is on its way (days, for ACH). The host's onProcessing is told (e.g. to pause a deadline). */
export declare const markProcessing: import("convex/server").RegisteredMutation<"public", {
    method?: "paypal" | "card" | "ach" | undefined;
    paymentRef?: string | undefined;
    id: string;
    now: number;
}, Promise<{
    outcome: "already_handled";
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
} | {
    closed?: string[];
    outcome: "processing";
    status?: undefined;
}>>;
/**
 * A Stripe bank payment whose account was typed in by hand: nothing is debited until the payer confirms two small deposits
 * on Stripe's page (up to MICRODEPOSITS_DAYS). The checkout waits as verifying, which the sweep never expires (it reads it
 * again every six hours, as processingDue says), and the host's onVerifying is told once, with Stripe's page and the dates.
 * Only an open checkout can start waiting: one closed meanwhile had its payment canceled at Stripe.
 */
export declare const markVerifying: import("convex/server").RegisteredMutation<"public", {
    id: string;
    url: string;
    now: number;
    paymentRef: string;
    arrivesAt: number;
}, Promise<{
    outcome: "already_handled";
    status: "processing" | "paid" | "failed" | "abandoned" | "verifying" | "refund_needed";
} | {
    outcome: "verifying";
    status?: undefined;
}>>;
/**
 * The money arrived. Records it and calls the host's onPaid in this same transaction, so "paid" and
 * the host's order are written together or not at all. If onPaid refuses ({ refuse }) or throws (its
 * writes roll back), or the amount isn't what was asked, the checkout is refund_needed, a refund for
 * the whole amount is recorded, and onRefundNeeded is told. A payment for a checkout that was already
 * abandoned or failed is still money taken, so it is settled the same way.
 */
export declare const settlePaid: import("convex/server").RegisteredMutation<"public", {
    method?: "paypal" | "card" | "ach" | undefined;
    processorCheckoutId?: string | undefined;
    processorFeeCents?: number | undefined;
    id: string;
    now: number;
    paymentRef: string;
    paidCents: number;
}, Promise<{
    outcome: "already_handled";
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
    reason?: undefined;
    refundId?: undefined;
} | {
    closed?: string[];
    outcome: "paid";
    status?: undefined;
    reason?: undefined;
    refundId?: undefined;
} | {
    outcome: "refund_needed";
    reason: string;
    refundId: import("convex/values").GenericId<"refunds">;
    status?: undefined;
}>>;
/**
 * The processor says the payment failed (a declined capture or card, a bounced bank debit), or a
 * person gave up on a charge whose outcome was unknown. Nothing to refund. `declined` marks the
 * saved method the charge used, so it isn't offered again.
 */
export declare const settleFailed: import("convex/server").RegisteredMutation<"public", {
    declineCode?: string | undefined;
    processorCheckoutId?: string | undefined;
    declineKind?: "hard" | "soft" | "insufficient_funds" | undefined;
    declined?: boolean | undefined;
    verificationExpired?: boolean | undefined;
    id: string;
    now: number;
    reason: string;
}, Promise<{
    outcome: "already_handled";
    status: "paid" | "failed" | "abandoned" | "refund_needed";
} | {
    outcome: "failed";
    status?: undefined;
}>>;
/**
 * An off-session charge whose outcome isn't known (no answer, Stripe down, an odd status). The row
 * stays waiting; the attempt is counted, and with `giveUp` an issue asks a person to decide.
 */
export declare const noteChargeAttempt: import("convex/server").RegisteredMutation<"public", {
    processorCheckoutId?: string | undefined;
    id: string;
    now: number;
    error: string;
    giveUp: boolean;
    max: number;
}, Promise<number>>;
/**
 * A person asked for an off-session charge to be tried again: its issue closes and the client tries
 * once more. The count is kept, since it picks the next idempotency key.
 */
export declare const reopenCharge: import("convex/server").RegisteredMutation<"public", {
    id: string;
    now: number;
}, Promise<null>>;
/**
 * An on-session payment the bank refused: the buyer may try again on the same page, so the checkout
 * stays open. `paypalDeclinedAt`: PayPal declined what the buyer chose at capture, so only the buyer
 * captures it from now on (kept whatever later writes lastError).
 */
export declare const noteError: import("convex/server").RegisteredMutation<"public", {
    paypalDeclinedAt?: number | undefined;
    id: string;
    error: string;
}, Promise<null>>;
/** Expired with nothing at the processor (or, reason replaced, a later retry is taking its place); the host's onAbandoned is told why. */
export declare const abandon: import("convex/server").RegisteredMutation<"public", {
    id: string;
    now: number;
    reason: "expired" | "cancelled" | "replaced";
}, Promise<{
    outcome: "already_handled";
    status: "processing" | "paid" | "failed" | "abandoned" | "verifying" | "refund_needed";
} | {
    outcome: "abandoned";
    status?: undefined;
}>>;
/**
 * The buyer closed a checkout they started (Edit on the app's page): abandoned now rather than when it
 * expires, and the start it took from their own rate limit (the checkout's startLimit) handed
 * back, so editing and continuing again isn't refused as too many tries. Only a waiting checkout is
 * closed, and only once, so cancelling can't refill the limit; the overall limit keeps its count.
 * Money that arrives anyway is owed back (settlePaid). being_paid: a PayPal capture is under way, so
 * it isn't closed. check_processor: a capture claimed it and never finished; ask PayPal whether it
 * was taken, then call again with `checked`. One waiting on micro-deposits is closed only with `verifying`, which the
 * client passes once its payment is canceled at Stripe.
 */
export declare const cancel: import("convex/server").RegisteredMutation<"public", {
    replaced?: boolean | undefined;
    verifying?: boolean | undefined;
    by?: string | undefined;
    checked?: boolean | undefined;
    giveBack?: {
        key: string;
        windowMs: number;
    } | undefined;
    id: string;
    now: number;
}, Promise<{
    outcome: "already_handled";
    status: "processing" | "paid" | "failed" | "abandoned" | "verifying" | "refund_needed";
} | {
    outcome: "being_paid";
    status?: undefined;
} | {
    outcome: "check_processor";
    status?: undefined;
} | {
    outcome: "abandoned";
    status?: undefined;
}>>;
/**
 * A PayPal capture takes the checkout before asking PayPal, so the buyer's cancel can't close it
 * while the money is being taken. Refused when it isn't waiting, or another capture's claim is live.
 */
export declare const claimCapture: import("convex/server").RegisteredMutation<"public", {
    orderId?: string | undefined;
    id: string;
    now: number;
}, Promise<{
    claimed: false;
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
} | {
    claimed: true;
    status?: undefined;
}>>;
/** The capture ended without taking money (declined, not approved): the buyer may cancel again. */
export declare const releaseCapture: import("convex/server").RegisteredMutation<"public", {
    id: string;
}, Promise<null>>;
/** What the processor kept, learned after the sale. */
export declare const recordFee: import("convex/server").RegisteredMutation<"public", {
    id: string;
    processorFeeCents: number;
}, Promise<null>>;
/** How another checkout in a checkout's chain of presses stands when it was paid or is being paid by bank; null when none was. */
export declare const chainPaid: import("convex/server").RegisteredQuery<"public", {
    id: string;
}, Promise<"processing" | "paid" | null>>;
export declare const get: import("convex/server").RegisteredQuery<"public", {
    id: string;
}, Promise<{
    method: "paypal" | "card" | "ach";
    expiresAt: number;
    kind: "hosted" | "offSession" | "onSession" | "onPage";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
    declineCode: string | null;
    description: string;
    app: string;
    processorCheckoutId: string | null;
    chargeKey: string | null;
    paymentRef: string | null;
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    bankVerification: "instant" | "microdeposits";
    cancelUrl: string;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    retryOf: string | null;
    returnUrl: string;
    scheduleId: string | null;
    schedulePeriod: string | null;
    stripeCustomerId: string | null;
    paypalDeclinedAt: number | null;
    processorFeeCents: number | null;
    declineKind: "hard" | "soft" | "insufficient_funds" | null;
    paidCents: number | null;
    disputed: boolean;
    createdAt: number;
    verification: {
        url: string;
        arrivesAt: number;
        deadline: number;
    } | null;
    chargeAttempts: number;
    refundedCents: number;
    lastError: string | null;
    lastTriedAt: number | null;
    settledAt: number | null;
} | null>>;
export declare const byProcessorId: import("convex/server").RegisteredQuery<"public", {
    processorCheckoutId: string;
}, Promise<{
    method: "paypal" | "card" | "ach";
    expiresAt: number;
    kind: "hosted" | "offSession" | "onSession" | "onPage";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
    declineCode: string | null;
    description: string;
    app: string;
    processorCheckoutId: string | null;
    chargeKey: string | null;
    paymentRef: string | null;
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    bankVerification: "instant" | "microdeposits";
    cancelUrl: string;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    retryOf: string | null;
    returnUrl: string;
    scheduleId: string | null;
    schedulePeriod: string | null;
    stripeCustomerId: string | null;
    paypalDeclinedAt: number | null;
    processorFeeCents: number | null;
    declineKind: "hard" | "soft" | "insufficient_funds" | null;
    paidCents: number | null;
    disputed: boolean;
    createdAt: number;
    verification: {
        url: string;
        arrivesAt: number;
        deadline: number;
    } | null;
    chargeAttempts: number;
    refundedCents: number;
    lastError: string | null;
    lastTriedAt: number | null;
    settledAt: number | null;
} | null>>;
/** The checkout that had this PayPal order before it moved on to a new one (reorder), if any. */
export declare const byFormerOrder: import("convex/server").RegisteredQuery<"public", {
    orderId: string;
}, Promise<{
    method: "paypal" | "card" | "ach";
    expiresAt: number;
    kind: "hosted" | "offSession" | "onSession" | "onPage";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
    declineCode: string | null;
    description: string;
    app: string;
    processorCheckoutId: string | null;
    chargeKey: string | null;
    paymentRef: string | null;
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    bankVerification: "instant" | "microdeposits";
    cancelUrl: string;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    retryOf: string | null;
    returnUrl: string;
    scheduleId: string | null;
    schedulePeriod: string | null;
    stripeCustomerId: string | null;
    paypalDeclinedAt: number | null;
    processorFeeCents: number | null;
    declineKind: "hard" | "soft" | "insufficient_funds" | null;
    paidCents: number | null;
    disputed: boolean;
    createdAt: number;
    verification: {
        url: string;
        arrivesAt: number;
        deadline: number;
    } | null;
    chargeAttempts: number;
    refundedCents: number;
    lastError: string | null;
    lastTriedAt: number | null;
    settledAt: number | null;
} | null>>;
export declare const byPaymentRef: import("convex/server").RegisteredQuery<"public", {
    paymentRef: string;
}, Promise<{
    method: "paypal" | "card" | "ach";
    expiresAt: number;
    kind: "hosted" | "offSession" | "onSession" | "onPage";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
    declineCode: string | null;
    description: string;
    app: string;
    processorCheckoutId: string | null;
    chargeKey: string | null;
    paymentRef: string | null;
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    bankVerification: "instant" | "microdeposits";
    cancelUrl: string;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    retryOf: string | null;
    returnUrl: string;
    scheduleId: string | null;
    schedulePeriod: string | null;
    stripeCustomerId: string | null;
    paypalDeclinedAt: number | null;
    processorFeeCents: number | null;
    declineKind: "hard" | "soft" | "insufficient_funds" | null;
    paidCents: number | null;
    disputed: boolean;
    createdAt: number;
    verification: {
        url: string;
        arrivesAt: number;
        deadline: number;
    } | null;
    chargeAttempts: number;
    refundedCents: number;
    lastError: string | null;
    lastTriedAt: number | null;
    settledAt: number | null;
} | null>>;
/** The checkouts for one thing in the app, newest first (at most 50). */
export declare const byRef: import("convex/server").RegisteredQuery<"public", {
    ref: {
        id: string;
        type: string;
    };
}, Promise<{
    method: "paypal" | "card" | "ach";
    expiresAt: number;
    kind: "hosted" | "offSession" | "onSession" | "onPage";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
    declineCode: string | null;
    description: string;
    app: string;
    processorCheckoutId: string | null;
    chargeKey: string | null;
    paymentRef: string | null;
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    bankVerification: "instant" | "microdeposits";
    cancelUrl: string;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    retryOf: string | null;
    returnUrl: string;
    scheduleId: string | null;
    schedulePeriod: string | null;
    stripeCustomerId: string | null;
    paypalDeclinedAt: number | null;
    processorFeeCents: number | null;
    declineKind: "hard" | "soft" | "insufficient_funds" | null;
    paidCents: number | null;
    disputed: boolean;
    createdAt: number;
    verification: {
        url: string;
        arrivesAt: number;
        deadline: number;
    } | null;
    chargeAttempts: number;
    refundedCents: number;
    lastError: string | null;
    lastTriedAt: number | null;
    settledAt: number | null;
}[]>>;
/**
 * An app's checkouts whose ref is of `type` with an id starting with `prefix` (e.g. every test payment of one admin, each
 * under its own ref), a page at a time. An index range, not a scan: in ref id order (a ref's own checkouts together), not
 * by time, so sort a page by createdAt when the order matters.
 */
export declare const byRefPrefix: import("convex/server").RegisteredQuery<"public", {
    type: string;
    app: string;
    paginationOpts: {
        id?: number;
        endCursor?: string | null;
        maximumRowsRead?: number;
        maximumBytesRead?: number;
        numItems: number;
        cursor: string | null;
    };
    prefix: string;
}, Promise<{
    page: {
        method: "paypal" | "card" | "ach";
        expiresAt: number;
        kind: "hosted" | "offSession" | "onSession" | "onPage";
        payer: {
            name?: string | undefined;
            email: string;
        };
        id: string;
        status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
        declineCode: string | null;
        description: string;
        app: string;
        processorCheckoutId: string | null;
        chargeKey: string | null;
        paymentRef: string | null;
        ref: {
            id: string;
            type: string;
        };
        amountCents: number;
        bankVerification: "instant" | "microdeposits";
        cancelUrl: string;
        context: any;
        paymentMethodId: string | null;
        processor: "stripe" | "paypal";
        purpose: string;
        retryOf: string | null;
        returnUrl: string;
        scheduleId: string | null;
        schedulePeriod: string | null;
        stripeCustomerId: string | null;
        paypalDeclinedAt: number | null;
        processorFeeCents: number | null;
        declineKind: "hard" | "soft" | "insufficient_funds" | null;
        paidCents: number | null;
        disputed: boolean;
        createdAt: number;
        verification: {
            url: string;
            arrivesAt: number;
            deadline: number;
        } | null;
        chargeAttempts: number;
        refundedCents: number;
        lastError: string | null;
        lastTriedAt: number | null;
        settledAt: number | null;
    }[];
    isDone: boolean;
    continueCursor: import("convex/server").Cursor;
    splitCursor?: import("convex/server").Cursor | null;
    pageStatus?: "SplitRecommended" | "SplitRequired" | null;
}>>;
export declare const list: import("convex/server").RegisteredQuery<"public", {
    paginationOpts: {
        id?: number;
        endCursor?: string | null;
        maximumRowsRead?: number;
        maximumBytesRead?: number;
        numItems: number;
        cursor: string | null;
    };
}, Promise<{
    page: {
        method: "paypal" | "card" | "ach";
        expiresAt: number;
        kind: "hosted" | "offSession" | "onSession" | "onPage";
        payer: {
            name?: string | undefined;
            email: string;
        };
        id: string;
        status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
        declineCode: string | null;
        description: string;
        app: string;
        processorCheckoutId: string | null;
        chargeKey: string | null;
        paymentRef: string | null;
        ref: {
            id: string;
            type: string;
        };
        amountCents: number;
        bankVerification: "instant" | "microdeposits";
        cancelUrl: string;
        context: any;
        paymentMethodId: string | null;
        processor: "stripe" | "paypal";
        purpose: string;
        retryOf: string | null;
        returnUrl: string;
        scheduleId: string | null;
        schedulePeriod: string | null;
        stripeCustomerId: string | null;
        paypalDeclinedAt: number | null;
        processorFeeCents: number | null;
        declineKind: "hard" | "soft" | "insufficient_funds" | null;
        paidCents: number | null;
        disputed: boolean;
        createdAt: number;
        verification: {
            url: string;
            arrivesAt: number;
            deadline: number;
        } | null;
        chargeAttempts: number;
        refundedCents: number;
        lastError: string | null;
        lastTriedAt: number | null;
        settledAt: number | null;
    }[];
    isDone: boolean;
    continueCursor: import("convex/server").Cursor;
    splitCursor?: import("convex/server").Cursor | null;
    pageStatus?: "SplitRecommended" | "SplitRequired" | null;
}>>;
/** Checkouts in one status, newest first, a page at a time (the admin page's tabs). */
export declare const byStatus: import("convex/server").RegisteredQuery<"public", {
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
    paginationOpts: {
        id?: number;
        endCursor?: string | null;
        maximumRowsRead?: number;
        maximumBytesRead?: number;
        numItems: number;
        cursor: string | null;
    };
}, Promise<{
    page: {
        method: "paypal" | "card" | "ach";
        expiresAt: number;
        kind: "hosted" | "offSession" | "onSession" | "onPage";
        payer: {
            name?: string | undefined;
            email: string;
        };
        id: string;
        status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
        declineCode: string | null;
        description: string;
        app: string;
        processorCheckoutId: string | null;
        chargeKey: string | null;
        paymentRef: string | null;
        ref: {
            id: string;
            type: string;
        };
        amountCents: number;
        bankVerification: "instant" | "microdeposits";
        cancelUrl: string;
        context: any;
        paymentMethodId: string | null;
        processor: "stripe" | "paypal";
        purpose: string;
        retryOf: string | null;
        returnUrl: string;
        scheduleId: string | null;
        schedulePeriod: string | null;
        stripeCustomerId: string | null;
        paypalDeclinedAt: number | null;
        processorFeeCents: number | null;
        declineKind: "hard" | "soft" | "insufficient_funds" | null;
        paidCents: number | null;
        disputed: boolean;
        createdAt: number;
        verification: {
            url: string;
            arrivesAt: number;
            deadline: number;
        } | null;
        chargeAttempts: number;
        refundedCents: number;
        lastError: string | null;
        lastTriedAt: number | null;
        settledAt: number | null;
    }[];
    isDone: boolean;
    continueCursor: import("convex/server").Cursor;
    splitCursor?: import("convex/server").Cursor | null;
    pageStatus?: "SplitRecommended" | "SplitRequired" | null;
}>>;
/**
 * Paid checkouts with something left to refund, newest first, a page at a time (for a refund screen).
 * With `ref`, only that thing's. Fully refunded rows are left out of each page, so a page may be short.
 */
export declare const refundable: import("convex/server").RegisteredQuery<"public", {
    ref?: {
        id: string;
        type: string;
    } | undefined;
    paginationOpts: {
        id?: number;
        endCursor?: string | null;
        maximumRowsRead?: number;
        maximumBytesRead?: number;
        numItems: number;
        cursor: string | null;
    };
}, Promise<{
    page: {
        method: "paypal" | "card" | "ach";
        expiresAt: number;
        kind: "hosted" | "offSession" | "onSession" | "onPage";
        payer: {
            name?: string | undefined;
            email: string;
        };
        id: string;
        status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
        declineCode: string | null;
        description: string;
        app: string;
        processorCheckoutId: string | null;
        chargeKey: string | null;
        paymentRef: string | null;
        ref: {
            id: string;
            type: string;
        };
        amountCents: number;
        bankVerification: "instant" | "microdeposits";
        cancelUrl: string;
        context: any;
        paymentMethodId: string | null;
        processor: "stripe" | "paypal";
        purpose: string;
        retryOf: string | null;
        returnUrl: string;
        scheduleId: string | null;
        schedulePeriod: string | null;
        stripeCustomerId: string | null;
        paypalDeclinedAt: number | null;
        processorFeeCents: number | null;
        declineKind: "hard" | "soft" | "insufficient_funds" | null;
        paidCents: number | null;
        disputed: boolean;
        createdAt: number;
        verification: {
            url: string;
            arrivesAt: number;
            deadline: number;
        } | null;
        chargeAttempts: number;
        refundedCents: number;
        lastError: string | null;
        lastTriedAt: number | null;
        settledAt: number | null;
    }[];
    isDone: boolean;
    continueCursor: import("convex/server").Cursor;
    splitCursor?: import("convex/server").Cursor | null;
    pageStatus?: "SplitRecommended" | "SplitRequired" | null;
}>>;
/** The off-session charge made under an app's idempotency key, if any. */
export declare const byChargeKey: import("convex/server").RegisteredQuery<"public", {
    chargeKey: string;
}, Promise<{
    method: "paypal" | "card" | "ach";
    expiresAt: number;
    kind: "hosted" | "offSession" | "onSession" | "onPage";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
    declineCode: string | null;
    description: string;
    app: string;
    processorCheckoutId: string | null;
    chargeKey: string | null;
    paymentRef: string | null;
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    bankVerification: "instant" | "microdeposits";
    cancelUrl: string;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    retryOf: string | null;
    returnUrl: string;
    scheduleId: string | null;
    schedulePeriod: string | null;
    stripeCustomerId: string | null;
    paypalDeclinedAt: number | null;
    processorFeeCents: number | null;
    declineKind: "hard" | "soft" | "insufficient_funds" | null;
    paidCents: number | null;
    disputed: boolean;
    createdAt: number;
    verification: {
        url: string;
        arrivesAt: number;
        deadline: number;
    } | null;
    chargeAttempts: number;
    refundedCents: number;
    lastError: string | null;
    lastTriedAt: number | null;
    settledAt: number | null;
} | null>>;
/** Whether a schedule's period is paid (or on its way), so a retry for it is refused. */
export declare const schedulePeriodPaid: import("convex/server").RegisteredQuery<"public", {
    scheduleId: string;
    period: string;
}, Promise<boolean>>;
/** The on-session retries of a checkout, newest first. */
export declare const retriesOf: import("convex/server").RegisteredQuery<"public", {
    id: string;
}, Promise<{
    method: "paypal" | "card" | "ach";
    expiresAt: number;
    kind: "hosted" | "offSession" | "onSession" | "onPage";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
    declineCode: string | null;
    description: string;
    app: string;
    processorCheckoutId: string | null;
    chargeKey: string | null;
    paymentRef: string | null;
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    bankVerification: "instant" | "microdeposits";
    cancelUrl: string;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    retryOf: string | null;
    returnUrl: string;
    scheduleId: string | null;
    schedulePeriod: string | null;
    stripeCustomerId: string | null;
    paypalDeclinedAt: number | null;
    processorFeeCents: number | null;
    declineKind: "hard" | "soft" | "insufficient_funds" | null;
    paidCents: number | null;
    disputed: boolean;
    createdAt: number;
    verification: {
        url: string;
        arrivesAt: number;
        deadline: number;
    } | null;
    chargeAttempts: number;
    refundedCents: number;
    lastError: string | null;
    lastTriedAt: number | null;
    settledAt: number | null;
}[]>>;
/** Checkouts created since a time, oldest first, a page at a time, for the nightly comparison. */
export declare const createdSince: import("convex/server").RegisteredQuery<"public", {
    paginationOpts: {
        id?: number;
        endCursor?: string | null;
        maximumRowsRead?: number;
        maximumBytesRead?: number;
        numItems: number;
        cursor: string | null;
    };
    since: number;
}, Promise<{
    page: {
        method: "paypal" | "card" | "ach";
        expiresAt: number;
        kind: "hosted" | "offSession" | "onSession" | "onPage";
        payer: {
            name?: string | undefined;
            email: string;
        };
        id: string;
        status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
        declineCode: string | null;
        description: string;
        app: string;
        processorCheckoutId: string | null;
        chargeKey: string | null;
        paymentRef: string | null;
        ref: {
            id: string;
            type: string;
        };
        amountCents: number;
        bankVerification: "instant" | "microdeposits";
        cancelUrl: string;
        context: any;
        paymentMethodId: string | null;
        processor: "stripe" | "paypal";
        purpose: string;
        retryOf: string | null;
        returnUrl: string;
        scheduleId: string | null;
        schedulePeriod: string | null;
        stripeCustomerId: string | null;
        paypalDeclinedAt: number | null;
        processorFeeCents: number | null;
        declineKind: "hard" | "soft" | "insufficient_funds" | null;
        paidCents: number | null;
        disputed: boolean;
        createdAt: number;
        verification: {
            url: string;
            arrivesAt: number;
            deadline: number;
        } | null;
        chargeAttempts: number;
        refundedCents: number;
        lastError: string | null;
        lastTriedAt: number | null;
        settledAt: number | null;
    }[];
    isDone: boolean;
    continueCursor: import("convex/server").Cursor;
    splitCursor?: import("convex/server").Cursor | null;
    pageStatus?: "SplitRecommended" | "SplitRequired" | null;
}>>;
/**
 * Waiting checkouts for sweep: every created or pending row not handed to a person, oldest expiry first. Off-session
 * charges (which never expire) are offSessionDue's, and processing ones processingDue's, so rows waiting for their
 * time can't crowd them out.
 */
export declare const due: import("convex/server").RegisteredQuery<"public", {
    limit: number;
}, Promise<{
    method: "paypal" | "card" | "ach";
    expiresAt: number;
    kind: "hosted" | "offSession" | "onSession" | "onPage";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
    declineCode: string | null;
    description: string;
    app: string;
    processorCheckoutId: string | null;
    chargeKey: string | null;
    paymentRef: string | null;
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    bankVerification: "instant" | "microdeposits";
    cancelUrl: string;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    retryOf: string | null;
    returnUrl: string;
    scheduleId: string | null;
    schedulePeriod: string | null;
    stripeCustomerId: string | null;
    paypalDeclinedAt: number | null;
    processorFeeCents: number | null;
    declineKind: "hard" | "soft" | "insufficient_funds" | null;
    paidCents: number | null;
    disputed: boolean;
    createdAt: number;
    verification: {
        url: string;
        arrivesAt: number;
        deadline: number;
    } | null;
    chargeAttempts: number;
    refundedCents: number;
    lastError: string | null;
    lastTriedAt: number | null;
    settledAt: number | null;
}[]>>;
/** Off-session charges still waiting, not handed to a person, last tried before `before` (never tried first, oldest first): the sweep tries those gone quiet again. */
export declare const offSessionDue: import("convex/server").RegisteredQuery<"public", {
    limit: number;
    before: number;
}, Promise<{
    method: "paypal" | "card" | "ach";
    expiresAt: number;
    kind: "hosted" | "offSession" | "onSession" | "onPage";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
    declineCode: string | null;
    description: string;
    app: string;
    processorCheckoutId: string | null;
    chargeKey: string | null;
    paymentRef: string | null;
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    bankVerification: "instant" | "microdeposits";
    cancelUrl: string;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    retryOf: string | null;
    returnUrl: string;
    scheduleId: string | null;
    schedulePeriod: string | null;
    stripeCustomerId: string | null;
    paypalDeclinedAt: number | null;
    processorFeeCents: number | null;
    declineKind: "hard" | "soft" | "insufficient_funds" | null;
    paidCents: number | null;
    disputed: boolean;
    createdAt: number;
    verification: {
        url: string;
        arrivesAt: number;
        deadline: number;
    } | null;
    chargeAttempts: number;
    refundedCents: number;
    lastError: string | null;
    lastTriedAt: number | null;
    settledAt: number | null;
}[]>>;
/**
 * One app's payments on their way (processing) or waiting on micro-deposits (verifying) not looked at since `before`,
 * longest first, for the sweep to read again: neither expires, and Stripe names no webhook for micro-deposits that ran out.
 */
export declare const processingDue: import("convex/server").RegisteredQuery<"public", {
    app: string;
    limit: number;
    before: number;
}, Promise<{
    method: "paypal" | "card" | "ach";
    expiresAt: number;
    kind: "hosted" | "offSession" | "onSession" | "onPage";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
    declineCode: string | null;
    description: string;
    app: string;
    processorCheckoutId: string | null;
    chargeKey: string | null;
    paymentRef: string | null;
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    bankVerification: "instant" | "microdeposits";
    cancelUrl: string;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    retryOf: string | null;
    returnUrl: string;
    scheduleId: string | null;
    schedulePeriod: string | null;
    stripeCustomerId: string | null;
    paypalDeclinedAt: number | null;
    processorFeeCents: number | null;
    declineKind: "hard" | "soft" | "insufficient_funds" | null;
    paidCents: number | null;
    disputed: boolean;
    createdAt: number;
    verification: {
        url: string;
        arrivesAt: number;
        deadline: number;
    } | null;
    chargeAttempts: number;
    refundedCents: number;
    lastError: string | null;
    lastTriedAt: number | null;
    settledAt: number | null;
}[]>>;
/** The sweep is about to read a processing or verifying checkout again: noted first, so one whose read fails leaves processingDue's range too. */
export declare const noteChecked: import("convex/server").RegisteredMutation<"public", {
    id: string;
    now: number;
}, Promise<null>>;
export type CheckoutId = Id<'checkouts'>;
//# sourceMappingURL=checkouts.d.ts.map