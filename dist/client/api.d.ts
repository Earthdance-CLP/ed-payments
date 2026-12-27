import { type GenericValidator } from 'convex/values';
import type { QuoteInputs } from '../core/fees.js';
import type { Payments, Verification } from './index.js';
export { adminApi, type AdminApiOptions } from './adminApi.js';
export declare function worker<C extends GenericValidator>(p: Payments<C>): {
    sweep: import("convex/server").RegisteredAction<"internal", {}, Promise<null>>;
    reconcile: import("convex/server").RegisteredAction<"internal", {
        days?: number | undefined;
    }, Promise<null>>;
    cleanup: import("convex/server").RegisteredMutation<"internal", {}, Promise<{
        deleted: number;
        more: boolean;
    }>>;
    issuesDigest: import("convex/server").RegisteredMutation<"internal", {}, Promise<number>>;
    /** The hourly run of schedules (registerCrons), or one schedule's due charge. */
    schedules: import("convex/server").RegisteredAction<"internal", {
        scheduleId?: string | undefined;
    }, Promise<null>>;
    /** An off-session charge (chargeSaved queues it; it queues its own retries). */
    charge: import("convex/server").RegisteredAction<"internal", {
        manual?: boolean | undefined;
        checkoutId: string;
    }, Promise<null>>;
};
export declare function publicApi<C extends GenericValidator>(p: Payments<C>): {
    /**
     * What OnPagePayment quotes with: the deployment's fee rates and the processors that take a card, the inputs
     * payments.quote uses, so the page shows the total and card fields the server will start. No rate limit: it reads
     * no table and asks no processor, and Convex serves every caller the same cached answer.
     */
    quoteInputs: import("convex/server").RegisteredQuery<"public", {}, Promise<QuoteInputs>>;
    /**
     * The PayPal REST app's client id (public: PayPal's script is loaded with it in every payer's browser), for
     * OnPagePayment's `paypalClientId`; null when this deployment has no PayPal keys. No rate limit, as for quoteInputs.
     */
    paypalClientId: import("convex/server").RegisteredQuery<"public", {}, Promise<string | null>>;
    /**
     * The page the buyer comes back to: `token` is Stripe's session_id (or payment_intent) or PayPal's
     * token. Settles the checkout if the processor says it's paid and the webhook hasn't arrived;
     * safe to reload. Says only how it stands, nothing about the payer. PayPal's buttons on the app's
     * page call it when the buyer approves; `declined: true` means PayPal refused what they chose;
     * `reordered: true` (on-page) that the checkout has a new order, got by starting again with replaces.
     */
    completeReturn: import("convex/server").RegisteredAction<"public", {
        token: string;
        processor: "stripe" | "paypal";
    }, Promise<{
        status: string;
        purpose: string;
        ref: {
            type: string;
            id: string;
        };
        declined?: true;
        reordered?: true;
        verification?: Verification;
    } | null>>;
    /**
     * The buyer won't pay the checkout they started on the app's page (they pressed Edit): closed
     * now, and their start given back to their rate limit (Payments.cancel). `checkoutId` is what
     * start returned to them. Returns how it stands; null: not this app's. One waiting on micro-deposits is left waiting
     * (`verifying`), unless the payer asks to give that payment up and pay another way: `verifying: true` (refused, code
     * 'not_cancelable', for one made on Stripe's page or embedded, which Stripe won't cancel).
     */
    cancelCheckout: import("convex/server").RegisteredAction<"public", {
        verifying?: boolean | undefined;
        checkoutId: string;
    }, Promise<{
        status: string;
    } | null>>;
};
//# sourceMappingURL=api.d.ts.map