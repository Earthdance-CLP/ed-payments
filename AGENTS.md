# Rules for apps that use @earthdance/payments

For people and coding agents working in an app's `convex/` folder. Copy this section into the app's
own `AGENTS.md` / `CLAUDE.md`, or point to it there: `node_modules/@earthdance/payments/AGENTS.md`.
The README has the "Adopt in 5 steps" set-up, `docs/api.md` the API and `docs/upgrading.md` what changed in each release.

1. **Never call Stripe or PayPal yourself.** No `api.stripe.com`, `paypal.com`, `stripe` npm package or
   processor SDK in the app's server code. Every payment, saved method, retry, refund, webhook and
   reconciliation goes through the library, which owns the keys, idempotency, retries and the records.
   If the library can't do something you need, add it to the library. In the browser, use the
   library's React components for every Stripe or PayPal form; don't load Stripe.js or
   `@stripe/react-stripe-js` yourself.
2. **Never store card or bank data.** No card numbers, CVCs, bank account numbers or client secrets in
   any table, log or error. Keep only what the library hands back (checkout ids, payment method ids,
   labels like "Visa •••• 4242").
3. **Price on the server, before `start` or `chargeSaved`.** The amount comes from your own records in
   the action or mutation that starts the payment, never from the browser. The `context` you pass is
   for the callbacks; it is checked against your context validator, but it is not a price.
4. **Every money change goes through the ledger.** Refunds are `requestRefund` / `sendRefund` /
   `markRefundedManually` (or the admin page from `adminApi`), never a field you set yourself. What a
   payment means for your records (an order, a bid paid, an item refunded) happens in the callbacks,
   which run inside the library's transaction: write your rows there, and return `{ refuse }` from
   `paid` (or throw) when the sale can't happen, so the money is owed back.
   **One payment per thing:** a `ref` with its `purpose` is one thing, paid once. `start` and `startScheduleCheckout`
   refuse a thing already paid, on its way or waiting for its payer to confirm micro-deposits ("This is already paid."; a schedule's paid first payment stops counting once that schedule is cancelled or lapses, so a member can rejoin under the same ref) and take its open checkout as `replaces`, so two
   tabs or a reload can't pay twice. Give each order, registration or gift its own ref, never one that many payments
   share (an offering sold more than once: pass `ref: { type, prefix }` and the library makes one per attempt, keeping
   it across presses of the same payer; `forRefPrefix` lists them); to pay in parts, name the part in `purpose` (`rentalDeposit` /
   `rentalFinal` on one ref) or use a ref per part. Still refuse in `paid` what your records say is paid: that is the backstop.
5. **One instance, all callbacks.** `definePayments(...).withCallbacks(...)` once, in `convex/payments.ts`.
   Every callback is required, even if it only logs, except `verifying`, which only an app that passes
   `bankVerification: 'microdeposits'` needs, and `abandoned` (a checkout nobody paid was given up on, with `reason`
   `expired`, `cancelled` or `replaced`, information only: act whenever it is the checkout your records hold as the
   latest for the thing, whatever the reason, since a replacing start can fail). Use `payments.args.*` as their `args`.
6. **Who may do what is the app's.** Gate your own actions (`setupPaymentMethod`, `setupPaypalMethod`,
   `savePaypalMethod`, `removeSavedMethod`, `chargeSaved`, `retryOnSession`, `retryWithPaypal`, and every schedule function, `changeScheduleMethod` included) with your own login, and the reads too (`timeline`, `forRef`, `refundsFor`: what a payer paid and why it failed is for staff); the admin functions go through `authorize.admin` (and `authorize.request` for those who may only ask for refunds, `authorize.stepUp` for a second check before a refund is approved or sent).
   A `stripeCustomerId` passed to adopt an existing Customer must come from your own records, never
   from the browser: the library records it as that owner's for good. `authorize.stepUp` is a query: it can
   say "checked recently" (your own record of a passkey a few minutes ago), not spend a one-time proof, and it
   guards approving and sending a refund only.
   **Rate limits for signed-out payers:** pass `limitKey` (your session id, or a device fingerprint you keep)
   to `start`, `startOnPage`, `startScheduleCheckout` and the saved-method entries. Without it the payer's own
   key is the email they typed, which anyone can vary, so only the shared per-minute cap stands between a script
   and every real payer's starts.
7. **Webhooks with the CLI.** Register them with `npx ed-payments webhooks`, not by hand, and run it
   again after upgrading the library.
8. **Test through the fakes.** `registerPayments(t)` from `@earthdance/payments/test`; don't mock
   `fetch` or a processor SDK yourself. Use test keys and `PAYMENTS_MODE` unset everywhere but production.
9. **Use the React package for the return page and the admin page** (`@earthdance/payments/react`)
   rather than writing your own: `useCheckoutReturn(api.payments.completeReturn, { processor, token })`
   asks once and gives a state for you to word; `<PaymentsAdminPage api={api.paymentsAdmin} />` does
   refunds (partial ones checked against what is left), approvals and issues. Add
   `@source '../node_modules/@earthdance/payments/dist';` to your CSS. Never show a refund or payment
   as done before the server says so.
10. **Paying on your own page:** use `<OnPagePayment>` for the whole payment step (the tabs, the card fields of the
    quoted processor, PayPal's button, the fallback, `replaces`): give it your tabs' words, `quoteInputs` (export it from
    `publicApi()`; the page quotes with the server's rates, so never give the page its own copy of them), a
    `start({ method, processor, totalCents, replaces })` around `startOnPage` (args `onPageStartArgs`) that prices with
    `payments.quote` and passes `shown: { processor, totalCents }` (the library refuses a price the payer wasn't shown;
    don't compare it yourself), and a `startRedirect` for the fallback that passes `shown` too. Don't build your own tabs,
    card-field swap or `replaces` ref beside it. For a part of it only, `<StripeOnPagePayment>` / `<PaypalOnPagePayment>`
    whose `start` calls your action around `startOnPage(ctx, { ..., replaces, shown, schedule? })` at the press (pass the
    `checkoutId` your last press got as `replaces`; never start when the form opens). Word a tab's button (and hint) from its
    quote, `submitLabel: ({ totalCents }) => …`, the total the press sends as `shown`, not from a sum of your own. Refuse with
    `refuse(message, data?)` from `@earthdance/payments` (in `start`, `onSaved`, a setup token): it throws the `ConvexError`
    the components show the words of; any other error shows as their own sentence. Keep one `ref` for the whole
    attempt (one-off or monthly, any amount or method): don't make a new ref per change, don't keep your own
    replaced-press or dead-start handling, and record the amount, method and frequency from the callbacks, as the
    library pays only the first payment of a chain of presses and owes the rest back. Price with `payments.quote`. Or `start(ctx, { ..., ui: 'embedded' })`, then `<PaypalButtons>` or
    `<StripeEmbeddedCheckout>` with the returned `embedded`; never load PayPal's or Stripe's scripts
    yourself or capture from the browser. Give them an `onFallback` that starts the same purchase as a
    redirect, so a blocked script never strands the buyer. When the buyer leaves the payment step
    (Edit, or the fallback), close the started checkout with `publicApi().cancelCheckout`. One waiting on micro-deposits stays
    open unless you pass `verifying: true`: do that only from a button that says the payer gives that payment up.
11. **Saving for later in PayPal's vault:** `setupPaypalMethod` in your action, `<PaypalCardFields>` or
    `<PaypalSaveButton>` with the setup token, then `savePaypalMethod` with the id `onSaved` gives you;
    store only the returned `paymentMethodId` (`paypal:…`). Pick where a new card goes with
    `quote` (or `cardProcessorFor(amount, { coverFee })`, the same answer), not by hand; to offer a saved method, `savedMethods({ owner, forAmountCents })`
    gives the usable ones cheapest first. Don't branch on the `paypal:` prefix: `chargeSaved` knows a PayPal method itself. Before `removeSavedMethod`, check nothing of yours (an open
    bid) still relies on the method. Never send card numbers to your server: Card Fields keep them in PayPal's frames.
12. **Repeating charges are schedules.** Never write your own cron that calls `chargeSaved` every month:
    `startSchedule` (a saved method) or `startScheduleCheckout` (a first payment that saves it) and the
    exported `worker().schedules` own the dates, the idempotency keys, the retries (3, 5, 7 days, then
    lapsed; hard declines at once) and processor-side removal. **One live schedule per thing** (your `ref` and
    `purpose`): `startSchedule` again returns the schedule already there when every field matches (a double
    submit charges once) and refuses otherwise ("This already has a schedule."); `start` and `startScheduleCheckout`
    for a thing with a schedule are refused as paid, and `startSchedule` is refused for a thing a one-off paid ("This is
    already paid.") or while a checkout for it is open. A lapsed or cancelled schedule frees the thing (a new start or
    schedule may take it); a lapsed one can be resumed only while nothing else has. A second schedule on one ref needs its own purpose. The processor for a new card is yours to
    choose (`quote` on the monthly amount) and pass in. Record a period in `scheduleCharged`, send
    the failed-charge email from `scheduleFailed` on `attempt === 1` (and staff on `final`), and confirmations
    from `scheduleChanged`. Changes go through `updateSchedule` / `pauseSchedule` / `resumeSchedule` /
    `cancelSchedule`, and a new method through `changeScheduleMethod` (saves it and switches in one call; show
    the schedule's `methodLabel`, don't keep your own copy), after your own check that the caller may (e.g. a signed link).

13. **Saving with Stripe, or paying a retry:** show the form first and create the intent on submit.
    Use `<StripeSaveMethod>` (its `createSetupIntent` calls your action around `setupPaymentMethod`) or
    `<StripeRetryPayment>` (its `createPayment` calls your action around `retryOnSession`). Never call
    `setupPaymentMethod` or `retryOnSession` when a form opens: each call makes an intent at Stripe and
    counts against the rate limit, even if the buyer walks away. The page Stripe may redirect back to
    checks its address before loading the form: `checkoutReturnToken` then `useCheckoutReturn` for a
    payment, `useStripeSetupReturn` for a saved method. The forms don't read a return themselves.
