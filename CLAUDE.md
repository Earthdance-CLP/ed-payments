# @earthdance/payments

Convex component + client that owns Earthdance's payment paths: Stripe and PayPal checkouts, saved
methods charged off-session, on-session retries, webhooks, refunds, disputes, the nightly comparison.
`README.md` has the design, host set-up and releasing, `docs/api.md` the API, `docs/upgrading.md` the upgrade notes
(changes apps act on go under its "Unreleased"); `AGENTS.md` is the rules shipped to
apps that use it. The plans it was built from are ed-schedule's `payments_library_plan.md` (v0.1) and
the v0.2 plan ("own all payment paths, bids included").

- `npm run check` before committing (build first; the example app typechecks through `dist`). It runs `npm run knip`
  (unused files, exports and dependencies; `knip.jsonc` names the Convex function modules as entries).
- `npm run test:sandbox` with test keys (`ED_PAYMENTS_SANDBOX_ENV=<env file>`) after changing wire code.
- After changing component functions or schema: `npm run build:codegen` and commit `src/component/_generated`.
- Formatting is Prettier's (no semicolons, single quotes, 200 columns). Imports inside `src` use `.js` extensions.
- `core` imports nothing from Convex. `component` has no network access, no secrets, no routes, no crons.
  The client runs in the host's actions and does the network calls with the secrets the host passes.
  Nothing here may assume an app's login, router or framework: ed-market and ed-schedule both use it.
- `src/react` is browser code: it imports pure `core` modules and only types from `client`. No UI
  library: its own primitives in `ui.tsx`, with shadcn token classes. Its tests run in happy-dom
  (`// @vitest-environment happy-dom`); `example/src` shows and typechecks every piece.
- Never `v.id()` of an app table: app rows are `ref: { type, id }` strings. Amounts are integer cents, USD only.
- No processor SDKs: Stripe and PayPal through `fetch`, so everything runs in Convex's default runtime.
  Look up the processors' current docs for every request shape; a new object the library reads gets a
  captured fixture and a line in `src/testing/contract.test.ts`.
- Every new event the library handles goes in `STRIPE_EVENTS` / `PAYPAL_EVENTS` (the CLI registers those), and in `core/timeline.ts`'s reductions if it is about a payment.
- Every new public entry is rate-limited and gets a row in `src/client/api.test.ts`'s refusal table.
- No `any`, no `@ts-ignore`, no lint suppression without a reason, no `.only` / `.skip`. Mark one-off
  code `remove-after: YYYY-MM-DD` with what to check.
- Never use live processor keys in tests or fixtures; fixtures are scrubbed of personal data, account and key ids, client secrets.
- Comments explain why, in plain sentences.
- Release only with `npm run release -- X.Y.Z`; never commit `dist` on a branch.

## Where things are

- Facade: `src/client/index.ts` (`Payments`; its doc blocks are the API docs, a module function behind one says "See Payments.x"; the client modules call each other directly, not through `Payments`); hosted checkouts: starting `src/client/hosted.ts` (re-exports the rest), settling `hostedSettle.ts`, the return page and `cancel` `hostedReturn.ts`, reuse and replacing `hostedReuse.ts`; refunds `src/client/refunds.ts` + `src/component/refunds.ts` (which row a processor's refund is: `refundMatch.ts`); sweep `src/client/sweep.ts`
- On-page presses and one payment per thing (replaces, reuse, chains): `hosted.ts` `start` / `beginScheduleFirst` (one `begin` behind both) + `hostedReuse.ts` `reuseOrClose` / `reopen` + `src/component/checkouts.ts` `createForRef` (the registered functions; helpers `paidForRef` / `openForRef` / `paidElsewhere` / `chainOf` / `closeChain` / `counts` in `src/component/chain.ts`); `startOnPage` in `src/client/schedules.ts`; the picker in `src/react/onPagePayment.tsx`
- The PayPal button (script, press, capture, decline wording) for embedded, on-page and saving: `src/react/paypalButtons.tsx`; Stripe Payment Element: `src/react/usePaymentElement.ts` (mounting and in-place changes), the forms in `stripe.tsx`, Elements options and the Stripe.js types in `stripeElements.ts`, `useStripeSetupReturn` in `stripeSetupReturn.ts`
- Quote and fees: `src/core/fees.ts`
- Saved methods + off-session charges: `src/client/saved.ts` (`chargeNow`), recording one and which processor charges a method `src/client/offSession.ts` (`chargeOffSession`, `chargeTarget`); PayPal vault: `src/client/paypalVault.ts`
- Monthly schedules: `src/component/schedules.ts` (the registered functions; helpers in `scheduleView.ts` the view, `scheduleHelpers.ts` host callbacks and restart, `schedulePeriods.ts` a period's checkout, payment, failure and retry, `scheduleMethod.ts` the saved method) + `src/client/schedules.ts` (charging)
- Admin functions: `src/client/adminApi.ts` (`adminApi`, built by area: `refundsAdmin`, `issuesAdmin`, `checkoutsAdmin`, `chargesAdmin`; who may: `admin` / `requester` / `stepUp`); `publicApi` / `worker` in `src/client/api.ts`; admin page: `src/react/PaymentsAdminPage.tsx`
- Idempotency keys: refunds `core/keys.ts` `refundKey` (component and client both), off-session charges `chargeKey` "<app>:<key>",
  schedule charges "schedule-<id>-<period>[-n]" (`src/component/schedules.ts` `claim`)
- One schedule per thing: `src/component/scheduleHelpers.ts` `scheduleForThing`, used by `schedules.create`, `checkouts.createForRef`
  and `paidElsewhere`; declines and their codes: `src/core/declines.ts` (`declineOf`, `stripeDecline`)
- The sweep's scans: `checkouts.due` (waiting checkouts), `offSessionDue` (off-session charges by last try), `processingDue`
  (payments on their way and those waiting on micro-deposits, `verifying`, every six hours; neither ever expires); a schedule the worker can't charge: `schedules.chargeNotMade` (`schedule_error`)
- Checkout timeline (what processors said, facts only, ADR 0003): reduced in `src/core/timeline.ts`, kept by `record` (its own mutation after `events.finish`, called from `client/webhooks.ts` `once`) and read by `forRef` in `src/component/timeline.ts`, `Payments.timeline` with the dashboard link
- Fakes: `src/testing/fake{Stripe,Paypal}.ts`; every route they answer and every webhook they make has a line in
  `src/testing/contract.test.ts` (`drift` in `src/testing/drift.ts`)

## Money invariants (tests must cover any change to them)

- One payment per thing (an app's ref and purpose): a start (start, startScheduleCheckout, any ui) without replaces refuses a thing paid (not refunded in full) or on its way (a schedule's paid first payment stops counting once that schedule is cancelled or lapsed: scheduleEnded), and takes its open checkout as replaces, decided in the transaction that would make the new one (checkouts.createForRef). Off-session charges and retries keep their own keys and don't count. Paying in parts is a purpose per part or a ref per part.
- A second payment for the same retry chain, the same schedule period OR the same chain of presses (replaces) settles as refund_needed. In a chain of presses the first payment to settle is the one paid, even on a replaced checkout, and the others are closed. The app's onPaid refusing a second payment is the backstop.
- One live schedule per thing (app, ref, purpose): `startSchedule` again returns the thing's schedule when every field matches
  and refuses otherwise; `start` and `startScheduleCheckout` count a schedule for the thing as paid, and `startSchedule` refuses a thing a
  started payment paid (or is paying) or has open (`schedules.create`). A lapsed or cancelled one doesn't count; a lapsed one
  starts again (resume, a new method) only while nothing else has the thing (`takenFromLapsed` in `chain.ts`).
- A schedule's retries are the plain retry days after the period's first failure, for every decline kind: each later than the
  one before, and never sooner than an hour from now (`failPeriod`), so a period is never charged twice within the hour.
- A row the worker can't act on (a throw before a checkout exists, a processor 404) leaves the scanned range: pushed back with
  an issue opened (`schedule_error`), or closed (an expired checkout gone at the processor), never only logged.
- A processing payment is read again from the processor until it settles (the sweep, every six hours; by `paymentRef` when it has
  no `processorCheckoutId`, as a saved method's charge), and one gone there opens an issue and keeps its thing locked; only failStart's failed
  rows (`startFailedAt`) may become processing, so a late "processing" never revives a payment that failed.
- Webhook refusals are logged and raise an issue; nothing that affects money fails silently. A list read up to a page cap says
  `truncated` or throws; a search that can't be complete (PayPal's give-up) refuses rather than reading as "nothing paid".
- A refund's `processorRefundId` belongs to its current attempt; the earlier ones, in `formerRefundIds`, change nothing when a
  webhook or the comparison names them again (`whichRefund` in `src/component/refundMatch.ts`). A refund sent again is first
  looked for at the processor.
- An event that says a payment failed is checked against a fresh read before it fails one on its way: events come late and out of order.
- A `verifying` payment is closed only when its payer or an admin asks for that by name (`verifying: true`, `cancelVerifying`), after it is canceled at Stripe.
- State flags are fields, never `lastError` text.
- Index scans use cursors; a row that is skipped must leave the scanned range, so the sweep notes a row (`noteChecked`, refunds included) before it reads the processor.

## Errors

- Payer-facing components show only ConvexError data (`payerMessage`); anything else is the component's fallback sentence, the error to `console.warn`. `adminMessage` (wire text parsed) is for admin pages only.
- A host refuses a payer with `refuse(message, data?)` (`src/client/util.ts`, exported): the ConvexError those components show.
- Server side: `serverErrorText` (`src/client/util.ts`, exported; `errorText` is its deprecated alias) for lastError, issues and logs; the component's `hostCallbackError` (`src/component/lib.ts`) for a host callback's throw.

## Releasing

- After a release, update README "Status" and the install tag in "Adopt in 5 steps"; a hand-off note is per-task and is deleted when the task ends.
- Release from main only, after the stage branch is merged (v0.6.0 forked once).
