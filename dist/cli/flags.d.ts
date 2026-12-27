/** Flags followed by a value, and those that stand alone. */
declare const WITH_VALUE: readonly ["stripe", "paypal", "env-file", "extra-events"];
declare const ALONE: readonly ["dry-run", "remove", "live"];
export type Flags = {
    [K in (typeof WITH_VALUE)[number]]?: string;
} & {
    [K in (typeof ALONE)[number]]?: true;
};
export declare function parseFlags(argv: readonly string[]): Flags;
export {};
//# sourceMappingURL=flags.d.ts.map