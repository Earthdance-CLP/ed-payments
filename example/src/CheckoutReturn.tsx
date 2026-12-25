// The page the buyer comes back to (shop.ts sends them to /items/:id/thanks, membership.ts to /membership/thanks). Stripe adds session_id
// to the address, PayPal adds token; checkoutReturnToken reads either from the app's own router (plain
// URL here), and the app owns every word shown. Safe to reload: the library is asked again and answers the same.
import { CheckoutVerifying, checkoutReturnToken, type CheckoutReturnState, useCheckoutReturn } from '@earthdance/payments/react'
import { useState } from 'react'
import { api } from '../convex/_generated/api.js'
import { keptCheckout } from './startedCheckout.js'

const MESSAGES: Record<Exclude<CheckoutReturnState, 'checking' | 'error' | 'verifying'>, string> = {
  paid: 'Your payment went through. A confirmation email is on its way.',
  processing: 'Your bank transfer is on its way. It takes a few days; you’ll get an email when it arrives.',
  refund_needed: 'Sorry, this item was gone by the time your payment went through. You’ll be refunded in full.',
  failed: 'The payment didn’t go through. Nothing was charged.',
  cancelled: 'Nothing was paid. You can try again from the item’s page.',
}

export function CheckoutReturn() {
  const [back] = useState(() => checkoutReturnToken(window.location.search))
  const result = useCheckoutReturn(api.payments.completeReturn, back ?? { processor: 'stripe', token: null })

  if (result.state === 'checking') return <p>Confirming your payment…</p>
  if (result.state === 'error')
    return (
      <p>
        We couldn’t confirm this payment just now. If you paid, you’ll get an email shortly.
        {result.reason === 'request_failed' && <button onClick={result.retry}>Check again</button>}
      </p>
    )
  // A bank payment waiting for two small deposits: the library's words, with Stripe's link and the deadline. One who paid on
  // the app's own form (JoinOnPage.tsx) and won't wait cancels it there (asked twice); retry then asks how it stands, and the page says so ('cancelled', if it was).
  if (result.state === 'verifying') {
    const checkoutId = keptCheckout(result.ref.type)
    return (
      <CheckoutVerifying
        verification={result.verification}
        words={{ heading: 'Almost there: waiting for your bank check' }}
        giveUp={checkoutId ? { cancelCheckout: api.payments.cancelCheckout, checkoutId, onDone: result.retry } : undefined}
      />
    )
  }
  return (
    <p>
      {MESSAGES[result.state]} <a href={result.ref.type === 'membership' ? '/membership' : `/items/${result.ref.id}`}>Back</a>
    </p>
  )
}
