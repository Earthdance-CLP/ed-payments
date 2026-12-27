import type { Scheduler } from 'convex/server';
import type { Payments, RunActionCtx } from './index.js';
/** See Payments.sweep. */
export declare function sweep(p: Payments, ctx: RunActionCtx & {
    scheduler: Scheduler;
}): Promise<{
    checked: number;
    settled: number;
    abandoned: number;
    refunds: number;
    errors: number;
}>;
//# sourceMappingURL=sweep.d.ts.map