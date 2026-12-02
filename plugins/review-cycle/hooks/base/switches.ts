// The two gates' switches, from the options register receives. Pure.
//
// `enabled` is the Review gate. `publishGate` has no default, so until the
// user sets it, it arrives as "" (measured on 2.1.334) and the Publish gate
// follows the Review gate: one switch still turns the whole plugin off. The
// engine refuses any other value that is not a boolean before register runs.

export type Gates = Readonly<{ review: boolean; publish: boolean; publishFollows: boolean }>;

export function gatesOf(options: Readonly<Record<string, unknown>>): Gates {
  const review = options.enabled !== false;
  const set = options.publishGate;
  // Absent: register called without the field, as a spec does.
  if (set === '' || set === undefined) return { review, publish: review, publishFollows: true };
  return { review, publish: set === true, publishFollows: false };
}
