import { type Infer } from 'convex/values';
import type { Doc } from './_generated/dataModel.js';
import { type MutationCtx, type QueryCtx } from './_generated/server.js';
export declare const paypalSaved: import("convex/values").VObject<{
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
}, {
    paypalCustomerId: import("convex/values").VString<string, "required">;
    paymentTokenId: import("convex/values").VString<string, "required">;
    kind: import("convex/values").VUnion<"paypal" | "card", [import("convex/values").VLiteral<"card", "required">, import("convex/values").VLiteral<"paypal", "required">], "required", never>;
    label: import("convex/values").VString<string, "required">;
    usagePattern: import("convex/values").VString<string | undefined, "optional">;
    networkRef: import("convex/values").VObject<{
        network?: string | undefined;
        date?: string | undefined;
        id: string;
    } | undefined, {
        id: import("convex/values").VString<string, "required">;
        network: import("convex/values").VString<string | undefined, "optional">;
        date: import("convex/values").VString<string | undefined, "optional">;
    }, "optional", "id" | "network" | "date">;
}, "required", "kind" | "networkRef" | "usagePattern" | "label" | "paymentTokenId" | "paypalCustomerId" | "networkRef.id" | "networkRef.network" | "networkRef.date">;
export type PaypalSaved = Infer<typeof paypalSaved>;
/**
 * Whether a schedule can still take the method its first payment saved: it is waiting for that
 * payment, was never started and is revived by it, or started while PayPal finished saving.
 */
export declare function takesFirstMethod(ctx: QueryCtx, s: Doc<'schedules'>): Promise<boolean>;
/** The PayPal token as the owner's saved method (their PayPal customer made if they have none). Repeats change nothing. */
export declare function keepPaypalMethod(ctx: MutationCtx, s: Doc<'schedules'>, paypal: PaypalSaved, now: number): Promise<void>;
/**
 * The saved method becomes the schedule's. One that started while waiting for its PayPal token is
 * due again at its period's own time (at once if that has passed), not at the end of the wait.
 */
export declare function attach(ctx: MutationCtx, s: Doc<'schedules'>, paymentMethodId: string, method: Doc<'schedules'>['method'], now: number): Promise<void>;
//# sourceMappingURL=scheduleMethod.d.ts.map