/**
 * The sentence a payer reads under a payment button: a ConvexError's own words (the app's refusals and the library's),
 * else `fallback`. Any other error is Convex's wire text in production ("[CONVEX A(…)] [Request ID: …] Server Error") or an
 * internal sentence in dev, neither fit for a payer, so it goes to the console instead.
 */
export declare function payerMessage(err: unknown, fallback: string): string;
/** A message fit to show an admin: the ConvexError's own message, else the Error's, else `fallback`. */
export declare function adminMessage(err: unknown, fallback?: string): string;
/**
 * @deprecated Renamed adminMessage (for admin pages); payer pages use payerMessage.
 * remove-after: 2027-03-01 once ed-market imports adminMessage instead of errorMessage.
 */
export declare const errorMessage: typeof adminMessage;
//# sourceMappingURL=errors.d.ts.map