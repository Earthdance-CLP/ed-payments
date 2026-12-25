/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as chain from "../chain.js";
import type * as checkouts from "../checkouts.js";
import type * as customers from "../customers.js";
import type * as disputes from "../disputes.js";
import type * as events from "../events.js";
import type * as issues from "../issues.js";
import type * as lib from "../lib.js";
import type * as limits from "../limits.js";
import type * as maintenance from "../maintenance.js";
import type * as refundMatch from "../refundMatch.js";
import type * as refunds from "../refunds.js";
import type * as scheduleHelpers from "../scheduleHelpers.js";
import type * as scheduleMethod from "../scheduleMethod.js";
import type * as schedulePeriods from "../schedulePeriods.js";
import type * as scheduleView from "../scheduleView.js";
import type * as schedules from "../schedules.js";
import type * as settings from "../settings.js";
import type * as timeline from "../timeline.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";
import { anyApi, componentsGeneric } from "convex/server";

const fullApi: ApiFromModules<{
  chain: typeof chain;
  checkouts: typeof checkouts;
  customers: typeof customers;
  disputes: typeof disputes;
  events: typeof events;
  issues: typeof issues;
  lib: typeof lib;
  limits: typeof limits;
  maintenance: typeof maintenance;
  refundMatch: typeof refundMatch;
  refunds: typeof refunds;
  scheduleHelpers: typeof scheduleHelpers;
  scheduleMethod: typeof scheduleMethod;
  schedulePeriods: typeof schedulePeriods;
  scheduleView: typeof scheduleView;
  schedules: typeof schedules;
  settings: typeof settings;
  timeline: typeof timeline;
}> = anyApi as any;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
> = anyApi as any;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
> = anyApi as any;

export const components = componentsGeneric() as unknown as {};
