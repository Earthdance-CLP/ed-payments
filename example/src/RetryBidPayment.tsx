// The retry page: a bidder whose saved card was declined pays on the page. OnPagePayment's retry mode shows
// Stripe's Payment Element for the amount at once and asks shop.retryBidPayment (payments.retryOnSession)
// for the PaymentIntent only when they press Pay, or PayPal's button, whose press asks shop.retryBidWithPaypal
// (payments.retryWithPaypal); the outcome is recorded by the library's callbacks.
// Back from a redirect (?payment_intent=), or sent here because a lost connection hid whether they paid, the page shows the return instead of the form: retryBidPayment
// refuses a bid already paid, which is what a payer just back from paying would otherwise see.
import { dollars } from '@earthdance/payments/core'
import { checkoutReturnToken, type CheckoutReturnState, CheckoutVerifying, OnPagePayment, useCheckoutReturn } from '@earthdance/payments/react'
import { useAction } from 'convex/react'
import { useState } from 'react'
import { api } from '../convex/_generated/api.js'
import type { Id } from '../convex/_generated/dataModel.js'

const STRIPE_PUBLISHABLE_KEY = 'pk_test_example'
const PAYPAL_CLIENT_ID = 'example-paypal-client-id'

export function RetryBidPayment({ bidId, amountCents }: { bidId: Id<'bids'>; amountCents: number }) {
  const [back] = useState(() => checkoutReturnToken(window.location.search))
  return back ? <RetryReturn back={back} /> : <RetryForm bidId={bidId} amountCents={amountCents} />
}

/** This page without what Stripe or PayPal added to its address, keeping the app's own parameters. */
function formAgainUrl() {
  const url = new URL(window.location.href)
  for (const added of ['payment_intent', 'payment_intent_client_secret', 'redirect_status', 'token', 'PayerID']) url.searchParams.delete(added)
  return url.pathname + url.search
}

// Keyed by every state, so a new one fails the typecheck here instead of reading as "try again" to someone who paid.
const RETURNED: Record<Exclude<CheckoutReturnState, 'verifying'>, string> = {
  checking: 'Confirming your payment…',
  paid: 'Paid, thank you.',
  processing: 'Your bank payment is on its way; it takes a few business days to clear.',
  refund_needed: 'Your payment arrived, but this bid could no longer be paid. You’ll be refunded in full; please don’t pay again.',
  failed: 'The payment didn’t go through. Nothing was charged.',
  cancelled: 'Nothing has been paid so far.',
  error: 'We couldn’t confirm this payment just now, so we don’t know yet whether you paid. Please check again before paying again.',
}

// Whichever processor it came back from: PayPal's buttons may return here too (?token=).
function RetryReturn({ back }: { back: { processor: 'stripe' | 'paypal'; token: string } }) {
  const result = useCheckoutReturn(api.payments.completeReturn, back)
  if (result.state === 'verifying') return <CheckoutVerifying verification={result.verification} />
  return (
    <p>
      {RETURNED[result.state]} {(result.state === 'failed' || result.state === 'cancelled') && <a href={formAgainUrl()}>Try again</a>}
      {result.state === 'error' && result.reason === 'request_failed' && <button onClick={result.retry}>Check again</button>}
    </p>
  )
}

function RetryForm({ bidId, amountCents }: { bidId: Id<'bids'>; amountCents: number }) {
  const retry = useAction(api.shop.retryBidPayment)
  const retryWithPaypal = useAction(api.shop.retryBidWithPaypal)
  const [outcome, setOutcome] = useState<'succeeded' | 'processing' | null>(null)
  if (outcome) return <p>{RETURNED[outcome === 'succeeded' ? 'paid' : 'processing']}</p>
  const label = `Pay ${dollars(amountCents)}`
  return (
    <OnPagePayment
      stripePublishableKey={STRIPE_PUBLISHABLE_KEY}
      paypalClientId={PAYPAL_CLIENT_ID}
      completeReturn={api.payments.completeReturn}
      tabs={[
        { method: 'card', label: 'Card or bank account', submitLabel: label },
        { method: 'paypal', label: 'PayPal', submitLabel: label },
      ]}
      retry={{ amountCents, start: ({ method }) => (method === 'paypal' ? retryWithPaypal({ bidId }) : retry({ bidId })), onPaid: setOutcome }}
    />
  )
}
