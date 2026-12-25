/// <reference types="vite/client" />
// Which ledger row a refund seen at the processor is, on its own, and rows written before earlier attempts' ids were kept
// apart, put into the component's own tables as production has them.
import { convexTest } from 'convex-test'
import { describe, expect, test } from 'vitest'
import { api } from './_generated/api.js'
import type { Doc, Id } from './_generated/dataModel.js'
import { whichRefund } from './refundMatch.js'
import schema from './schema.js'

const row = (id: string, r: Partial<Doc<'refunds'>>) => ({ _id: id as Id<'refunds'>, status: 'sending' as const, amountCents: 1000, ...r })
const seen = (processorRefundId: string, state: 'done' | 'pending' | 'failed', tagged?: string) => ({ processorRefundId, amountCents: 1000, state, tagged })

describe('whichRefund', () => {
  test('the refund with its id, unless that one failed: a failed refund never comes back', () => {
    const sent = row('r1', { status: 'sent', processorRefundId: 're_a' })
    for (const state of ['done', 'pending', 'failed'] as const) expect(whichRefund([sent], seen('re_a', state, 'r1'))).toBe(sent)
    const failed = row('r1', { status: 'failed', processorRefundId: 're_a' })
    for (const state of ['done', 'pending', 'failed'] as const) expect(whichRefund([failed], seen('re_a', state, 'r1'))).toBe('none')
  })

  test('an earlier attempt’s refund is nobody’s, whatever is said of it and wherever the row is now', () => {
    for (const status of ['sending', 'sent', 'failed', 'manual', 'dismissed'] as const)
      for (const state of ['done', 'pending', 'failed'] as const)
        expect(whichRefund([row('r1', { status, attempts: 1, formerRefundIds: ['re_a'], processorRefundId: 're_b' })], seen('re_a', state, 'r1'))).toBe('none')
  })

  test('by its tag: the row still waiting for its refund’s id; a failure only while there was one attempt', () => {
    const first = row('r1', {})
    for (const state of ['done', 'pending', 'failed'] as const) expect(whichRefund([first], seen('re_a', state, 'r1'))).toBe(first)
    const second = row('r1', { attempts: 1, formerRefundIds: [] })
    expect(whichRefund([second], seen('re_b', 'done', 'r1'))).toBe(second)
    expect(whichRefund([second], seen('re_a', 'failed', 'r1'))).toBe('none')
  })

  test('by its tag: money that went back under a row marked failed is that row’s', () => {
    const failed = row('r1', { status: 'failed', attempts: 1, processorRefundId: 're_a', formerRefundIds: [] })
    expect(whichRefund([failed], seen('re_b', 'done', 'r1'))).toBe(failed)
  })

  test('by its tag: a second refund under a row that has its own, or was dismissed, is recorded on its own, and its failure is nothing', () => {
    for (const r of [row('r1', { status: 'sent', processorRefundId: 're_a' }), row('r1', { processorRefundId: 're_a' }), row('r1', { status: 'dismissed' })]) {
      expect(whichRefund([r], seen('re_b', 'done', 'r1'))).toBe('new')
      expect(whichRefund([r], seen('re_b', 'failed', 'r1'))).toBe('none')
    }
  })

  test('untagged: a hand refund of the amount once done, a noted request, or a new one', () => {
    const manual = row('r1', { status: 'manual' })
    expect(whichRefund([manual], seen('re_a', 'done'))).toBe(manual)
    expect(whichRefund([manual], seen('re_a', 'pending'))).toBe('none')
    const noted = row('r2', { status: 'requested', hostData: { relist: 'no' } })
    expect(whichRefund([noted], seen('re_a', 'pending'))).toBe(noted)
    expect(whichRefund([row('r3', { status: 'sent', processorRefundId: 're_b', formerRefundIds: ['re_c'] })], seen('re_a', 'done'))).toBe('new')
    expect(whichRefund([], seen('re_a', 'failed'))).toBe('none')
  })
})

describe('a refund sent again before earlier attempts’ ids were kept apart', () => {
  const NOW = Date.UTC(2030, 0, 1, 12)

  /** A row as v0.16 left it: sending its second attempt, still carrying the id of the first, which Stripe failed. */
  async function setup() {
    const t = convexTest(schema, import.meta.glob('./**/*.ts'))
    const { checkoutId, refundId } = await t.run(async (ctx) => {
      const checkout = await ctx.db.insert('checkouts', {
        app: 'test',
        ref: { type: 'offering', id: 'o1' },
        purpose: 'order',
        description: 'A bowl',
        amountCents: 2500,
        processor: 'stripe',
        method: 'card',
        payer: { email: 'ana@example.org' },
        status: 'paid',
        paymentRef: 'pi_1',
        paidCents: 2500,
        refundedCents: 0,
        callbacks: {},
        returnUrl: 'https://app.example.org/return',
        cancelUrl: 'https://app.example.org/',
        expiresAt: NOW,
        createdAt: NOW,
      })
      const refund = await ctx.db.insert('refunds', {
        checkoutId: checkout,
        amountCents: 1000,
        reason: 'x',
        origin: 'requested',
        status: 'sending',
        processorRefundId: 're_a',
        attempts: 1,
        createdAt: NOW,
        updatedAt: NOW,
      })
      return { checkoutId: checkout, refundId: refund }
    })
    const record = (processorRefundId: string, state: 'done' | 'pending' | 'failed') =>
      t.mutation(api.refunds.recordExternal, { processor: 'stripe', paymentRef: 'pi_1', processorRefundId, amountCents: 1000, state, refundId, now: NOW })
    const refund = async () => (await t.query(api.refunds.get, { refundId }))!
    const refundedCents = async () => (await t.query(api.checkouts.get, { id: checkoutId }))!.refundedCents
    return { record, refund, refundedCents }
  }

  test('the first attempt’s failure lets go of its id and leaves the refund sending under the same key, so it can’t be sent under a new one', async () => {
    const { record, refund, refundedCents } = await setup()
    expect(await record('re_a', 'failed')).toBe('updated')
    expect(await refund()).toMatchObject({ status: 'sending', processorRefundId: null, attempts: 1 })
    expect(await record('re_a', 'failed')).toBe('unchanged')
    expect(await record('re_b', 'done')).toBe('updated')
    expect(await refund()).toMatchObject({ status: 'sent', processorRefundId: 're_b' })
    expect(await record('re_a', 'failed')).toBe('unchanged')
    expect(await refundedCents()).toBe(1000)
  })

  test('the second attempt’s refund takes the row, and the first one’s news no longer changes it', async () => {
    const { record, refund, refundedCents } = await setup()
    expect(await record('re_b', 'pending')).toBe('updated')
    expect(await record('re_a', 'failed')).toBe('unchanged')
    expect(await refund()).toMatchObject({ status: 'sending', processorRefundId: 're_b' })
    expect(await record('re_b', 'done')).toBe('updated')
    expect(await refundedCents()).toBe(1000)
  })
})
