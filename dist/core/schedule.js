const DAY = 24 * 60 * 60 * 1000;
/** Default retry offsets, in days after the period's first failure; after the last one fails the schedule lapses. */
export const DEFAULT_RETRY_DAYS = [3, 5, 7];
/** Default hour (UTC) charges are made: 15:00 UTC is 10 or 11 in the morning in New York. */
export const DEFAULT_CHARGE_HOUR_UTC = 15;
/** 'YYYY-MM' of a time, in UTC. */
export function periodOf(ms) {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
/** The period after (or before, with a negative step) a period. */
export function shiftPeriod(period, months) {
    const [y, m] = period.split('-').map(Number);
    return periodOf(Date.UTC(y, m - 1 + months, 1));
}
/** When a period is charged. */
export function chargeTimeOf(period, c) {
    const [y, m] = period.split('-').map(Number);
    return Date.UTC(y, m - 1, c.anchorDay, c.hourUTC);
}
/** The first charge time at or after `ms`. */
export function firstChargeFrom(ms, c) {
    const here = chargeTimeOf(periodOf(ms), c);
    return here >= ms ? here : chargeTimeOf(shiftPeriod(periodOf(ms), 1), c);
}
/** An anchor day for a schedule starting at `ms`: that day of the month, kept to 1-28. */
export function anchorDayOf(ms) {
    return Math.min(new Date(ms).getUTCDate(), 28);
}
export function isAnchorDay(n) {
    return Number.isInteger(n) && n >= 1 && n <= 28;
}
/**
 * When to try a failed period again: `failures` refusals so far, the first at `firstFailedAt`.
 * Null when the retries are used up (the schedule lapses). Hard declines aren't retried at all.
 */
export function retryTime(o) {
    if (o.kind === 'hard')
        return null;
    const offset = o.retryDays[o.failures - 1];
    if (offset === undefined)
        return null;
    return o.firstFailedAt + offset * DAY;
}
//# sourceMappingURL=schedule.js.map