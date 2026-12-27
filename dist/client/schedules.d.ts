import { type Method, type Payer, type Processor, type Ref } from '../core/types.js';
import type { Payments, RunActionCtx, RunMutationCtx, SchedulerCtx, StartArgs, StartUi, StartedEmbedded, StartedOnPage, StartedRedirect } from './index.js';
import { type Shown } from './util.js';
export type ScheduleView = NonNullable<Awaited<ReturnType<Payments['getSchedule']>>>;
interface ScheduleBaseArgs<T> {
    /** Whose saved method it charges, as for setupPaymentMethod (e.g. { type: 'donor', id }). */
    owner: Ref;
    /** What it is for in the app, e.g. { type: 'monthlyDonation', id }; every charge carries it too. */
    ref: Ref;
    purpose: string;
    /** What the payer sees at the processor for each charge. */
    description: string;
    payer: Payer;
    /** Each period's charge, priced on the server. */
    amountCents: number;
    /** Passed to every charge's callbacks and the schedule's own; checked against the context validator. */
    context: T;
    /** Day of the month charged (1-28). Default: the first charge's day, kept to 28. */
    anchorDay?: number;
}
export interface StartScheduleArgs<T> extends ScheduleBaseArgs<T> {
    /** A method saved for `owner` (from savedMethods or verifyMethodOwner, never from the browser as it came). */
    paymentMethodId: string;
    /** The Stripe Customer, when the library has none recorded for the owner (adopting one made before it). */
    stripeCustomerId?: string;
    /** When the first charge is made (ms); default now, charged at once. Later ones follow on the anchor day. */
    firstChargeAt?: number;
}
export interface StartScheduleCheckoutArgs<T> extends ScheduleBaseArgs<T> {
    /**
     * Who takes it: the app decides (for a new card, e.g. the cheaper of the two for the monthly
     * amount: payments.quote or cardProcessorFor). Stripe takes card or ach, PayPal card or paypal.
     */
    processor: Processor;
    method: Method;
    /** As for start: where the payer comes back to (Stripe adds session_id, PayPal token), and where they turned back to. */
    returnPath: string;
    cancelPath: string;
    /** embedded (default): on the app's page (StripeEmbeddedCheckout, PaypalButtons or PaypalCardPayment); redirect: the processor's page. */
    ui?: StartUi;
    /** As for start: with ui: 'onPage', the checkout the payer's last press started, reused while nothing that matters changed. */
    replaces?: string;
    /** As for start: what the payer's page showed at the press; refused (code 'quote_changed') unless processor and amountCents match it. */
    shown?: Shown;
    expiresAt?: number;
    limitKey?: string;
    stripeCustomerId?: string;
}
export interface StartOnPageArgs<T> extends Omit<StartArgs<T>, 'ui' | 'shown'> {
    /**
     * What the payer's page showed at the press: OnPagePayment's start args carry it (processor and totalCents). The start
     * is refused, with code 'quote_changed' and a sentence for the payer, unless processor and amountCents (priced on the
     * server with payments.quote) are what it showed, so no one is charged a total they weren't shown.
     */
    shown: Shown;
    /**
     * A schedule's first payment instead of a one-off: whose method it saves (owner), the day of the month and a Stripe
     * Customer to adopt, as for startScheduleCheckout. Its ref, purpose, description, payer, amount and context are the press's.
     */
    schedule?: {
        owner: Ref;
        anchorDay?: number;
        stripeCustomerId?: string;
    };
}
/**
 * One on-page start for a whole attempt to pay for one thing (one ref): a one-off, or a schedule's first payment.
 * Switching between them, or changing the amount or method, is another press with replaces, under the same ref and
 * purpose, so the reuse, double-press and dead-start rules of start apply across the switch, and the first payment in
 * the chain to settle is the one paid.
 */
export declare function startOnPage<T>(p: Payments, ctx: RunActionCtx, args: StartOnPageArgs<T>): Promise<StartedOnPage & {
    scheduleId?: string;
}>;
export declare function startSchedule<T>(p: Payments, ctx: SchedulerCtx, a: StartScheduleArgs<T>): Promise<{
    scheduleId: string;
    checkoutId: string | null;
}>;
export declare function startScheduleCheckout<T>(p: Payments, ctx: RunActionCtx, a: StartScheduleCheckoutArgs<T>): Promise<(StartedRedirect | StartedEmbedded | StartedOnPage) & {
    scheduleId: string;
}>;
/** The hourly run (worker().schedules): every due schedule of this app is charged, or one when given. */
export declare function runSchedules(p: Payments, ctx: SchedulerCtx, o?: {
    scheduleId?: string;
}): Promise<{
    charged: number;
    errors: number;
}>;
/**
 * The payer gives a schedule a new method: a Stripe PaymentMethod (`paymentMethodId`, from StripeSaveMethod, checked
 * as the schedule owner's and recorded) or a PayPal setup token (`paypalSetupTokenId`, saved to the owner's vault as for
 * savePaypalMethod), and the schedule is switched to it in the same call, with a new amount when the app recomputes a fee.
 * Limited per schedule (else per signed-in user or limitKey), before anything is asked of a processor.
 */
export declare function changeScheduleMethod(p: Payments, ctx: RunActionCtx, a: {
    scheduleId: string;
    paymentMethodId?: string;
    paypalSetupTokenId?: string;
    amountCents?: number;
    by?: string;
    limitKey?: string;
}): Promise<ScheduleView>;
export declare function updateSchedule(p: Payments, ctx: RunMutationCtx, a: {
    scheduleId: string;
    amountCents?: number;
    paymentMethodId?: string;
    stripeCustomerId?: string;
    anchorDay?: number;
    description?: string;
    by?: string;
}): Promise<ScheduleView>;
export {};
//# sourceMappingURL=schedules.d.ts.map