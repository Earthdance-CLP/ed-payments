// Cleanup's age: how long ago a checkout ended, not when it would have expired.
import { expect, test } from 'vitest'
import { app, defined } from '../testing/app.js'

const { api, createTest } = defined
const pay = app.components.payments
const NOW = Date.UTC(2030, 0, 1, 12)
const DAY = 24 * 60 * 60_000

test('a payment that failed after waiting days on micro-deposits is kept for the whole retention, counted from when it failed', async () => {
  const t = createTest()
  await t.run(async (ctx) => {
    await ctx.runMutation(pay.settings.update, { retentionDays: 7 })
  })
  const id = await t.mutation(api.host.create, { now: NOW, kind: 'onPage' })
  const failedAt = NOW + 10 * DAY
  const exists = () => t.run(async (ctx) => (await ctx.runQuery(pay.checkouts.get, { id })) !== null)
  const cleanup = (now: number) => t.run(async (ctx) => await ctx.runMutation(pay.maintenance.cleanup, { now }))
  await t.run(async (ctx) => {
    await ctx.runMutation(pay.checkouts.markVerifying, { id, paymentRef: 'pi_1', url: 'https://payments.stripe.com/microdeposit', arrivesAt: NOW + 2 * DAY, now: NOW })
    await ctx.runMutation(pay.checkouts.settleFailed, { id, reason: 'x', verificationExpired: true, now: failedAt })
  })
  await cleanup(failedAt + DAY)
  expect(await exists()).toBe(true)
  await cleanup(failedAt + 8 * DAY)
  expect(await exists()).toBe(false)
})
