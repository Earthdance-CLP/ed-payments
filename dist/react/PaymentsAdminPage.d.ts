import { type ReactNode } from 'react';
import type { CancelVerifyingRef, CheckoutSummary, PaymentRef, PaymentsAdminApi, PaymentsAuth } from './types.js';
export interface PaymentsAdminPageProps {
    /** The app's module that re-exports payments.adminApi(), e.g. `api.paymentsAdmin`. */
    api: PaymentsAdminApi;
    /** Passed to the app's authorize.admin query as it is (ed-schedule: `{ token }`); apps on Convex auth leave it out. */
    auth?: PaymentsAuth;
    /** What a payment was for, in the app (a link to the order or bid); else its description is shown alone. */
    refLink?: (ref: PaymentRef, checkout: CheckoutSummary) => ReactNode;
    /** Payments and issues loaded at a time. Default 20. */
    pageSize?: number;
    /**
     * A question to ask before refunding `amountCents` of a payment with `leftCents` left (e.g. only when
     * it refunds everything left), or null to ask nothing. The refund waits for an answer, and the answer
     * is kept on it as hostData[key]: in the ledger, and in on.refunded. Also called for a payment whose
     * sale the app refused (status refund_needed): nothing was sold, so there is nothing to undo.
     */
    refundQuestion?: (checkout: CheckoutSummary, amountCents: number, leftCents: number) => RefundQuestion | null;
    /**
     * The app's second step, when its authorize.stepUp refused an approve or send (e.g. a passkey check):
     * resolve true once done and the action is tried once more, false to leave it.
     */
    onStepUp?: (action: 'approve' | 'send') => Promise<boolean>;
    /**
     * The app's `cancelVerifying` (from payments.adminApi()), e.g. `api.paymentsAdmin.cancelVerifying`: admins can then cancel
     * a payment waiting on small deposits. Left out: no such button. Given by itself, as `api` can't tell what the app
     * exports (Convex's generated api answers any name).
     */
    cancelVerifying?: CancelVerifyingRef;
    /** The tab shown, for an app that keeps it in its URL; the page keeps its own when left out. Default 'todo'. */
    tab?: PaymentsTab;
    /** Called when the admin picks a tab. */
    onTabChange?: (tab: PaymentsTab) => void;
}
/** The page's tabs: refunds and issues to act on, then payments by how they ended. */
export type PaymentsTab = 'todo' | 'paid' | 'failed' | 'verifying' | 'processing' | 'abandoned';
/** A question the app asks before a refund, e.g. whether to put the item back on sale. */
export interface RefundQuestion {
    /** The hostData key the answer is kept under, e.g. 'relist': non-empty printable ASCII, not starting with `$`. */
    key: string;
    /** The question, naming what it is about. */
    label: ReactNode;
    /** The answers. None is chosen until the admin picks one, so nothing is decided for them. */
    options: {
        value: string;
        label: string;
    }[];
}
export declare function PaymentsAdminPage(props: PaymentsAdminPageProps): import("react").JSX.Element;
//# sourceMappingURL=PaymentsAdminPage.d.ts.map