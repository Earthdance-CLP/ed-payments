import { type GenericValidator } from 'convex/values';
import type { Payments } from './index.js';
import type { PaypalHistory } from './paypalHistory.js';
export interface AdminApiOptions {
    /** Sending a refund doesn't need a separate approval (an app with one admin role). Default false. */
    skipApproval?: boolean;
}
export declare function adminApi<C extends GenericValidator>(p: Payments<C>, o: AdminApiOptions): {
    /**
     * Tries an off-session charge with an unknown outcome once more. Safe if the first try went
     * through: the library looks for its PaymentIntent before charging again.
     */
    retryCharge: import("convex/server").RegisteredMutation<"public", {
        auth?: any;
        checkoutId: string;
    }, Promise<null>>;
    /**
     * Gives up on an off-session charge with an unknown outcome: it fails, and the app's on.failed
     * decides what next (e.g. ask the buyer to pay). Stripe is asked first: a charge it shows paid or
     * on its way is settled instead, and one still open there is canceled, so giving up can never
     * leave a charge behind that pays later. PayPal's Transaction Search is asked for a charge whose order id never came
     * back; when it can't be complete the call refuses with code 'search_incomplete', and `force` (the admin looked in
     * PayPal) gives up anyway, the reason naming them.
     */
    giveUpCharge: import("convex/server").RegisteredAction<"public", {
        auth?: any;
        force?: boolean | undefined;
        checkoutId: string;
    }, Promise<{
        status: string;
    }>>;
    /** One checkout with its refunds. */
    checkout: import("convex/server").RegisteredQuery<"public", {
        auth?: any;
        checkoutId: string;
    }, Promise<{
        checkout: {
            id: string;
            ref: {
                id: string;
                type: string;
            };
            purpose: string;
            kind: "hosted" | "offSession" | "onSession" | "onPage";
            description: string;
            processor: "stripe" | "paypal";
            method: "paypal" | "card" | "ach";
            payer: {
                email: string;
                name?: string;
            };
            status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
            paymentRef: string | null;
            amountCents: number;
            paidCents: number | null;
            refundedCents: number;
            /** failed: the processor's code for the refusal and why, in its words. */
            declineCode: string | null;
            lastError: string | null;
            settledAt: number | null;
            /** verifying: Stripe's page where the payer confirms the two small deposits, when they arrive and when Stripe gives up (ms). */
            verification: {
                arrivesAt: number;
                deadline: number;
                url: string;
            } | null;
            /** What the app passed as context, for the page's refundQuestion (e.g. which item to put back on sale). */
            context: any;
            createdAt: number;
        };
        lastError: string | null;
        refunds: {
            amountCents: number;
            approvedBy: string | null;
            attempts: number;
            checkoutId: string;
            createdAt: number;
            error: string | null;
            hostData: Record<string, string> | null;
            id: string;
            note: string | null;
            origin: "requested" | "needed" | "external";
            processorRefundId: string | null;
            reason: string;
            requestedBy: string | null;
            sentAt: number | null;
            status: "requested" | "approved" | "sending" | "sent" | "failed" | "manual" | "dismissed";
            updatedAt: number;
        }[];
    } | null>>;
    /**
     * Gives up a payment waiting on micro-deposits (verifying), so its thing can be paid another way: canceled at Stripe,
     * then closed (abandoned, on.abandoned told `cancelled`, lastError naming the admin). See Payments.cancel's `verifying`:
     * one whose money has started to move is settled as that instead, and a Stripe that can't be reached refuses. Only one paid
     * on the app's own page can be: Stripe won't cancel a Checkout Session's (refused, code 'not_cancelable'). Returns how it stands.
     */
    cancelVerifying: import("convex/server").RegisteredAction<"public", {
        auth?: any;
        checkoutId: string;
    }, Promise<{
        status: string;
    }>>;
    /**
     * The PayPal account's history for one email between `start` and `end` (ms): see
     * Payments.paypalHistory. Slow for long ranges (one PayPal call per 31 days).
     */
    paypalHistory: import("convex/server").RegisteredAction<"public", {
        auth?: any;
        email: string;
        start: number;
        end: number;
    }, Promise<PaypalHistory>>;
    /** Issues (differences from the processors, disputes, failed callbacks, charges with an unknown outcome), open ones by default. */
    issues: import("convex/server").RegisteredQuery<"public", {
        open?: boolean | undefined;
        auth?: any;
        paginationOpts: {
            id?: number;
            endCursor?: string | null;
            maximumRowsRead?: number;
            maximumBytesRead?: number;
            numItems: number;
            cursor: string | null;
        };
    }, Promise<{
        continueCursor: string;
        isDone: boolean;
        page: Array<{
            checkoutId: string | null;
            detail: string;
            id: string;
            key: string;
            kind: "missing_here" | "missing_there" | "amount_differs" | "status_differs" | "dispute" | "callback_failed" | "charge_unknown" | "schedule_error" | "webhook_refused";
            openedAt: number;
            paymentRef: string | null;
            processor: "stripe" | "paypal";
            reportedAt: number | null;
            resolvedAt: number | null;
        }>;
        pageStatus?: "SplitRecommended" | "SplitRequired" | null;
        splitCursor?: string | null;
    }>>;
    /** Open refunds plus open issues, for a badge. */
    openCount: import("convex/server").RegisteredQuery<"public", {
        auth?: any;
    }, Promise<number>>;
    resolveIssue: import("convex/server").RegisteredMutation<"public", {
        auth?: any;
        issueId: string;
    }, Promise<null>>;
    /** Refunds waiting on someone (requested, approved, sending, failed), oldest first, each with its payment. */
    openRefunds: import("convex/server").RegisteredQuery<"public", {
        auth?: any;
    }, Promise<{
        checkout: {
            id: string;
            ref: {
                id: string;
                type: string;
            };
            purpose: string;
            kind: "hosted" | "offSession" | "onSession" | "onPage";
            description: string;
            processor: "stripe" | "paypal";
            method: "paypal" | "card" | "ach";
            payer: {
                email: string;
                name?: string;
            };
            status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
            paymentRef: string | null;
            amountCents: number;
            paidCents: number | null;
            refundedCents: number;
            /** failed: the processor's code for the refusal and why, in its words. */
            declineCode: string | null;
            lastError: string | null;
            settledAt: number | null;
            /** verifying: Stripe's page where the payer confirms the two small deposits, when they arrive and when Stripe gives up (ms). */
            verification: {
                arrivesAt: number;
                deadline: number;
                url: string;
            } | null;
            /** What the app passed as context, for the page's refundQuestion (e.g. which item to put back on sale). */
            context: any;
            createdAt: number;
        } | null;
        amountCents: number;
        approvedBy: string | null;
        attempts: number;
        checkoutId: string;
        createdAt: number;
        error: string | null;
        hostData: Record<string, string> | null;
        id: string;
        note: string | null;
        origin: "requested" | "needed" | "external";
        processorRefundId: string | null;
        reason: string;
        requestedBy: string | null;
        sentAt: number | null;
        status: "requested" | "approved" | "sending" | "sent" | "failed" | "manual" | "dismissed";
        updatedAt: number;
    }[]>>;
    /** Payments in one status (paid, failed, processing, abandoned...), newest first, a page at a time: the admin page's tabs. */
    byStatus: import("convex/server").RegisteredQuery<"public", {
        auth?: any;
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
            id: string;
            ref: {
                id: string;
                type: string;
            };
            purpose: string;
            kind: "hosted" | "offSession" | "onSession" | "onPage";
            description: string;
            processor: "stripe" | "paypal";
            method: "paypal" | "card" | "ach";
            payer: {
                email: string;
                name?: string;
            };
            status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
            paymentRef: string | null;
            amountCents: number;
            paidCents: number | null;
            refundedCents: number;
            /** failed: the processor's code for the refusal and why, in its words. */
            declineCode: string | null;
            lastError: string | null;
            settledAt: number | null;
            /** verifying: Stripe's page where the payer confirms the two small deposits, when they arrive and when Stripe gives up (ms). */
            verification: {
                arrivesAt: number;
                deadline: number;
                url: string;
            } | null;
            /** What the app passed as context, for the page's refundQuestion (e.g. which item to put back on sale). */
            context: any;
            createdAt: number;
        }[];
        continueCursor: string;
        isDone: boolean;
        pageStatus?: "SplitRecommended" | "SplitRequired" | null;
        splitCursor?: string | null;
    }>>;
    /** Paid checkouts with something left to refund, newest first, a page at a time; with `ref`, one thing's. */
    refundable: import("convex/server").RegisteredQuery<"public", {
        ref?: {
            id: string;
            type: string;
        } | undefined;
        auth?: any;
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
            id: string;
            ref: {
                id: string;
                type: string;
            };
            purpose: string;
            kind: "hosted" | "offSession" | "onSession" | "onPage";
            description: string;
            processor: "stripe" | "paypal";
            method: "paypal" | "card" | "ach";
            payer: {
                email: string;
                name?: string;
            };
            status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
            paymentRef: string | null;
            amountCents: number;
            paidCents: number | null;
            refundedCents: number;
            /** failed: the processor's code for the refusal and why, in its words. */
            declineCode: string | null;
            lastError: string | null;
            settledAt: number | null;
            /** verifying: Stripe's page where the payer confirms the two small deposits, when they arrive and when Stripe gives up (ms). */
            verification: {
                arrivesAt: number;
                deadline: number;
                url: string;
            } | null;
            /** What the app passed as context, for the page's refundQuestion (e.g. which item to put back on sale). */
            context: any;
            createdAt: number;
        }[];
        continueCursor: string;
        isDone: boolean;
        pageStatus?: "SplitRecommended" | "SplitRequired" | null;
        splitCursor?: string | null;
    }>>;
    /** Asks for a refund, the whole remaining amount unless given; `hostData` goes to on.refunded. Returns the refund's id. */
    requestRefund: import("convex/server").RegisteredMutation<"public", {
        amountCents?: number | undefined;
        hostData?: Record<string, string> | undefined;
        auth?: any;
        checkoutId: string;
        reason: string;
    }, Promise<string>>;
    approveRefund: import("convex/server").RegisteredMutation<"public", {
        auth?: any;
        refundId: string;
    }, Promise<null>>;
    /**
     * Sends a refund through the processor that took the money, once however often it is pressed (Payments.sendRefund).
     * Needs approval first unless adminApi({ skipApproval }), and the app's authorize.stepUp when it has one.
     */
    sendRefund: import("convex/server").RegisteredAction<"public", {
        auth?: any;
        refundId: string;
    }, Promise<{
        status: string;
        error: string | null;
    } | null>>;
    /** For a refund made outside the app, e.g. in the processor's own dashboard. */
    markRefundedManually: import("convex/server").RegisteredMutation<"public", {
        note?: string | undefined;
        auth?: any;
        refundId: string;
    }, Promise<null>>;
    /** Decided not to refund. */
    dismissRefund: import("convex/server").RegisteredMutation<"public", {
        note?: string | undefined;
        auth?: any;
        refundId: string;
    }, Promise<null>>;
    /** What the caller may do: { level: 'admin' | 'request', name }, or null. For the page to show only what they may use. */
    access: import("convex/server").RegisteredQuery<"public", {
        auth?: any;
    }, Promise<{
        level: "admin" | "request";
        name: string;
        skipApproval: boolean;
    } | null>>;
};
//# sourceMappingURL=adminApi.d.ts.map