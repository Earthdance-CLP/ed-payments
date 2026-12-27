# Upgrade notes

What changed in each release, and what an app that uses the library has to do about it. Newest first.

## v0.17.1

Nothing to do.

- **Processor scripts that fail at once:** a script that failed while it was being added to the page (in happy-dom, always) threw
  "Cannot access 'p' before initialization" as an uncaught error, which fails a Vitest run whose tests all pass. It is now an
  ordinary failed load, forgotten so the next mount tries again.

## v0.17.0

Fixes from the 2026-12-24 audit. Nothing breaks an app's typecheck or needs a migration (new fields are optional), but check the
retry page if you wrote your own.

- **Refunds sent again:** a refund that failed at the processor and was sent again could be marked failed once more by news of its
  first attempt, telling the app `reversed` and inviting a second, real refund. Each attempt's refund is now kept apart, and
  before a refund is sent again the processor is asked whether it already made it.
- **Late events:** an old "payment failed" no longer fails a bank payment on its way (Stripe is read again first; PayPal's
  must be the checkout's current order), and a dispute's late "opened" no longer reopens one that is closed.
- **Saved-method charges stuck in `processing`** after a lost webhook are now read by the sweep, so `paid` or `failed` **may
  arrive for old charges** in the first hours after upgrading.
- **Giving up a payment waiting on micro-deposits** (ADR 0001, amended). Payer: `cancelCheckout({ checkoutId, verifying: true })`,
  or `giveUp` on `CheckoutVerifying`. Admin: export `cancelVerifying` from `adminApi()` and pass it to `PaymentsAdminPage` as
  `cancelVerifying`. Without these nothing changes: `cancelCheckout` alone leaves such a payment waiting, as before.
  `on.abandoned` is then told `cancelled` for a checkout that was `verifying`. Only for payments made on the app's own page:
  Stripe can't cancel one made on its hosted page (code `'not_cancelable'`).
- **PayPal retries (`retryWithPaypal`):** a card declined at capture leaves the retry `pending` under a new order (`declined`,
  `reordered`), as on-page payments do, instead of failing it, and `on.failed` isn't told. `OnPagePayment`'s retry mode does the
  right thing; a page of your own must call `retryWithPaypal` at every press, never keep an order after `reordered`, and offer
  "try again" on its return page for `cancelled`.
- **Stripe retries (`StripeRetryPayment`, `OnPagePayment`'s retry mode):** when the connection drops while Stripe confirms, the
  payer goes to `returnUrl` (default the same page) with `?payment_intent=` instead of being told the payment failed. That page
  must handle it, and say "didn't go through" only for `failed`: `error`, `refund_needed` and `verifying` mean something else
  (example/src/RetryBidPayment.tsx).
- **A retry whose start died** no longer locks the payer out for a day; for the first minute it answers "This payment is
  still starting. Please try again in a moment."
- **Micro-deposits** are no longer lost when Pay is pressed twice at once.
- **Processor trouble** (an expired token, a rate limit) while saving a method is no longer worded as the payer's card being
  unusable: the component's fallback sentence shows, and the error is in the logs.
- **Admin page:** Paid lists payments that arrived for a sale the app refused, first; `refundQuestion` is now asked for those too, so check
  `checkout.status === 'paid'` before offering to put something back on sale. Issues: `missing_there` can now be about a
  payment still `processing` that the processor no longer has.
- **Rate limits:** `startScheduleCheckout` counts against `customer` for an owner new to Stripe. `cancelCheckout` gives the start
  back to the key it was counted against, so `limitKey` there is no longer needed.
- **Comparison:** `truncated` is also true when a payment couldn't be read. PayPal payments that were denied are no longer reported.
- **Timeline:** one entry per refund and kind; a hosted Stripe checkout may have a `pending` entry, and `pendingReason` says what
  Stripe waits for.
- **CLI:** `ed-payments webhooks` keeps the events you added earlier unless `--extra-events` is given (`''` for none), and refuses
  flags it doesn't know.
- **Cleanup** keeps failed and abandoned checkouts for the whole retention time after they _ended_.

## v0.16.0

Not breaking: nothing to change unless you want the history.

- **Checkout timeline:** the library keeps what Stripe and PayPal said about each checkout (each webhook event's type, time,
  a `kind` and the facts that matter: amount, fee, decline code and reason, refund id, dispute), never the payloads
  (ADR 0003). `payments.timeline(ctx, ref)` returns `{ checkouts, truncated }`: one thing's checkouts, newest first (up to
  50), each with its `entries` oldest first (up to 100), its own `truncated` and `dashboardUrl` (the payment in Stripe's
  dashboard, its test side for test keys, or on PayPal); a `truncated` says a cap cut the read. Kinds include `reversed`
  (PayPal took the payment back, with `reason`). For admin pages only: call it from a query gated by your own login.
  Types `RefTimeline`, `CheckoutTimeline` and `TimelineEntry`.
- **Older checkouts** have no entries (nothing is rebuilt from the processors); they still get `dashboardUrl` once paid.
- **Cleanup:** an abandoned or failed checkout's timeline goes with it; a paid one's is kept, as the checkout is.

## v0.15.0

Not breaking for an app that doesn't ask for micro-deposits; **register the Stripe webhooks again** (`npx ed-payments webhooks`)
after upgrading, for the new event.

- **`bankVerification: 'microdeposits'`** on `start` / `startOnPage` (Stripe bank payments only): a payer whose bank
  Stripe can't connect to may type the account in and confirm two small deposits days later. Without it nothing changes:
  bank payments stay instant-only. On the app's own page pass the same value to `OnPagePayment` / `StripeOnPagePayment`
  (`bankVerification`) or `onPagePaymentElementsOptions`. Saving for later (schedules, saved methods) stays instant.
- **New checkout status `verifying`:** such a payment waiting for the deposits (up to 10 days). Code that switches on a
  checkout's status (admin lists, `list`'s `status`, your own views) meets it; it is neither paid nor pending. The view
  has `bankVerification` and `verification` (`{ url, arrivesAt, deadline }`).
- **`on.verifying`** (optional, `payments.args.verifying`): told once a payment starts waiting, with Stripe's
  `verifyUrl`, `arrivesAt` and `deadline`. Then `processing` and `paid` as for any bank payment, or `failed` with
  `declineCode: 'verification_expired'` when Stripe gives up. One that another payment for the thing beat (in another
  tab) is closed as `abandoned` without `onFailed` or `onAbandoned`, as an open checkout is.
- **One payment per thing:** a `verifying` payment refuses a new start for the same thing: "This payment is waiting for you
  to confirm two small deposits in your bank account. Use the link in Stripe’s email to confirm them." (ConvexError data
  `{ code: 'verifying', message }`, so an app can reword it).
- **Webhooks:** `payment_intent.requires_action` is in `STRIPE_EVENTS`. Run `npx ed-payments webhooks --stripe <url>` again.
- **Hosted bank sessions** now ask Stripe for instant verification explicitly (`payment_method_options.us_bank_account`).
  Before, Stripe Checkout's own default let a payer fall back to micro-deposits, which the library then recorded as
  `processing`.
- **`on.abandoned`** (optional, `payments.args.abandoned`): told whenever the library gives up on a checkout nobody paid,
  with `reason`: `expired` (three hours after the press, on the app's page or the processor's, unless the app passed
  `expiresAt`; an on-session retry after 24 hours), `cancelled` (the payer closed it) or `replaced` (a later press or retry for the same thing is taking its place).
  Never for a `verifying` or `processing` one, nor for one closed because another payment of the thing came first (`onPaid`
  / `onProcessing` told that). Only checkouts started after the upgrade carry it (the callbacks are stored on each
  checkout), so mark older unpaid records yourself once. The reason is information only: act whenever the abandoned
  checkout is the latest your records hold for the thing (a replacing start can fail, leaving it the latest).
- **The return page's `verifying` state:** `completeReturn` returns `verification` (`{ url, arrivesAt, deadline }`) with
  status `verifying`, on the app's page and after Stripe's hosted page alike, and `useCheckoutReturn` has a `verifying`
  state with it (it used to show as `processing`). An app that words each state (a `Record` over `CheckoutReturnState`)
  must add it; `<CheckoutVerifying verification={result.verification} />` says it in default words ("Waiting for bank
  check", what to do, Stripe's link, the dates), and `words` rewords any part.
- **Admin page:** `PaymentsAdminPage` has a "Waiting for bank check" tab (`PaymentsTab` `'verifying'`) listing `verifying`
  checkouts with Stripe's deadline; `byStatus` rows carry `verification`. An app that keeps the tab in its URL meets the new value.

## v0.14.0

Not breaking; new options for apps.

- **`ref: { type, prefix }`** (`NewRef`, on `start` and `startOnPage`): the library takes the ref of the checkout
  `replaces` names when it is the same payer's (same email) attempt for this type, prefix and purpose, and otherwise makes
  a new one (`prefix` and a random part), leaving the named checkout alone. Drop an app's own "same attempt" lookup
  (ed-market's `refFor`) and pass `ref: { type: 'offering', prefix: `${offeringId}:` }`, the same id shape as before.
- **`forRefPrefix(ctx, { type, prefix, paginationOpts })`:** this app's checkouts of a ref type whose id starts with
  `prefix`, paged, an index range (in ref id order, not by time). Use it instead of scanning `list` for refs made
  one per payment (ed-market's test page).
- **`cardProcessors`** (an option of `definePayments`, default both): the processors that may take a new card.
  `quote`, `cardProcessorFor` and `quoteInputs` (so `OnPagePayment`) never pick another for a card, and a card start or a
  PayPal card saved for later on another is refused ("PayPal doesn’t take cards here."). PayPal accounts, bank accounts,
  saved methods and retries are not affected. Replaces an app's own refusal after the quote (ed-market's
  `PROFIT_SHARE_ENABLED` check).
- **`publicApi().paypalClientId`:** PayPal's public client id (null without PayPal keys), for `OnPagePayment`'s
  `paypalClientId`; export it and drop the app's own query.
- **`RetryStarted`** is exported from `@earthdance/payments` too (the React package re-exports the same type): type a
  server-side retry action with it rather than importing it from `@earthdance/payments/react`.
- Cards only on `OnPagePayment`'s card tab, without Link and its bank offers, is `link={false}` (v0.12.1).

## v0.13.1

Not breaking; nothing to do.

- **Stripe's forms open the first method:** the Payment Element is made with `layout: { type: 'accordion', defaultCollapsed: false }`.
  With no layout, Stripe sometimes started the form collapsed, so a payer who had already picked the Card tab had to open Card again.

## v0.13.0

Breaking for hosts that show `PaymentsAdminPage`: export the new admin function `byStatus` beside the others
(`export const { ..., byStatus } = payments.adminApi(...)`), or `api.paymentsAdmin` no longer typechecks as the page's `api`.

- **`PaymentsAdminPage` has tabs:** To do (refunds to do and open issues, with `openCount` as its badge), Paid, Failed,
  On the way and Abandoned. Paid lists every paid payment, refunded ones included ("refunded in full"), each refundable
  as before; the page no longer calls `refundable` (still exported, e.g. for one thing's payments with `ref`).
  Optional `tab` / `onTabChange` props (type `PaymentsTab`) let the app keep the tab in its URL.
- **`adminApi().byStatus({ auth, status, paginationOpts })`:** the app's checkouts in one status, newest first, for
  anyone `authorize.request` lets see payments. `CheckoutSummary` gains `declineCode`, `lastError` and `settledAt`.

## v0.12.1

Not breaking; new options for the React forms only.

- **`onBusy` on `OnPagePayment`:** true from a press until it settles (the app's `start`, then Stripe's confirm or
  PayPal's window and capture), false after. Hold the app's own controls that change the payment (amount, frequency) on it,
  as the tabs are held. `PaypalCaptureButton`'s `onBusy` (behind the PayPal tab) now covers the press from the order being
  made, not only the capture.
- **`payer.phone`** (optional, on `OnPagePayment`, `StripeOnPagePayment`, `StripeSaveMethod`, `StripeRetryPayment`):
  fills in the mobile number Link asks for when the payer saves their details with Link. US numbers are sent as `+1…`.
  Server-side payers are unchanged.
- **`link={false}`** (same components): hides Link on Stripe's form (`wallets.link: 'never'`), its bank payments
  included. The server's intents need nothing. Link's bank payments can't be turned off alone from the API: Stripe offers
  them only where the form has no bank account (`us_bank_account`), so on a card-only form. They come with Link
  (Stripe: "automatically enabled when you turn on Link"); what Stripe's Dashboard offers is its payment method settings
  for Link and, in its Link settings, whether cash-back offers show.

## v0.12.0

Breaking for hosts, in short: refusals the payer reads must be `ConvexError` / `refuse()`; a Stripe method saved outside the
library must be recorded once before it is charged; host tests need a PayPal webhook id of only letters and digits.

- **Saved Stripe methods must be the library's:** an off-session charge (a schedule's or `chargeSaved`) on a Stripe
  method the library has no record of is refused (`METHOD_NOT_SAVED`), where before any `pm_` under the owner's
  Customer was charged. A schedule then opens a `schedule_error` issue and is tried again daily, never charged. A method
  attached outside the library (by hand, or before the library recorded methods) is recorded by calling `savedMethods` or
  `verifyMethodOwner` once for its owner: do that for every owner with a live schedule or a saved method in use
  **before deploying** the upgrade.
- **One live schedule per thing** (`app`, `ref`, `purpose`): a repeat `startSchedule` on a saved method with every
  field the same returns the live schedule (and its `lastCheckoutId`); anything different is refused ("This already has a
  schedule."). Lapsed and
  cancelled schedules don't count (below).
- **Schedule retries:** a declined charge is retried on the plain retry days, each strictly later than the last and never
  sooner than an hour from now; the insufficient-funds shift to the next payday is gone. A charge that couldn't be made at
  all (a method no longer saved, a context that no longer fits) opens a `schedule_error` issue (a new issue kind) and is
  tried again an hour later, then daily.
- **`startSchedule` again with a different `firstChargeAt`** is refused ("This already has a schedule.") instead of
  returning the live schedule. Leave `firstChargeAt` out to mean "now"; a repeat that gives an explicit time must give
  the same one.
- **A bank payment that arrives as processing for a thing another payment or schedule already has** no longer calls
  `onProcessing` or starts or advances a schedule; it is owed back (`onRefundNeeded`) when it settles. A first payment
  that arrives after its schedule ended unstarted no longer restarts that schedule once another schedule has the thing.
- **A late bounced debit** no longer sets a lapsed schedule back to active while another schedule or payment has its
  thing; `scheduleFailed` is still called.
- **Processing payments are read again every 6 hours** by the sweep, so a bank payment whose webhook was lost still
  settles. Nothing to do; the component adds an index for it.
- **`truncated`** is new on `ReconcileResult` and on the PayPal history result: true when PayPal's Transaction Search had
  more than the library reads, so the comparison isn't complete. Show it where you show the result.
- **Renamed:** `errorText` → `serverErrorText` (from `@earthdance/payments`) and `errorMessage` → `adminMessage`
  (React). The old names stay until 2027-03-01.
- **Removed from `Payments`:** the internal methods `begin`, `settleStripeSession`, `settlePaypalOrder`,
  `saveForSchedule`, `capturePaypal`, `chargeOffSession`, `chargeTarget`, `charge`, `runSchedules` and `pushRefund`
  (marked `@internal`; neither host called them). Use the generated functions and `worker()` as before.
- **`refuse(message, data?)`** (from `@earthdance/payments`) throws a refusal the payment components show the payer:
  a `ConvexError` with the sentence (and `data`, such as `{ code }`, beside it as `message`). Use it in `start`,
  `onSaved` and setup-token actions instead of building the `ConvexError` yourself.
- **Reconcile and bank payments:** a Stripe bank payment that failed no longer reads as processing on both sides (a
  complete, unpaid session's PaymentIntent is read): processing here but failed at Stripe, or failed here but on its way
  there, is `status_differs`. The same for a PayPal capture that is PENDING on one side and declined on the other.
- **Giving up a PayPal charge anyway:** `adminApi().giveUpCharge` refuses with code `search_incomplete` when PayPal's
  Transaction Search can't rule the charge out (not enabled, too many payments, older than 31 days); `force: true` (the
  admin looked in PayPal) gives up anyway, the reason recorded naming them. `PaymentsAdminPage` offers "Give up anyway" then.
- **Lapsed schedules free the thing:** a lapsed schedule (and its paid first payment) no longer refuses a new start or
  `startSchedule` for the same ref and purpose, as a cancelled one doesn't. Resuming it, or giving it a new method, is
  refused once another schedule or payment has the thing. `startSchedule` on a saved method is now refused for a thing a
  one-off paid ("This is already paid.") or while a checkout for it is open.
- **Payer-facing errors** (React): the payment components show a payer only a `ConvexError`'s words (its string, or its
  data's `message`); any other error shows the component's own sentence and goes to `console.warn`. In production Convex
  hides a plain `Error`'s message anyway, so a refusal the payer should read (in `start`, `onSaved`, `createSetupToken`)
  must be a `ConvexError`. `errorMessage` is renamed `adminMessage` (the old name stays for now); `payerMessage` is new.
- **Refused webhooks** are logged and open a `webhook_refused` issue (a new issue kind; at most one an hour per processor).
  A PayPal delivery's transmission time may now be up to 3 days old (was 10 minutes), so PayPal's retries get through.
  A PayPal 4xx to the verification request itself (other than 401, 403, 408, 429), as a `PAYPAL_WEBHOOK_ID` that isn't
  letters and digits gets, is now a refusal with an issue rather than a 500 retried for ever; `fromEnv` reports such an id.
  The fake PayPal checks the webhook id (`fakePaypal({ webhookId })`, default `WHFAKE`) and the event against what it signed,
  and answers PayPal's 400 to an id with anything but letters and digits: **a host test whose PayPal keys use an id like
  `WH-TEST` must change it** (the test app here uses `WHFAKE`).
- **`OnPagePayment`:** `submitLabel` and `hint` may be functions of the tab's quote (`{ totalCents, feeCents, processor }`),
  the same total the press sends as `shown`; derive the button's amount from it instead of the app's own sum. The tabs are
  held while a press is under way, and PayPal's button takes no press ("Paying…") while its capture is under way.
- **Stripe's on-page form** keeps the payer on the form only for `card_error` / `validation_error`; any other confirm error
  goes to the return page (which asks how it stands) instead of reading as a decline. With no amount it says so rather than
  loading for ever. `StripeOnPagePayment`, `PaypalOnPagePayment` and `StripeRetryPayment` take `onBusy`, and their
  `submitLabel` is any `ReactNode`.
- **`PaypalSaveButton`** calls `onSaved` once at a time, and once it succeeded a press starts nothing more.

## v0.11.1

Nothing to migrate; the payer's details are filled in where the app already has them:

- **`StripeOnPagePayment` / `OnPagePayment` with `payer`:** the Payment Element gets the payer as `defaultValues`, so
  Link's email box is filled in (Stripe's name and email fields stay hidden, as before). A new name or email is
  filled in in place.
- **`StripeSaveMethod` and `StripeRetryPayment` take an optional `payer?: { name, email }`**, as `StripeOnPagePayment`
  does: Stripe's name and email fields hidden, Link's email filled in, both on the method at the confirm. `OnPagePayment`'s
  `payer` now reaches its retry mode's Stripe form too (it moved from the new-payment props to the shared ones).
- **`PaypalOnPagePayment`, `PaypalCardPayment` and `PaypalCardFields` take an optional `payer`**: with a name, PayPal's
  card fields show no name field, since PayPal's fields can't be filled in. The server puts the payer's name on PayPal
  orders for the page (`payer.name`, which PayPal puts on a card that comes without one), on orders that save a card and
  on card setup tokens (the card's `name`); a name typed into the field still wins. Orders paid on PayPal's own page are
  unchanged. Pass the component the same payer as the server's start or `setupPaypalMethod`.

## v0.11.0

- **One payment per thing (`ref` and `purpose`):** `start` and `startScheduleCheckout` without `replaces` now refuse a
  thing already paid or on its way ("This is already paid.") and take its open checkout as `replaces`, closing it when
  anything differs, whoever started it (see "One payment per thing" in [the API](api.md)). A ref that several payments share has to become one
  per payment before upgrading: ed-market's checkout starts `{ type: 'offering', id }` with `purpose: 'order'` (a second
  buyer of an offering with a quantity over one, or of a donation offering, would be refused, and one buyer's start would
  close another's open checkout) and its test page's per-admin `{ type: 'test' }`. ed-schedule's donations (a ref per
  gift) need no change.
- **`startOnPage`** starts a one-off or a schedule's first payment under one ref per attempt; switch with `replaces`.
  The first payment in a chain of presses to settle is the one paid, the others are closed, and a later one is
  `refund_needed`. An app that kept its own replaced-press handling (a new ref per change, a dead-start timer, a guard
  against not-started callbacks from replaced schedules) can drop it. `start` / `startScheduleCheckout` stay for redirect
  and embedded checkouts.
- **A schedule closed by `replaces` no longer sends `scheduleChanged` with `not_started`.** A first checkout that expires,
  fails or that the payer cancels still does.
- **`quote`** (core, and `payments.quote` with the deployment's rates and keys) replaces app-side processor routing and
  cover-the-fee totals (ed-schedule's `quoteDonation` / `cardProcessorFor`, ed-market's `checkoutProcessorFor` /
  `bidCardProcessorFor`). `compareProcessingFees` stays for the bank-saving hint.
- **`OnPagePayment` quotes with the server's rates, and the server checks the total the payer saw** (breaking for code
  written against main since #18; nothing released had it). The `fees` prop is gone: export `quoteInputs` from
  `publicApi()` and pass `quoteInputs={api.payments.quoteInputs}`. The start args (`OnPageStartArgs`) carry `totalCents`;
  `startOnPage` requires `shown: { processor, totalCents }` (the page's) and refuses a different `processor` or
  `amountCents` with code `quote_changed`, so drop the app's own processor comparison. `onPageStartArgs` validates the
  action's arguments. `start` / `startScheduleCheckout` take `shown` too, for the fallback's redirect.
- **`completeReturn` counts per checkout, once the token is found to be one.** A token no checkout has (or had) is answered
  null at once, without asking PayPal and without using anyone's limit, so made-up tokens can't use up the return page's
  budget. The PayPal orders an on-page checkout moved on from are kept in a new component table (`formerOrders`, 30 days),
  which answers an old order's token; orders replaced before the upgrade are answered null instead.
- **`cardProcessorFor(amount, { coverFee })`** now gives `quote`'s answer. It used to compare the processors' cuts of the
  amount alone, so with the fee covered it could pick Stripe where `quote` picks PayPal (93 amounts between $20.13 and
  $21.72 at 2.9% + 30¢ against 1.99% + 49¢). Pass `coverFee` when the payer covers it; `feeCents` is then each gross-up.
- **Schedules:** the view has `methodLabel`; `changeScheduleMethod` saves a new method and switches to it in one call.
- **Callbacks:** `processing` carries `amountCents`; `refunded` carries `paymentRef` and `full`. Add nothing: `payments.args.*`
  have them, so an app's handlers typecheck as they are.
- **Disputes** send the issues digest at once (the nightly run still sends the rest).
- **Fixed:** a PayPal payment made with PayPal's own button was recorded and reported as `card` when the checkout was started
  for a card; the method now comes from the order (`paypal`). Existing rows aren't changed.
- **Admin page:** `refundable`'s `CheckoutSummary` has `context`, so a `refundQuestion` can ask from it.
- **`savedMethods({ forAmountCents })`** leaves out declined methods and sorts the rest by fee, each with `feeCents`.
- **`OnPagePayment`** (React) is the whole payment step: the app's tabs, the quoted processor's card fields, PayPal's button
  started at its press, the fallback to the processor's page and `replaces` kept between presses, plus a retry mode for a
  declined off-session charge. An app that built its own tabs, card-field swap or `replaces` ref can drop them. The
  on-page components take `onLoad` to report how their script loads.
- **`chargeSaved`**: pass the stored customer id as `stripeCustomerId` for any method; it is ignored for a PayPal one.

## v0.10.0

- **`StripeOnPagePayment` and `PaypalOnPagePayment`** pay a new payment from the app's own form, started at the
  press (`ui: 'onPage'`); see "A new payment in the app's own form" in the [README](../README.md#the-react-package-earthdancepaymentsreact). The embedded checkout stays for apps that want it.

- **`usePageTheme(colors)`** reads the app's colour tokens from the page and give
  `{ dark, stripe, paypal }`: pass `stripe` as a Stripe form's `appearance` and `paypal` as the card fields'
  `style`. An app with hand-copied palettes (`STRIPE_APPEARANCE`, `PAYPAL_FIELD_STYLE`) can drop them.

## v0.9.2

- **`chargeSaved` no longer throws for a method that isn't saved for the payer** ("That payment method
  isn’t saved for this payer." / "This payer has no saved payment method here."). It returns a checkout
  id as usual, for a checkout already `failed` with `declineCode: 'METHOD_NOT_SAVED'` (`declined: false`,
  nothing charged), and `on.failed` runs for it in that transaction, as for a declined charge; the same
  key returns it again without a second callback. `retryOnSession` and `retryWithPaypal` take it, so the
  payer can pay with another card or PayPal. An app that caught the throw (to ask for another method)
  drops that catch and lets its failed-charge path run; word `METHOD_NOT_SAVED` as "pay with another
  method", not as a declined card. A bad amount, a misused key or a wrong context still throws.

## v0.9.1

- **`registerCrons` adds the hourly `payments schedules` cron only when `on.scheduleCharged`,
  `on.scheduleFailed` and `on.scheduleChanged` are wired.** Before, it added it for every app (the worker
  reference always seems to have `schedules`), so an app without schedules had to export `schedules` from
  `payments.worker()` or its deploys failed. That export can go now; keeping it does no harm.
- **A `v.id()` in the context may have capital letters** (as ids made by convex-test do, ending in the table
  name). v0.9.0 refused them, so a host's tests failed on tables named in mixed case; production ids were fine.

## v0.9.0 (audit fixes)

Nothing to migrate; these change what a host sees:

- **Money on a checkout the buyer cancelled** (`cancelCheckout` / `payments.cancel`) that arrives anyway
  is now `refund_needed` (`on.refundNeeded`), not `paid`. A checkout that only expired still settles as paid.
- **`cancelCheckout` can refuse** while a PayPal capture is under way, throwing "This payment is being paid
  right now…". Show the sentence and check the checkout again.
- **One payment per schedule period:** a second payment for a period is `refund_needed`. An on-session
  retry of a schedule's charge pays that period; asking for one once the period is paid throws "This is already paid."
- **`giveUpCharge` on a PayPal charge with no order id** looks in Transaction Search first and is refused
  until three hours after the charge's last try when nothing shows yet.
- **A charge key reused** for another amount, payment method or `ref` now throws instead of returning
  the first charge.
- **Refunds are refused while a dispute is open**, and a lost Stripe dispute is taken off what is left
  to refund. `on.refunded` may come with `reversed: true` (add nothing to your validator: `payments.args.refunded` has it).
- **Rate limits:** `savedMethods`, `verifyMethodOwner` and `removeSavedMethod` are now limited (per
  owner; the first two at four times the usual number). Every public entry takes an optional
  `limitKey`, which now counts instead of the signed-in user too (`start`'s did only for signed-out payers).
- **A `v.id()` in the context** must look like a Convex id (it was any string).
- **PayPal webhooks** sent more than ten minutes before they arrive are refused (400) without asking PayPal.
- **`compareProcessingFees` steers to ACH on the total paid by card** (the fee included when the buyer covers it), not on the amount before fees. An app that greys out the card option on its own rule should use `steerToAch` so the two agree.
- **Register the webhooks again** (`npx ed-payments webhooks --paypal …`): `VAULT.PAYMENT-TOKEN.CREATED` is
  new. A schedule whose first PayPal payment saves the method after the capture (vault `APPROVED`) waits up to
  three days for the token instead of lapsing at its next charge: the schedules worker reads the order again
  (needs `worker().schedules` exported, as schedules already do), and the event, when it comes, is a faster path.
- **`METHOD_NOT_SAVED`** is a new `scheduleFailed` `declineCode` (`checkoutId: null`, `final: true`):
  that wait ran out. Nothing was charged or refused; word it as a payment method that couldn't be saved,
  not a failed payment, and ask for another method.
- `PaymentsAdminPage` has no `skipApproval` prop: it reads the server's `adminApi({ skipApproval })`
  through the `access` query, so the page and the server can't disagree. Remove the prop (TypeScript
  refuses it now).
- `paypalCardPaySdkUrl` and `paypalVaultSdkUrl` are no longer exported from `@earthdance/payments/react`: the
  components load PayPal's SDK themselves, and an app never should (AGENTS.md rule 1).
