import { type Infer } from 'convex/values';
import type { Doc } from './_generated/dataModel.js';
import { type QueryCtx } from './_generated/server.js';
export declare const scheduleView: import("convex/values").VObject<{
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
}, {
    id: import("convex/values").VString<string, "required">;
    app: import("convex/values").VString<string, "required">;
    owner: import("convex/values").VObject<{
        id: string;
        type: string;
    }, {
        type: import("convex/values").VString<string, "required">;
        id: import("convex/values").VString<string, "required">;
    }, "required", "id" | "type">;
    ref: import("convex/values").VObject<{
        id: string;
        type: string;
    }, {
        type: import("convex/values").VString<string, "required">;
        id: import("convex/values").VString<string, "required">;
    }, "required", "id" | "type">;
    purpose: import("convex/values").VString<string, "required">;
    description: import("convex/values").VString<string, "required">;
    payer: import("convex/values").VObject<{
        name?: string | undefined;
        email: string;
    }, {
        name: import("convex/values").VString<string | undefined, "optional">;
        email: import("convex/values").VString<string, "required">;
    }, "required", "name" | "email">;
    processor: import("convex/values").VUnion<"stripe" | "paypal", [import("convex/values").VLiteral<"stripe", "required">, import("convex/values").VLiteral<"paypal", "required">], "required", never>;
    method: import("convex/values").VUnion<"paypal" | "card" | "ach", [import("convex/values").VLiteral<"card", "required">, import("convex/values").VLiteral<"ach", "required">, import("convex/values").VLiteral<"paypal", "required">], "required", never>;
    paymentMethodId: import("convex/values").VUnion<string | null, [import("convex/values").VString<string, "required">, import("convex/values").VNull<null, "required">], "required", never>;
    /** The method's label as savedMethods gives it ("Visa •••• 4242"); null without a method. */
    methodLabel: import("convex/values").VUnion<string | null, [import("convex/values").VString<string, "required">, import("convex/values").VNull<null, "required">], "required", never>;
    amountCents: import("convex/values").VFloat64<number, "required">;
    interval: import("convex/values").VLiteral<"month", "required">;
    anchorDay: import("convex/values").VFloat64<number, "required">;
    hourUTC: import("convex/values").VFloat64<number, "required">;
    status: import("convex/values").VUnion<"cancelled" | "starting" | "active" | "paused" | "past_due" | "lapsed", [import("convex/values").VLiteral<"starting", "required">, import("convex/values").VLiteral<"active", "required">, import("convex/values").VLiteral<"paused", "required">, import("convex/values").VLiteral<"past_due", "required">, import("convex/values").VLiteral<"lapsed", "required">, import("convex/values").VLiteral<"cancelled", "required">], "required", never>;
    /** When the next charge (or retry, or the end of a pause) is due; null once lapsed or cancelled, or while starting. */
    nextChargeAt: import("convex/values").VUnion<number | null, [import("convex/values").VFloat64<number, "required">, import("convex/values").VNull<null, "required">], "required", never>;
    period: import("convex/values").VString<string, "required">;
    lastPaidPeriod: import("convex/values").VUnion<string | null, [import("convex/values").VString<string, "required">, import("convex/values").VNull<null, "required">], "required", never>;
    pausedUntil: import("convex/values").VUnion<number | null, [import("convex/values").VFloat64<number, "required">, import("convex/values").VNull<null, "required">], "required", never>;
    failures: import("convex/values").VFloat64<number, "required">;
    lastCheckoutId: import("convex/values").VUnion<string | null, [import("convex/values").VString<string, "required">, import("convex/values").VNull<null, "required">], "required", never>;
    lastError: import("convex/values").VUnion<string | null, [import("convex/values").VString<string, "required">, import("convex/values").VNull<null, "required">], "required", never>;
    endReason: import("convex/values").VUnion<string | null, [import("convex/values").VString<string, "required">, import("convex/values").VNull<null, "required">], "required", never>;
    endedBy: import("convex/values").VUnion<string | null, [import("convex/values").VString<string, "required">, import("convex/values").VNull<null, "required">], "required", never>;
    endedAt: import("convex/values").VUnion<number | null, [import("convex/values").VFloat64<number, "required">, import("convex/values").VNull<null, "required">], "required", never>;
    context: import("convex/values").VAny<any, "required", string>;
    createdAt: import("convex/values").VFloat64<number, "required">;
    updatedAt: import("convex/values").VFloat64<number, "required">;
}, "required", "method" | "payer" | "id" | "status" | "description" | "app" | "owner" | "ref" | "amountCents" | "context" | "paymentMethodId" | "processor" | "purpose" | "period" | "anchorDay" | "hourUTC" | "createdAt" | "nextChargeAt" | "lastError" | "updatedAt" | "payer.name" | "payer.email" | "ref.id" | "ref.type" | `context.${string}` | "interval" | "lastPaidPeriod" | "pausedUntil" | "failures" | "lastCheckoutId" | "endReason" | "endedBy" | "endedAt" | "owner.id" | "owner.type" | "methodLabel">;
export type ScheduleView = Infer<typeof scheduleView>;
export declare const LIVE: ReadonlySet<Doc<'schedules'>['status']>;
export declare const nextOf: (s: Doc<"schedules">) => number | null;
export declare function viewSchedule(ctx: QueryCtx, s: Doc<'schedules'>): Promise<ScheduleView>;
/** The fields every schedule callback gets. */
export declare function scheduleBase(s: Doc<'schedules'>): {
    scheduleId: string;
    ref: {
        id: string;
        type: string;
    };
    purpose: string;
    owner: {
        id: string;
        type: string;
    };
    payer: {
        name?: string | undefined;
        email: string;
    };
    processor: "stripe" | "paypal";
    method: "paypal" | "card" | "ach";
    paymentMethodId: string | null;
    amountCents: number;
    status: "cancelled" | "starting" | "active" | "paused" | "past_due" | "lapsed";
    nextChargeAt: number | null;
    context: any;
};
//# sourceMappingURL=scheduleView.d.ts.map