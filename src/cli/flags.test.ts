// What the CLI is asked: anything it doesn't know is refused before it touches the account, never ignored.
import { expect, test } from 'vitest'
import { parseFlags } from './flags.js'

const url = 'https://happy-otter-123.convex.site/stripe/webhook'

test('values and switches', () => {
  expect(parseFlags(['--stripe', url, '--extra-events', 'customer.created, charge.updated,', '--dry-run', '--live'])).toEqual({
    stripe: url,
    'extra-events': 'customer.created, charge.updated,',
    'dry-run': true,
    live: true,
  })
  expect(parseFlags(['--paypal', url, '--extra-events', ''])).toEqual({ paypal: url, 'extra-events': '' })
})

test.each([
  ['a mistyped --dry-run, which would have removed the live webhook', ['--stripe', url, '--remove', '--live', '--dryrun'], /Unknown flag --dryrun/],
  ['a flag with its value joined on', [`--stripe=${url}`], /Unknown flag --stripe=/],
  ['a name every object has', ['--stripe', url, '--constructor'], /Unknown flag --constructor/],
  ['a stray word', ['--stripe', url, '--extra-events', 'a', 'b'], /Didn’t expect “b”/],
  ['a word after a switch', ['--stripe', url, '--dry-run', 'yes'], /Didn’t expect “yes”/],
  ['a single dash', ['--stripe', url, '-n'], /Didn’t expect “-n”/],
  ['a flag that needs a value, before another flag', ['--stripe', url, '--extra-events', '--dry-run'], /--extra-events needs a value/],
  ['a flag that needs a value, at the end', ['--stripe', url, '--env-file'], /--env-file needs a value/],
])('refused: %s', (_what, argv, says) => {
  expect(() => parseFlags(argv)).toThrow(says)
})
