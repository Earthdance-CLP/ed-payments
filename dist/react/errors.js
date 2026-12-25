import { ConvexError } from 'convex/values';
/** A ConvexError's words: its data when a string, else its data's message; null when it has neither. */
function convexWords(err) {
    const data = err.data;
    if (typeof data === 'string')
        return data;
    return typeof data?.message === 'string' ? data.message : null;
}
/**
 * The sentence a payer reads under a payment button: a ConvexError's own words (the app's refusals and the library's),
 * else `fallback`. Any other error is Convex's wire text in production ("[CONVEX A(…)] [Request ID: …] Server Error") or an
 * internal sentence in dev, neither fit for a payer, so it goes to the console instead.
 */
export function payerMessage(err, fallback) {
    const words = err instanceof ConvexError ? convexWords(err) : null;
    if (words)
        return words;
    console.warn('payments:', err);
    return fallback;
}
/** A message fit to show an admin: the ConvexError's own message, else the Error's, else `fallback`. */
export function adminMessage(err, fallback = 'Something went wrong.') {
    if (err instanceof ConvexError)
        return convexWords(err) ?? fallback;
    if (!(err instanceof Error) || !err.message)
        return fallback;
    // Uncaught server errors arrive as "[CONVEX M(fn)] [Request ID: …] Server Error\nUncaught Error: <message>\n  at …".
    return err.message.replace(/^.*Uncaught Error:\s*/s, '').split('\n')[0] || fallback;
}
/**
 * @deprecated Renamed adminMessage (for admin pages); payer pages use payerMessage.
 * remove-after: 2027-03-01 once ed-market imports adminMessage instead of errorMessage.
 */
export const errorMessage = adminMessage;
//# sourceMappingURL=errors.js.map