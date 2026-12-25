// The return page's verifying state in default words: a bank payment that waits for its payer to confirm two small
// deposits on Stripe's page. Apps word the other states themselves; this one carries a link and dates, so it comes ready.
import { useAction } from 'convex/react'
import { ConvexError } from 'convex/values'
import { type ReactNode, useState } from 'react'
import { payerMessage } from './errors.js'
import { useOneAtATime } from './hooks.js'
import type { CancelCheckoutRef } from './types.js'
import { Button, cn, ConfirmButton, ErrorNote } from './ui.js'
import type { Verification } from './useCheckoutReturn.js'

/** The default words; pass any of them in `words` to say it the app's way. */
export const VERIFYING_WORDS = {
  heading: 'Waiting for bank check',
  body: 'Confirm the two small deposits in your bank account to finish paying. Nothing is taken until you do, and Stripe emails you the link too.',
  link: 'Confirm the deposits',
  /** arrives and deadline as dates already written out (e.g. "Friday, December 4"). */
  dates: (arrives: string, deadline: string) => `The deposits arrive by ${arrives}. Confirm them by ${deadline}, or the payment is cancelled.`,
  giveUp: 'Nothing has been taken. If you’d rather not wait, you can cancel this bank payment and pay another way.',
  giveUpButton: 'Pay another way instead',
  giveUpConfirm: 'Cancel this bank payment?',
  giveUpFailed: 'This payment couldn’t be cancelled here. It is still waiting for the deposits.',
  giveUpUnknown: 'We couldn’t tell whether this payment was cancelled.',
  checkAgain: 'Check again',
}

export type VerifyingWords = typeof VERIFYING_WORDS

function day(ms: number) {
  return new Date(ms).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
}

/**
 * What the payer needs to give the payment up and pay another way. Only for payments made on the app's own page
 * (ui: 'onPage'): Stripe can't cancel one made in its Checkout, redirected to or embedded, so the server refuses that.
 */
export interface GiveUpVerifying {
  /** The app's `cancelCheckout` (from payments.publicApi()). */
  cancelCheckout: CancelCheckoutRef
  /** What the app's start returned to this payer, which the app kept for its return page (completeReturn doesn't tell it). */
  checkoutId: string
  /**
   * The server answered: `abandoned` (cancelled: they can pay another way), or `processing` or `paid` when they had
   * confirmed the deposits after all. `unknown` when its answer never came and the payer pressed Check again. Pass useCheckoutReturn's `retry`, so the page shows how the payment stands now.
   */
  onDone: (status: string) => void
}

/**
 * What useCheckoutReturn's verifying state shows: a heading, what to do, Stripe's link and the dates. verification null
 * (Stripe gave none): the words without link or dates; Stripe's email still has the link. With `giveUp`, a button for a
 * payer who won't wait or typed the wrong account, asked twice.
 */
export function CheckoutVerifying({
  verification,
  words,
  giveUp,
  className,
}: {
  verification: Verification | null
  words?: Partial<VerifyingWords>
  giveUp?: GiveUpVerifying
  className?: string
}): ReactNode {
  const w = { ...VERIFYING_WORDS, ...words }
  return (
    <div className={cn('space-y-2', className)}>
      <h2 className="text-lg font-semibold">{w.heading}</h2>
      <p className="text-sm">{w.body}</p>
      {verification && (
        <>
          <p className="text-sm text-muted-foreground">{w.dates(day(verification.arrivesAt), day(verification.deadline))}</p>
          <a className="text-sm font-medium underline underline-offset-4" href={verification.url} target="_blank" rel="noreferrer">
            {w.link}
          </a>
        </>
      )}
      {giveUp && <GiveUp {...giveUp} words={w} />}
    </div>
  )
}

function GiveUp({ cancelCheckout, checkoutId, onDone, words }: GiveUpVerifying & { words: VerifyingWords }) {
  const cancel = useAction(cancelCheckout)
  const { busy, run } = useOneAtATime()
  const [error, setError] = useState<string | null>(null)
  const [unknown, setUnknown] = useState(false)
  const confirm = () =>
    run(async () => {
      setError(null)
      setUnknown(false)
      try {
        const r = await cancel({ checkoutId, verifying: true })
        if (!r || r.status === 'verifying') return setError(words.giveUpFailed)
        onDone(r.status)
      } catch (err) {
        // Only a ConvexError is the server saying no. After anything else (a lost connection) it may have cancelled the payment.
        const refused = err instanceof ConvexError
        setUnknown(!refused)
        setError(payerMessage(err, refused ? words.giveUpFailed : words.giveUpUnknown))
      }
    })
  return (
    <div className="space-y-2 pt-2">
      <p className="text-sm text-muted-foreground">{words.giveUp}</p>
      <ConfirmButton disabled={busy} confirmLabel={words.giveUpConfirm} onConfirm={confirm}>
        {words.giveUpButton}
      </ConfirmButton>
      <ErrorNote error={error} />
      {unknown && <Button onClick={() => onDone('unknown')}>{words.checkAgain}</Button>}
    </div>
  )
}
