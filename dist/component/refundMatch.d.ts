import type { Doc } from './_generated/dataModel.js';
type Row = Pick<Doc<'refunds'>, '_id' | 'status' | 'amountCents' | 'processorRefundId' | 'formerRefundIds' | 'attempts' | 'hostData'>;
export interface SeenRefund {
    processorRefundId: string;
    amountCents: number;
    state: 'done' | 'pending' | 'failed';
    /** The row the library tagged it with when it sent it, if it did. */
    tagged?: string | null;
}
/**
 * A row sent again before the library kept earlier attempts' ids apart (formerRefundIds unset): the id it carries may be the
 * attempt that failed, not the one on its way.
 */
export declare const idMayBeFormer: (r: Pick<Row, "status" | "processorRefundId" | "formerRefundIds" | "attempts">) => boolean;
/**
 * The row a refund at the processor is, 'new' when it is one the ledger lacks, or 'none' when it says nothing new. One row can
 * have several refunds at the processor: each attempt the processor failed left one there, all with the row's tag, and
 * webhooks and the nightly comparison name them all again. Only the current attempt's may change the row.
 */
export declare function whichRefund<R extends Row>(rows: readonly R[], seen: SeenRefund): R | 'new' | 'none';
/** What a row keeps of the attempts before its current one, whose refunds are still listed at the processor. */
export declare const retired: (r: Pick<Row, "processorRefundId" | "formerRefundIds">) => {
    processorRefundId: undefined;
    formerRefundIds: string[];
};
export {};
//# sourceMappingURL=refundMatch.d.ts.map