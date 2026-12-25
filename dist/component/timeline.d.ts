import type { Id } from './_generated/dataModel.js';
import { type MutationCtx } from './_generated/server.js';
export declare const timelineLookup: import("convex/values").VObject<{
    checkoutId?: string | undefined;
    processorCheckoutId?: string | undefined;
    paymentRef?: string | undefined;
}, {
    checkoutId: import("convex/values").VString<string | undefined, "optional">;
    processorCheckoutId: import("convex/values").VString<string | undefined, "optional">;
    paymentRef: import("convex/values").VString<string | undefined, "optional">;
}, "required", "checkoutId" | "processorCheckoutId" | "paymentRef">;
export declare const timelineNote: import("convex/values").VObject<{
    type: string;
    app: string;
    lookup: {
        checkoutId?: string | undefined;
        processorCheckoutId?: string | undefined;
        paymentRef?: string | undefined;
    };
    facts: {
        declineCode?: string | undefined;
        dispute?: {
            status?: string | undefined;
            reason?: string | undefined;
            outcome?: string | undefined;
            id: string;
        } | undefined;
        refundId?: string | undefined;
        reason?: string | undefined;
        amountCents?: number | undefined;
        feeCents?: number | undefined;
        declineReason?: string | undefined;
        pendingReason?: string | undefined;
        kind: "expired" | "paid" | "pending" | "failed" | "approved" | "refunded" | "refund_pending" | "refund_failed" | "reversed" | "disputed" | "dispute_closed";
        at: number;
    };
}, {
    app: import("convex/values").VString<string, "required">;
    type: import("convex/values").VString<string, "required">;
    lookup: import("convex/values").VObject<{
        checkoutId?: string | undefined;
        processorCheckoutId?: string | undefined;
        paymentRef?: string | undefined;
    }, {
        checkoutId: import("convex/values").VString<string | undefined, "optional">;
        processorCheckoutId: import("convex/values").VString<string | undefined, "optional">;
        paymentRef: import("convex/values").VString<string | undefined, "optional">;
    }, "required", "checkoutId" | "processorCheckoutId" | "paymentRef">;
    facts: import("convex/values").VObject<{
        declineCode?: string | undefined;
        dispute?: {
            status?: string | undefined;
            reason?: string | undefined;
            outcome?: string | undefined;
            id: string;
        } | undefined;
        refundId?: string | undefined;
        reason?: string | undefined;
        amountCents?: number | undefined;
        feeCents?: number | undefined;
        declineReason?: string | undefined;
        pendingReason?: string | undefined;
        kind: "expired" | "paid" | "pending" | "failed" | "approved" | "refunded" | "refund_pending" | "refund_failed" | "reversed" | "disputed" | "dispute_closed";
        at: number;
    }, {
        kind: import("convex/values").VUnion<"expired" | "paid" | "pending" | "failed" | "approved" | "refunded" | "refund_pending" | "refund_failed" | "reversed" | "disputed" | "dispute_closed", [import("convex/values").VLiteral<"paid", "required">, import("convex/values").VLiteral<"pending", "required">, import("convex/values").VLiteral<"approved", "required">, import("convex/values").VLiteral<"failed", "required">, import("convex/values").VLiteral<"expired", "required">, import("convex/values").VLiteral<"refunded", "required">, import("convex/values").VLiteral<"refund_pending", "required">, import("convex/values").VLiteral<"refund_failed", "required">, import("convex/values").VLiteral<"reversed", "required">, import("convex/values").VLiteral<"disputed", "required">, import("convex/values").VLiteral<"dispute_closed", "required">], "required", never>;
        at: import("convex/values").VFloat64<number, "required">;
        amountCents: import("convex/values").VFloat64<number | undefined, "optional">;
        feeCents: import("convex/values").VFloat64<number | undefined, "optional">;
        declineCode: import("convex/values").VString<string | undefined, "optional">;
        declineReason: import("convex/values").VString<string | undefined, "optional">;
        pendingReason: import("convex/values").VString<string | undefined, "optional">;
        reason: import("convex/values").VString<string | undefined, "optional">;
        refundId: import("convex/values").VString<string | undefined, "optional">;
        dispute: import("convex/values").VObject<{
            status?: string | undefined;
            reason?: string | undefined;
            outcome?: string | undefined;
            id: string;
        } | undefined, {
            id: import("convex/values").VString<string, "required">;
            status: import("convex/values").VString<string | undefined, "optional">;
            reason: import("convex/values").VString<string | undefined, "optional">;
            outcome: import("convex/values").VString<string | undefined, "optional">;
        }, "optional", "id" | "status" | "reason" | "outcome">;
    }, "required", "kind" | "at" | "declineCode" | "dispute" | "refundId" | "reason" | "amountCents" | "feeCents" | "declineReason" | "pendingReason" | "dispute.id" | "dispute.status" | "dispute.reason" | "dispute.outcome">;
}, "required", "type" | "app" | "lookup" | "facts" | "lookup.checkoutId" | "lookup.processorCheckoutId" | "lookup.paymentRef" | "facts.kind" | "facts.at" | "facts.declineCode" | "facts.dispute" | "facts.refundId" | "facts.reason" | "facts.amountCents" | "facts.feeCents" | "facts.declineReason" | "facts.pendingReason" | "facts.dispute.id" | "facts.dispute.status" | "facts.dispute.reason" | "facts.dispute.outcome">;
/**
 * Adds an event to its checkout's timeline, once per event; one about no checkout of this app is left out. A hosted Stripe
 * checkout's PaymentIntent says paid and on its way again after the session's own events have: only what the session never
 * says is kept, its failures and what it waits on the payer for.
 */
export declare const record: import("convex/server").RegisteredMutation<"public", {
    processor: "stripe" | "paypal";
    eventId: string;
    note: {
        type: string;
        app: string;
        lookup: {
            checkoutId?: string | undefined;
            processorCheckoutId?: string | undefined;
            paymentRef?: string | undefined;
        };
        facts: {
            declineCode?: string | undefined;
            dispute?: {
                status?: string | undefined;
                reason?: string | undefined;
                outcome?: string | undefined;
                id: string;
            } | undefined;
            refundId?: string | undefined;
            reason?: string | undefined;
            amountCents?: number | undefined;
            feeCents?: number | undefined;
            declineReason?: string | undefined;
            pendingReason?: string | undefined;
            kind: "expired" | "paid" | "pending" | "failed" | "approved" | "refunded" | "refund_pending" | "refund_failed" | "reversed" | "disputed" | "dispute_closed";
            at: number;
        };
    };
}, Promise<null>>;
/** Deletes up to `limit` of a checkout's timeline rows before the checkout goes: how many it deleted, and whether that was all. */
export declare function deleteTimeline(ctx: MutationCtx, checkoutId: Id<'checkouts'>, limit: number): Promise<{
    deleted: number;
    done: boolean;
}>;
export declare const checkoutTimeline: import("convex/values").VObject<{
    method: "paypal" | "card" | "ach";
    status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
    entries: {
        declineCode?: string | undefined;
        dispute?: {
            status?: string | undefined;
            reason?: string | undefined;
            outcome?: string | undefined;
            id: string;
        } | undefined;
        refundId?: string | undefined;
        reason?: string | undefined;
        amountCents?: number | undefined;
        feeCents?: number | undefined;
        declineReason?: string | undefined;
        pendingReason?: string | undefined;
        kind: "expired" | "paid" | "pending" | "failed" | "approved" | "refunded" | "refund_pending" | "refund_failed" | "reversed" | "disputed" | "dispute_closed";
        at: number;
        type: string;
        eventId: string;
    }[];
    checkoutId: string;
    processorCheckoutId: string | null;
    paymentRef: string | null;
    amountCents: number;
    processor: "stripe" | "paypal";
    createdAt: number;
    truncated: boolean;
}, {
    checkoutId: import("convex/values").VString<string, "required">;
    processor: import("convex/values").VUnion<"stripe" | "paypal", [import("convex/values").VLiteral<"stripe", "required">, import("convex/values").VLiteral<"paypal", "required">], "required", never>;
    method: import("convex/values").VUnion<"paypal" | "card" | "ach", [import("convex/values").VLiteral<"card", "required">, import("convex/values").VLiteral<"ach", "required">, import("convex/values").VLiteral<"paypal", "required">], "required", never>;
    status: import("convex/values").VUnion<"processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed", [import("convex/values").VLiteral<"created", "required">, import("convex/values").VLiteral<"pending", "required">, import("convex/values").VLiteral<"verifying", "required">, import("convex/values").VLiteral<"processing", "required">, import("convex/values").VLiteral<"paid", "required">, import("convex/values").VLiteral<"failed", "required">, import("convex/values").VLiteral<"abandoned", "required">, import("convex/values").VLiteral<"refund_needed", "required">], "required", never>;
    amountCents: import("convex/values").VFloat64<number, "required">;
    createdAt: import("convex/values").VFloat64<number, "required">;
    processorCheckoutId: import("convex/values").VUnion<string | null, [import("convex/values").VString<string, "required">, import("convex/values").VNull<null, "required">], "required", never>;
    paymentRef: import("convex/values").VUnion<string | null, [import("convex/values").VString<string, "required">, import("convex/values").VNull<null, "required">], "required", never>;
    entries: import("convex/values").VArray<{
        declineCode?: string | undefined;
        dispute?: {
            status?: string | undefined;
            reason?: string | undefined;
            outcome?: string | undefined;
            id: string;
        } | undefined;
        refundId?: string | undefined;
        reason?: string | undefined;
        amountCents?: number | undefined;
        feeCents?: number | undefined;
        declineReason?: string | undefined;
        pendingReason?: string | undefined;
        kind: "expired" | "paid" | "pending" | "failed" | "approved" | "refunded" | "refund_pending" | "refund_failed" | "reversed" | "disputed" | "dispute_closed";
        at: number;
        type: string;
        eventId: string;
    }[], import("convex/values").VObject<{
        declineCode?: string | undefined;
        dispute?: {
            status?: string | undefined;
            reason?: string | undefined;
            outcome?: string | undefined;
            id: string;
        } | undefined;
        refundId?: string | undefined;
        reason?: string | undefined;
        amountCents?: number | undefined;
        feeCents?: number | undefined;
        declineReason?: string | undefined;
        pendingReason?: string | undefined;
        kind: "expired" | "paid" | "pending" | "failed" | "approved" | "refunded" | "refund_pending" | "refund_failed" | "reversed" | "disputed" | "dispute_closed";
        at: number;
        type: string;
        eventId: string;
    }, {
        kind: import("convex/values").VUnion<"expired" | "paid" | "pending" | "failed" | "approved" | "refunded" | "refund_pending" | "refund_failed" | "reversed" | "disputed" | "dispute_closed", [import("convex/values").VLiteral<"paid", "required">, import("convex/values").VLiteral<"pending", "required">, import("convex/values").VLiteral<"approved", "required">, import("convex/values").VLiteral<"failed", "required">, import("convex/values").VLiteral<"expired", "required">, import("convex/values").VLiteral<"refunded", "required">, import("convex/values").VLiteral<"refund_pending", "required">, import("convex/values").VLiteral<"refund_failed", "required">, import("convex/values").VLiteral<"reversed", "required">, import("convex/values").VLiteral<"disputed", "required">, import("convex/values").VLiteral<"dispute_closed", "required">], "required", never>;
        at: import("convex/values").VFloat64<number, "required">;
        amountCents: import("convex/values").VFloat64<number | undefined, "optional">;
        feeCents: import("convex/values").VFloat64<number | undefined, "optional">;
        declineCode: import("convex/values").VString<string | undefined, "optional">;
        declineReason: import("convex/values").VString<string | undefined, "optional">;
        pendingReason: import("convex/values").VString<string | undefined, "optional">;
        reason: import("convex/values").VString<string | undefined, "optional">;
        refundId: import("convex/values").VString<string | undefined, "optional">;
        dispute: import("convex/values").VObject<{
            status?: string | undefined;
            reason?: string | undefined;
            outcome?: string | undefined;
            id: string;
        } | undefined, {
            id: import("convex/values").VString<string, "required">;
            status: import("convex/values").VString<string | undefined, "optional">;
            reason: import("convex/values").VString<string | undefined, "optional">;
            outcome: import("convex/values").VString<string | undefined, "optional">;
        }, "optional", "id" | "status" | "reason" | "outcome">;
        eventId: import("convex/values").VString<string, "required">;
        type: import("convex/values").VString<string, "required">;
    }, "required", "kind" | "at" | "type" | "declineCode" | "dispute" | "refundId" | "reason" | "amountCents" | "eventId" | "feeCents" | "declineReason" | "pendingReason" | "dispute.id" | "dispute.status" | "dispute.reason" | "dispute.outcome">, "required">;
    /** More entries than were read: the oldest are shown, the rest left out. */
    truncated: import("convex/values").VBoolean<boolean, "required">;
}, "required", "method" | "status" | "entries" | "checkoutId" | "processorCheckoutId" | "paymentRef" | "amountCents" | "processor" | "createdAt" | "truncated">;
/**
 * One thing's checkouts of an app, newest first, each with its timeline oldest first; truncated when it has more checkouts
 * than were read (the oldest left out). `checkouts` and `entries` lower the caps (tests).
 */
export declare const forRef: import("convex/server").RegisteredQuery<"public", {
    entries?: number | undefined;
    checkouts?: number | undefined;
    app: string;
    ref: {
        id: string;
        type: string;
    };
}, Promise<{
    checkouts: {
        checkoutId: import("convex/values").GenericId<"checkouts">;
        processor: "stripe" | "paypal";
        method: "paypal" | "card" | "ach";
        status: "processing" | "created" | "paid" | "pending" | "failed" | "abandoned" | "verifying" | "refund_needed";
        amountCents: number;
        createdAt: number;
        processorCheckoutId: string | null;
        paymentRef: string | null;
        truncated: boolean;
        entries: {
            eventId: string;
            type: string;
            kind: "expired" | "paid" | "pending" | "failed" | "approved" | "refunded" | "refund_pending" | "refund_failed" | "reversed" | "disputed" | "dispute_closed";
            at: number;
            amountCents: number | undefined;
            feeCents: number | undefined;
            declineCode: string | undefined;
            declineReason: string | undefined;
            pendingReason: string | undefined;
            reason: string | undefined;
            refundId: string | undefined;
            dispute: {
                status?: string | undefined;
                reason?: string | undefined;
                outcome?: string | undefined;
                id: string;
            } | undefined;
        }[];
    }[];
    truncated: boolean;
}>>;
//# sourceMappingURL=timeline.d.ts.map