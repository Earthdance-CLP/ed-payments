// Disputes whose webhooks come late or out of order, as both processors may deliver them.
import type { FunctionArgs } from 'convex/server'
import { describe, expect, test } from 'vitest'
import { app, defined } from '../testing/app.js'

const { api, createTest } = defined
const pay = app.components.payments
const NOW = Date.UTC(2030, 0, 1, 12)

async function setup(processor: 'stripe' | 'paypal') {
  const t = createTest()
  const id = await t.mutation(api.host.create, { now: NOW, processor })
  const paymentRef = `pay_${id}`
  await t.run(async (ctx) => {
    await ctx.runMutation(pay.checkouts.settlePaid, { id, paymentRef, paidCents: 2500, now: NOW })
  })
  const dispute = (a: Pick<FunctionArgs<typeof pay.disputes.record>, 'status' | 'outcome' | 'lost'>) =>
    t.run(async (ctx) => await ctx.runMutation(pay.disputes.record, { processor, paymentRef, disputeId: 'dp_1', reason: 'fraudulent', amountCents: 2500, now: NOW, ...a }))
  const now = async () => ({
    disputed: await t.run(async (ctx) => (await ctx.runQuery(pay.checkouts.get, { id }))?.disputed),
    openIssues: await t.run(async (ctx) => await ctx.runQuery(pay.issues.openCount, {})),
    told: (await t.query(api.host.calls, {})).filter((c) => c.name === 'onDispute').map((c) => [c.args.status, c.args.outcome]),
  })
  const refund = () => t.mutation(api.shop.requestRefund, { checkoutId: id, reason: 'Sorry' })
  return { dispute, now, refund }
}

describe.each(['stripe', 'paypal'] as const)('%s: a dispute', (processor) => {
  const ended = processor === 'stripe' ? { won: 'won', lost: 'lost' } : { won: 'RESOLVED_SELLER_FAVOUR', lost: 'RESOLVED_BUYER_FAVOUR' }

  test.each([
    ['won', false],
    ['lost', true],
  ] as const)('%s, whose "opened" arrives after its end, stays closed: no issue nobody would resolve, and the app isn’t told it opened', async (how, lost) => {
    const { dispute, now } = await setup(processor)
    expect(await dispute({ status: 'closed', outcome: ended[how], lost })).toBe('recorded')
    expect(await dispute({ status: 'opened' })).toBe('recorded')
    expect(await now()).toEqual({ disputed: false, openIssues: 0, told: [['closed', ended[how]]] })
  })

  test('opened and closed, then "opened" once more, stays closed', async () => {
    const { dispute, now } = await setup(processor)
    await dispute({ status: 'opened' })
    await dispute({ status: 'closed', outcome: ended.won })
    await dispute({ status: 'opened' })
    expect(await now()).toEqual({
      disputed: false,
      openIssues: 0,
      told: [
        ['opened', null],
        ['closed', ended.won],
      ],
    })
  })

  test('decided again after it closed (a late win, an appeal) takes the later outcome, and the app hears it', async () => {
    const { dispute, now, refund } = await setup(processor)
    await dispute({ status: 'opened' })
    await dispute({ status: 'closed', outcome: ended.lost, lost: true })
    if (processor === 'stripe') await expect(refund()).rejects.toThrow(/Nothing is left/)
    await dispute({ status: 'closed', outcome: ended.won, lost: false })
    expect((await now()).told.at(-1)).toEqual(['closed', ended.won])
    expect(await refund()).toEqual(expect.any(String))
  })
})
