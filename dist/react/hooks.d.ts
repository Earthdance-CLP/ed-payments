/** `value` as it was when `hold` began, until it ends; then as it is now. */
export declare function useHeld<T>(value: T, hold: boolean): T;
/**
 * A ref that always holds the latest value, for callbacks handed to a processor's SDK once (buttons
 * rendered once per order, fields once per style), so they never call a stale prop. Written in a layout effect, before
 * the browser paints and before any passive effect, so no SDK callback in between reads the props of the render before.
 */
export declare function useLatest<T>(value: T): import("react").RefObject<T>;
/** Goes to `url` with the app's navigate (its router), else with a full page load. */
export declare function navigateTo(navigate: ((url: string) => void) | undefined, url: string): void;
/**
 * Runs one submit at a time. The check is on a ref, not on `busy`: two clicks in the same tick both
 * see the old state, and a second submit could pay or save twice (useSaver does the same).
 * `inFlight` is the one under way, which a form taken off the page still has to wait for (useReportPress).
 */
export declare function useOneAtATime(): {
    busy: boolean;
    run: (fn: () => Promise<void>) => Promise<void>;
    inFlight: import("react").RefObject<Promise<void> | null>;
};
//# sourceMappingURL=hooks.d.ts.map