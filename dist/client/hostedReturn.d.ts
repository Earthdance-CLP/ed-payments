import { type Processor, type Ref } from '../core/types.js';
import type { CheckoutStatus, Payments, RunActionCtx, Verification } from './index.js';
/** See Payments.completeReturn. `limit`: publicApi's rate limit, taken once the token is found to be a checkout's, so a made-up token costs no one's budget. */
export declare function completeReturn(p: Payments, ctx: RunActionCtx, { processor, token }: {
    processor: Processor;
    token: string;
}, o?: {
    limit?: (checkoutId: string) => Promise<void>;
}): Promise<{
    checkoutId: string;
    ref: Ref;
    purpose: string;
    status: CheckoutStatus;
    declined?: true;
    reordered?: true;
    verification?: Verification;
} | null>;
interface CancelOptions {
    limitKey?: string;
    /** Closed by a later press (replaces), so a starting schedule of it ends without telling the app. */
    replaced?: boolean;
    /** Its payer, or an admin, asked to give up a payment waiting on micro-deposits. Without it one is left waiting. */
    verifying?: boolean;
    /** The admin who closed it, recorded in lastError. */
    by?: string;
}
/** See Payments.cancel. */
export declare function cancel(p: Payments, ctx: RunActionCtx, checkoutId: string, o?: CancelOptions): Promise<{
    status: CheckoutStatus;
} | null>;
export {};
//# sourceMappingURL=hostedReturn.d.ts.map