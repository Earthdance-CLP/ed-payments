export declare const create: import("convex/server").RegisteredMutation<"public", {
    context?: any;
    paymentMethodId?: string | undefined;
    firstChargeAsked?: number | undefined;
    method: "paypal" | "card" | "ach";
    payer: {
        name?: string | undefined;
        email: string;
    };
    description: string;
    app: string;
    owner: {
        id: string;
        type: string;
    };
    now: number;
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    callbacks: {
        onFailed?: string | undefined;
        onCharged?: string | undefined;
        onChanged?: string | undefined;
    };
    processor: "stripe" | "paypal";
    purpose: string;
    anchorDay: number;
    firstChargeAt: number;
    hourUTC: number;
    retryDays: number[];
}, Promise<{
    id: import("convex/values").GenericId<"schedules">;
    created: boolean;
    lastCheckoutId: import("convex/values").GenericId<"checkouts"> | null;
}>>;
/** A starting schedule whose first checkout couldn't even be made (the app's call threw): gone, as if never asked for. */
export declare const discard: import("convex/server").RegisteredMutation<"public", {
    id: string;
}, Promise<null>>;
export declare const get: import("convex/server").RegisteredQuery<"public", {
    id: string;
}, Promise<{
    method: "paypal" | "card" | "ach";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "cancelled" | "starting" | "active" | "paused" | "past_due" | "lapsed";
    description: string;
    app: string;
    owner: {
        id: string;
        type: string;
    };
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    period: string;
    anchorDay: number;
    hourUTC: number;
    createdAt: number;
    nextChargeAt: number | null;
    lastError: string | null;
    updatedAt: number;
    interval: "month";
    lastPaidPeriod: string | null;
    pausedUntil: number | null;
    failures: number;
    lastCheckoutId: string | null;
    endReason: string | null;
    endedBy: string | null;
    endedAt: number | null;
    methodLabel: string | null;
} | null>>;
/** An owner's schedules in one app, newest first (at most 50), ended ones included. */
export declare const forOwner: import("convex/server").RegisteredQuery<"public", {
    app: string;
    owner: {
        id: string;
        type: string;
    };
}, Promise<{
    method: "paypal" | "card" | "ach";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "cancelled" | "starting" | "active" | "paused" | "past_due" | "lapsed";
    description: string;
    app: string;
    owner: {
        id: string;
        type: string;
    };
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    period: string;
    anchorDay: number;
    hourUTC: number;
    createdAt: number;
    nextChargeAt: number | null;
    lastError: string | null;
    updatedAt: number;
    interval: "month";
    lastPaidPeriod: string | null;
    pausedUntil: number | null;
    failures: number;
    lastCheckoutId: string | null;
    endReason: string | null;
    endedBy: string | null;
    endedAt: number | null;
    methodLabel: string | null;
}[]>>;
export declare const forRef: import("convex/server").RegisteredQuery<"public", {
    ref: {
        id: string;
        type: string;
    };
}, Promise<{
    method: "paypal" | "card" | "ach";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "cancelled" | "starting" | "active" | "paused" | "past_due" | "lapsed";
    description: string;
    app: string;
    owner: {
        id: string;
        type: string;
    };
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    period: string;
    anchorDay: number;
    hourUTC: number;
    createdAt: number;
    nextChargeAt: number | null;
    lastError: string | null;
    updatedAt: number;
    interval: "month";
    lastPaidPeriod: string | null;
    pausedUntil: number | null;
    failures: number;
    lastCheckoutId: string | null;
    endReason: string | null;
    endedBy: string | null;
    endedAt: number | null;
    methodLabel: string | null;
}[]>>;
/** One app's schedules the worker should act on now: due charges and retries, and pauses that have ended. */
export declare const due: import("convex/server").RegisteredQuery<"public", {
    app: string;
    limit: number;
    now: number;
}, Promise<{
    id: string;
    app: string;
}[]>>;
/** Schedules still relying on a saved method (not cancelled), so it isn't removed from under them. */
export declare const usingMethod: import("convex/server").RegisteredQuery<"public", {
    paymentMethodId: string;
}, Promise<number>>;
/**
 * The worker asks whether a schedule's charge is due, and gets what to charge, keyed by schedule and
 * period (and attempt, for retries: a refused try charged nothing). A pause that has ended resumes
 * it; a charge still open (no answer yet) holds it back an hour; a method that is gone fails the
 * period as a hard decline, without a charge. A schedule waiting for a PayPal token saved after its
 * first payment gets check_vault (read that order again) until the wait is over, then fails as
 * METHOD_NOT_SAVED, without a charge.
 */
export declare const claim: import("convex/server").RegisteredMutation<"public", {
    id: string;
    app: string;
    now: number;
}, Promise<{
    action: "wait";
    reason: string;
} | {
    action: "check_vault";
    orderId: string;
    key?: undefined;
    period?: undefined;
    amountCents?: undefined;
    paymentMethodId?: undefined;
    owner?: undefined;
    ref?: undefined;
    purpose?: undefined;
    description?: undefined;
    payer?: undefined;
    context?: undefined;
} | {
    action: "charge";
    key: string;
    period: string;
    amountCents: number;
    paymentMethodId: string;
    owner: {
        id: string;
        type: string;
    };
    ref: {
        id: string;
        type: string;
    };
    purpose: string;
    description: string;
    payer: {
        name?: string | undefined;
        email: string;
    };
    context: any;
    orderId?: undefined;
}>>;
/**
 * The worker couldn't make a claimed charge (it threw before any checkout existed), so the schedule leaves the due range
 * rather than staying first in it: tried again in an hour, then once a day, with a schedule_error issue open for a person
 * (the app's context validator changed, say). A checkout made for it later clears both (noteScheduleCheckout).
 */
export declare const chargeNotMade: import("convex/server").RegisteredMutation<"public", {
    id: string;
    app: string;
    now: number;
    error: string;
}, Promise<null>>;
/**
 * The method a starting schedule's first payment saved (Stripe's setup_future_usage, PayPal's vault
 * with purchase), recorded as the owner's saved method and the schedule's. Repeats change nothing.
 */
export declare const attachMethod: import("convex/server").RegisteredMutation<"public", {
    stripe?: {
        kind: "card" | "ach";
        label: string;
        stripeCustomerId: string;
        stripePaymentMethodId: string;
    } | undefined;
    paypal?: {
        networkRef?: {
            network?: string | undefined;
            date?: string | undefined;
            id: string;
        } | undefined;
        usagePattern?: string | undefined;
        kind: "paypal" | "card";
        label: string;
        paymentTokenId: string;
        paypalCustomerId: string;
    } | undefined;
    id: string;
    now: number;
}, Promise<null>>;
/**
 * A schedule's first PayPal payment was taken but PayPal answered vault status APPROVED (or nothing):
 * the method is saved later, its token sent in VAULT.PAYMENT-TOKEN.CREATED. Recorded before the
 * payment is settled, so the schedule starts knowing it waits. The PayPal customer is the order's
 * when it names one, else the owner's (whose id the order was made with).
 */
export declare const awaitPaypalVault: import("convex/server").RegisteredMutation<"public", {
    networkRef?: {
        network?: string | undefined;
        date?: string | undefined;
        id: string;
    } | undefined;
    paypalCustomerId?: string | undefined;
    id: string;
    now: number;
    orderId: string;
}, Promise<null>>;
/**
 * VAULT.PAYMENT-TOKEN.CREATED: the schedule whose first payment saved this token takes it. Found by
 * the order the event names (the checkout's order), else by the PayPal customer among this app's
 * schedules waiting for a token; with several waiting, none is guessed ('ambiguous'). A token for a
 * schedule that can't take it any more (it lapsed waiting, was cancelled, or has a method) is still
 * kept as the owner's saved method, so the app can offer it. 'saved': nothing new to attach (also a
 * token this app saved another way); 'foreign': no schedule or saved method of this app has it.
 */
export declare const paypalTokenCreated: import("convex/server").RegisteredMutation<"public", {
    orderId?: string | undefined;
    paypal: {
        networkRef?: {
            network?: string | undefined;
            date?: string | undefined;
            id: string;
        } | undefined;
        usagePattern?: string | undefined;
        kind: "paypal" | "card";
        label: string;
        paymentTokenId: string;
        paypalCustomerId: string;
    };
    app: string;
    now: number;
}, Promise<"attached" | "foreign" | "saved" | "ambiguous">>;
/**
 * New amount (from the next charge), saved method (checked by the client to be the owner's), day of
 * the month or description. A new method on a schedule being retried charges the refused period
 * again at once; on a lapsed one it starts again from the next charge date.
 */
export declare const update: import("convex/server").RegisteredMutation<"public", {
    method?: "paypal" | "card" | "ach" | undefined;
    description?: string | undefined;
    by?: string | undefined;
    amountCents?: number | undefined;
    paymentMethodId?: string | undefined;
    processor?: "stripe" | "paypal" | undefined;
    anchorDay?: number | undefined;
    id: string;
    app: string;
    now: number;
}, Promise<{
    method: "paypal" | "card" | "ach";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "cancelled" | "starting" | "active" | "paused" | "past_due" | "lapsed";
    description: string;
    app: string;
    owner: {
        id: string;
        type: string;
    };
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    period: string;
    anchorDay: number;
    hourUTC: number;
    createdAt: number;
    nextChargeAt: number | null;
    lastError: string | null;
    updatedAt: number;
    interval: "month";
    lastPaidPeriod: string | null;
    pausedUntil: number | null;
    failures: number;
    lastCheckoutId: string | null;
    endReason: string | null;
    endedBy: string | null;
    endedAt: number | null;
    methodLabel: string | null;
}>>;
/** Skips charges until `until`, then the first charge date from then on charges again, by itself. */
export declare const pause: import("convex/server").RegisteredMutation<"public", {
    by?: string | undefined;
    id: string;
    app: string;
    now: number;
    until: number;
}, Promise<{
    method: "paypal" | "card" | "ach";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "cancelled" | "starting" | "active" | "paused" | "past_due" | "lapsed";
    description: string;
    app: string;
    owner: {
        id: string;
        type: string;
    };
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    period: string;
    anchorDay: number;
    hourUTC: number;
    createdAt: number;
    nextChargeAt: number | null;
    lastError: string | null;
    updatedAt: number;
    interval: "month";
    lastPaidPeriod: string | null;
    pausedUntil: number | null;
    failures: number;
    lastCheckoutId: string | null;
    endReason: string | null;
    endedBy: string | null;
    endedAt: number | null;
    methodLabel: string | null;
}>>;
/** A paused or lapsed schedule charges again: from `at` (default now), at the first charge date of an unpaid period. */
export declare const resume: import("convex/server").RegisteredMutation<"public", {
    at?: number | undefined;
    by?: string | undefined;
    id: string;
    app: string;
    now: number;
}, Promise<{
    method: "paypal" | "card" | "ach";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "cancelled" | "starting" | "active" | "paused" | "past_due" | "lapsed";
    description: string;
    app: string;
    owner: {
        id: string;
        type: string;
    };
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    period: string;
    anchorDay: number;
    hourUTC: number;
    createdAt: number;
    nextChargeAt: number | null;
    lastError: string | null;
    updatedAt: number;
    interval: "month";
    lastPaidPeriod: string | null;
    pausedUntil: number | null;
    failures: number;
    lastCheckoutId: string | null;
    endReason: string | null;
    endedBy: string | null;
    endedAt: number | null;
    methodLabel: string | null;
}>>;
/** Ends a schedule for good. A charge already on its way still settles (and is reported). */
export declare const cancel: import("convex/server").RegisteredMutation<"public", {
    by?: string | undefined;
    id: string;
    app: string;
    now: number;
    reason: string;
}, Promise<{
    method: "paypal" | "card" | "ach";
    payer: {
        name?: string | undefined;
        email: string;
    };
    id: string;
    status: "cancelled" | "starting" | "active" | "paused" | "past_due" | "lapsed";
    description: string;
    app: string;
    owner: {
        id: string;
        type: string;
    };
    ref: {
        id: string;
        type: string;
    };
    amountCents: number;
    context: any;
    paymentMethodId: string | null;
    processor: "stripe" | "paypal";
    purpose: string;
    period: string;
    anchorDay: number;
    hourUTC: number;
    createdAt: number;
    nextChargeAt: number | null;
    lastError: string | null;
    updatedAt: number;
    interval: "month";
    lastPaidPeriod: string | null;
    pausedUntil: number | null;
    failures: number;
    lastCheckoutId: string | null;
    endReason: string | null;
    endedBy: string | null;
    endedAt: number | null;
    methodLabel: string | null;
}>>;
/**
 * A saved method was removed at the processor (a PayPal account holder cancelled the agreement, the
 * card was detached at Stripe): every schedule using it is cancelled, saying so, and the method is
 * marked removed so nothing offers or charges it again.
 */
export declare const methodRemoved: import("convex/server").RegisteredMutation<"public", {
    now: number;
    reason: string;
    paymentMethodId: string;
}, Promise<number>>;
export { noteScheduleCheckout, scheduleAbandoned, scheduleFailed, schedulePaid, scheduleProcessing } from './schedulePeriods.js';
//# sourceMappingURL=schedules.d.ts.map