# 0002. Apps learn of an abandoned checkout through `onAbandoned`

Decided by Adam on 2026-12-02.
Status: accepted

## Context

The library abandons a checkout nobody paid (three hours after the press unless the app passes `expiresAt`, 24 hours for an on-session retry) and cancels the payment at the processor, but it didn't tell the app. ed-schedule ran its own 3-day timer for donations, and its other unpaid orders stayed `pending` forever.

## Decision

The library calls a new optional callback, `onAbandoned`, when it abandons a checkout; never for a `processing` one, and for a `verifying` one only when its payer or an admin gives it up (since 2026-12-24, ADR 0001). ed-schedule marks the order `abandoned` (and deletes an unpaid donation) only when the abandoned checkout is the order's latest, so a press that replaced an earlier checkout doesn't abandon the order. A payment arriving for an abandoned order is refused, and the money goes to staff to refund.

## Alternatives rejected

- A timer in each app: one clock per app, and each must know to skip payments waiting on verification.
- A 3-day expiry: keeps payments open at Stripe for no gain.
- Reviving an abandoned order when a late payment comes: needs a double-payment check for rentals and retreats.

## Consequences

One clock for every app and order kind. Orders must remember their latest checkout. ed-schedule's order cleanup in `cleanup.ts` goes away.
