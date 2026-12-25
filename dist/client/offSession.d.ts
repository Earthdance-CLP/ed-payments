import type { Method, Processor, Ref } from '../core/types.js';
import type { ChargeArgs, Payments, RunQueryCtx, SchedulerCtx } from './index.js';
/** Where an off-session charge of a saved method goes. */
type ChargeTarget = {
    processor: Processor;
    method: Method;
    stripeCustomerId?: string;
};
/** chargeSaved, and a schedule's charge (tagged with the schedule and the period it pays). */
export declare function chargeOffSession(p: Payments, ctx: SchedulerCtx, a: ChargeArgs<unknown>, schedule?: {
    scheduleId: string;
    schedulePeriod: string;
}): Promise<string>;
/** Which processor charges a saved method: PayPal's must be the owner's, recorded here; Stripe's need the owner's Customer. */
export declare function chargeTarget(p: Payments, ctx: RunQueryCtx, a: {
    owner: Ref;
    paymentMethodId: string;
    stripeCustomerId?: string;
}): Promise<ChargeTarget>;
export {};
//# sourceMappingURL=offSession.d.ts.map