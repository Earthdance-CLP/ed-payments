// The client copies some of the component's unions by hand (importing them would pull the whole schema into every host
// bundle). A value missing from a copy makes a host callback throw: a good payment of a new kind would be refunded. These
// compare each copy with the component's own, both ways, when the tests are typechecked (npm run typecheck).
import type { FunctionArgs } from 'convex/server'
import type { Infer } from 'convex/values'
import { expectTypeOf, test } from 'vitest'
import type { ScheduleChange } from '../component/scheduleHelpers.js'
import type * as schema from '../component/schema.js'
import type { DeclineKind } from '../core/declines.js'
import type { Method, Processor } from '../core/types.js'
import type { defined } from '../testing/app.js'
import type { Abandoned, IssueSummary, Paid, Refunded, ScheduleChanged, ScheduleCharged, ScheduleFailed, onPageStartArgs } from './validators.js'

test('the callbacks’ unions are the component’s', () => {
  expectTypeOf<Paid['kind']>().toEqualTypeOf<Infer<typeof schema.checkoutKind>>()
  expectTypeOf<Paid['method']>().toEqualTypeOf<Infer<typeof schema.method>>()
  expectTypeOf<Paid['processor']>().toEqualTypeOf<Infer<typeof schema.processor>>()
  expectTypeOf<IssueSummary['processor']>().toEqualTypeOf<Infer<typeof schema.processor>>()
  expectTypeOf<Refunded['origin']>().toEqualTypeOf<Infer<typeof schema.refundOrigin>>()
  expectTypeOf<Abandoned['reason']>().toEqualTypeOf<Infer<typeof schema.abandonReason>>()
  expectTypeOf<ScheduleCharged['status']>().toEqualTypeOf<Infer<typeof schema.scheduleStatus>>()
  expectTypeOf<ScheduleChanged['previousStatus']>().toEqualTypeOf<Infer<typeof schema.scheduleStatus>>()
  expectTypeOf<ScheduleChanged['changes'][number]>().toEqualTypeOf<ScheduleChange>()
  expectTypeOf<ScheduleFailed['declineKind']>().toEqualTypeOf<Infer<typeof schema.declineKind>>()
})

test('the public functions’ unions are the component’s', () => {
  expectTypeOf<Infer<(typeof onPageStartArgs)['method']>>().toEqualTypeOf<Infer<typeof schema.method>>()
  expectTypeOf<Infer<(typeof onPageStartArgs)['processor']>>().toEqualTypeOf<Infer<typeof schema.processor>>()
  expectTypeOf<FunctionArgs<(typeof defined.api)['payments']['completeReturn']>['processor']>().toEqualTypeOf<Infer<typeof schema.processor>>()
  // The admin list by status: a status it lacks could never be listed.
  expectTypeOf<FunctionArgs<(typeof defined.api)['payments']['byStatus']>['status']>().toEqualTypeOf<Infer<typeof schema.checkoutStatus>>()
})

test('core’s unions, which it can’t import from the component, are the component’s', () => {
  expectTypeOf<Method>().toEqualTypeOf<Infer<typeof schema.method>>()
  expectTypeOf<Processor>().toEqualTypeOf<Infer<typeof schema.processor>>()
  expectTypeOf<DeclineKind>().toEqualTypeOf<Infer<typeof schema.declineKind>>()
})
