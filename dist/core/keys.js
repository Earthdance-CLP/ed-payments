/**
 * The idempotency key of a refund's send: the same for every repeat of one attempt, a new one only for a new attempt after
 * the processor refused one. The component makes it (refunds.begin), and the client remakes it to check a refund again
 * (recheckRefund), so both use this one: a key that drifted would resend under a key the processor never saw.
 */
export const refundKey = (refundId, attempts) => (attempts ? `refund-${refundId}-${attempts}` : `refund-${refundId}`);
//# sourceMappingURL=keys.js.map