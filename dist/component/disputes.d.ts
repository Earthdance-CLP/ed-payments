export declare const record: import("convex/server").RegisteredMutation<"public", {
    reason?: string | undefined;
    amountCents?: number | undefined;
    lost?: boolean | undefined;
    outcome?: string | undefined;
    status: "opened" | "closed";
    now: number;
    paymentRef: string;
    processor: "stripe" | "paypal";
    disputeId: string;
}, Promise<"foreign" | "recorded">>;
//# sourceMappingURL=disputes.d.ts.map