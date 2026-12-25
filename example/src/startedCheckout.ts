// The on-page checkout this browser tab last started for a kind of thing (a membership). The payer may come back to a fresh
// page, and only the one who started a checkout is told its id, so the page that starts it keeps it for the return page's
// cancelCheckout. Checkouts on the processor's page aren't kept: Stripe can't cancel their bank payments.
const key = (refType: string) => `checkout:${refType}`

export const keepCheckout = (refType: string, checkoutId: string) => window.sessionStorage.setItem(key(refType), checkoutId)
export const forgetCheckout = (refType: string) => window.sessionStorage.removeItem(key(refType))
export const keptCheckout = (refType: string) => window.sessionStorage.getItem(key(refType))
