import { type Method, type Ref } from '../core/types.js';
import type { Payments, RunActionCtx, StartArgs, StartedEmbedded, StartedOnPage, StartedRedirect } from './index.js';
/** @internal Another press already replaced the checkout named in replaces: the one that did, to decide from again. */
export interface Replaced {
    replacedBy: string;
}
/**
 * How many times a start starts over when createForRef hands it another checkout instead of making one: the checkout a
 * press racing this one made in its place, or the thing's open checkout (one payment per ref and purpose). A bound on
 * races lost, not on a chain's length: latest() follows the chain to its end (MAX_CHAIN in the component) before each try.
 */
export declare const MAX_START_OVERS = 4;
/** @internal What a press says when it can't catch up with the presses after it. */
export declare const STALE_PRESS = "This payment was changed in another tab or press. Please reload the page and try again.";
/** @internal start for a one-off: a checkout another press already replaced is followed to the one that replaced it. */
export declare function start(p: Payments, ctx: RunActionCtx, args: StartArgs<unknown>): Promise<StartedRedirect | StartedEmbedded | StartedOnPage>;
/** What a schedule's first payment adds to a start: the schedule and period it pays, and the payer's customer at the processor, so the method that pays is saved with it. */
export interface ScheduleFirst {
    scheduleId: string;
    schedulePeriod: string;
    stripeCustomerId?: string;
    paypalCustomerId?: string;
}
/** @internal One try of a schedule's first payment (startScheduleCheckout): begin with the schedule it starts. */
export declare function beginScheduleFirst(p: Payments, ctx: RunActionCtx, a: StartArgs<unknown> & {
    ref: Ref;
}, save: ScheduleFirst): Promise<StartedRedirect | StartedEmbedded | StartedOnPage | Replaced>;
/** A Stripe bank payment the app let fall back to micro-deposits; one that saves its method for a schedule stays instant. */
export declare const microdeposits: (a: Pick<StartArgs<unknown>, "processor" | "method" | "bankVerification">, saves: boolean) => boolean;
/** What the processor is asked for a checkout's row, by the press that made it and by one that finds it still starting (resume). */
interface Asked {
    checkoutId: string;
    args: StartArgs<unknown>;
    returnUrl: string;
    cancelUrl: string;
    expiresAt: number;
    now: number;
    /** Only for a schedule's first payment: given at all, the method that pays is saved for it. */
    save?: {
        stripeCustomerId?: string;
        paypalCustomerId?: string;
    };
}
export declare function startStripe(p: Payments, { checkoutId, args: a, returnUrl, cancelUrl, expiresAt, now, save }: Asked): Promise<{
    id: string;
    onPage: {
        processor: "stripe";
        clientSecret: string;
        returnUrl: string;
    };
    embedded?: undefined;
    url?: undefined;
} | {
    id: string;
    embedded: {
        processor: "stripe";
        clientSecret: string;
    };
    onPage?: undefined;
    url?: undefined;
} | {
    id: string;
    url: string;
    onPage?: undefined;
    embedded?: undefined;
}>;
/** The PayPal order for a checkout: on the app's page (embedded, onPage) or PayPal's, saving its method for a schedule. */
export declare function createPaypalOrder(p: Payments, ctx: RunActionCtx, o: {
    checkoutId: string;
    description: string;
    amountCents: number;
    method: Method;
    returnUrl: string;
    cancelUrl: string;
    onAppPage: boolean;
    requestId: string;
    payerName?: string;
}, save?: {
    paypalCustomerId?: string;
}): Promise<import("../core/paypal.js").PaypalOrder>;
/** What PayPal's buttons or Card Fields need for an order. An order that saves its method names it, so only that kind of button can pay it. */
export declare function paypalPayment(p: Payments, orderId: string, returnUrl: string, saves: {
    method: Method;
} | null): {
    processor: "paypal";
    orderId: string;
    clientId: string;
    returnUrl: string;
} | {
    only: "paypal" | "card";
    processor: "paypal";
    orderId: string;
    clientId: string;
    returnUrl: string;
};
export declare function startPaypal(p: Payments, ctx: RunActionCtx, { checkoutId, args: a, returnUrl, cancelUrl, save }: Asked): Promise<{
    id: string;
    onPage: {
        processor: "paypal";
        orderId: string;
        clientId: string;
        returnUrl: string;
    } | {
        only: "paypal" | "card";
        processor: "paypal";
        orderId: string;
        clientId: string;
        returnUrl: string;
    };
    embedded?: undefined;
    url?: undefined;
} | {
    id: string;
    embedded: {
        processor: "paypal";
        orderId: string;
        clientId: string;
        returnUrl: string;
    } | {
        only: "paypal" | "card";
        processor: "paypal";
        orderId: string;
        clientId: string;
        returnUrl: string;
    };
    onPage?: undefined;
    url?: undefined;
} | {
    id: string;
    url: string;
    onPage?: undefined;
    embedded?: undefined;
}>;
export { paypalSavedArgs } from './hostedSettle.js';
export { completeReturn, cancel } from './hostedReturn.js';
export { reuseOrClose } from './hostedReuse.js';
//# sourceMappingURL=hosted.d.ts.map