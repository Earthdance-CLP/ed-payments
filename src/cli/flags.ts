// The CLI's flags. One it doesn't know is refused, not ignored: "--remove --live --dryrun" would remove the live webhook.

/** Flags followed by a value, and those that stand alone. */
const WITH_VALUE = ['stripe', 'paypal', 'env-file', 'extra-events'] as const
const ALONE = ['dry-run', 'remove', 'live'] as const

export type Flags = { [K in (typeof WITH_VALUE)[number]]?: string } & { [K in (typeof ALONE)[number]]?: true }

export function parseFlags(argv: readonly string[]): Flags {
  const flags: Flags = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) throw new Error(`Didn’t expect “${a}”.`)
    const alone = ALONE.find((f) => f === a.slice(2))
    const valued = WITH_VALUE.find((f) => f === a.slice(2))
    if (alone) flags[alone] = true
    else if (valued) {
      const next = argv[++i]
      if (next === undefined || next.startsWith('--')) throw new Error(`${a} needs a value.`)
      flags[valued] = next
    } else throw new Error(`Unknown flag ${a}.`)
  }
  return flags
}
