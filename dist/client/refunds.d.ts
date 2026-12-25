import type { Payments, RefundView, RunActionCtx } from './index.js';
/** See Payments.sendRefund; pushRefund is the processor call. */
export declare function sendRefund(p: Payments, ctx: RunActionCtx, refundId: string, o?: {
    skipApproval?: boolean;
    by?: string;
}): Promise<RefundView | null>;
export declare function recheckRefund(p: Payments, ctx: RunActionCtx, r: RefundView): Promise<void>;
//# sourceMappingURL=refunds.d.ts.map