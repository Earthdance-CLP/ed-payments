# 0001. A bank payment waiting on micro-deposits has its own status, `verifying`

Decided by Adam on 2026-12-02.
Status: accepted

## Context

Bank payments have been instant-only (`verification_method: 'instant'`) so that nothing waits days, which turns away payers whose bank Stripe can't connect to. With micro-deposits, Stripe holds the payment in `requires_action` for up to 10 days while the payer confirms two small deposits. Neither `pending` (which the sweep cancels after 24 hours) nor `processing` (money moving) describes that.

## Decision

Micro-deposits are an option on each `start` / `startOnPage` call (`bankVerification`), instant-only by default; saving a bank account for later stays instant-only. A checkout waiting on micro-deposits gets the status `verifying`, keeping Stripe's verification link and the date the deposits arrive. The library learns of it from `payment_intent.requires_action` and tells the app through a new callback, `onVerifying`. The sweep doesn't expire it; it re-reads it every few hours and fails it (`onFailed`, reason `verification_expired`) once Stripe gives up after 10 days. The return page and the admin page show it.

## Alternatives rejected

- Keep `pending` with a field: every reader of `pending` would have to learn to skip it.
- Report it as `processing`: wrong, no money is moving, and apps would show "on its way".
- Instant-only for good: turns away payers whose bank isn't supported.

## Consequences

A new status in the component's schema and in every app's code that switches on status; an app that turns micro-deposits on needs a matching state of its own. Webhooks must be registered again for the new event.

Amended 2026-12-24 (Adam): the payer or an admin may give up a `verifying` payment to pay another way, only by asking for exactly that (`cancelCheckout({ verifying: true })`, `cancelVerifying`). It is canceled at Stripe before it is closed, and nothing has been debited by then. A new start on its own still refuses. This works for payments made on the app's own page; Stripe has no way to cancel one made on its hosted page once the account is typed in, so that one is refused and runs to its deadline.

Revisit if Stripe changes how micro-deposit verification ends.
