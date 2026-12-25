# 0003. The library keeps a timeline per checkout of what processors said, never their payloads

Decided by Adam on 2026-12-07 (ed-schedule's Orders page spec, `docs/specs/orders-page.md`).
Status: accepted

## Context

Staff answering "why did my payment fail?" or "where is my refund?" opened Stripe's or PayPal's dashboard, because the library kept only each webhook event's id, type, time and outcome (for de-duplication, 30 days), not what it said or which checkout it was about. ed-schedule's Orders page needs each order's history: what the processor reported, when, and a link to the payment there.

## Decision

The library keeps a `timeline` row for each processor event about one of the app's checkouts: the event's id, type and time, a short kind (`paid`, `pending`, `approved`, `failed`, `expired`, `refunded`, `refund_pending`, `refund_failed`, `reversed`, `disputed`, `dispute_closed`) and only these facts: amount, fee, decline code and reason, why a payment waits, a reason in words (a reversal's), refund id, and a dispute's id, status, reason and outcome. `core/timeline.ts` reduces each event to them before anything is stored. The raw payload is never kept: it carries billing names, emails, addresses and card details (brand, last four, fingerprints). Rows live as long as their checkout (forever for a paid one; deleted with an abandoned or failed one at cleanup). `payments.timeline(ctx, ref)` reads one thing's checkouts, newest first, each with its rows and a link to the payment in Stripe's dashboard or on PayPal; a read cut by its caps (50 checkouts, 100 rows each) says `truncated`. A hosted Stripe checkout keeps its session's events only (its PaymentIntent's failures and waits on the payer too), as both say paid. The row is written in its own mutation after the event is marked handled: a failure there is logged and never undoes or repeats the payment's handling. The nightly cleanup deletes at most 1000 timeline rows a run.

## Alternatives rejected

- Keeping the payloads and reducing them when read: personal data kept forever that no page needs, hard to remove once kept, and a breach's worth of addresses and card details.
- Asking the processor for a payment's history when a page opens: a network call per drawer, PayPal's search is slow and partial, and nothing comes back for events about refunds and disputes in one call.
- Extending the `events` table: it is a 30-day de-duplication record, read by event id; a history kept with its checkout needs another life and another index.

## Consequences

A one-way door: a fact not kept now can't be recovered later for past payments, so adding one (say, a card's brand) means it shows only from then on. Checkouts paid before v0.16.0 have no timeline (nothing is rebuilt); they keep their dashboard link. Every new event the library handles needs its reduction in `core/timeline.ts` or it is left out of the timeline.
