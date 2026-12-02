// The two gates' switches, from the options register receives. Pure.
//
// `enabled` is the Review gate. `publish` is the Publish gate: on, off, or
// follow, which takes the Review gate's value, so one switch still turns the
// whole plugin off. A stored value outside the options arrives as the default,
// follow (measured on 2.1.334).

export type Gates = Readonly<{ review: boolean; publish: boolean; publishFollows: boolean }>;

export function gatesOf(options: Readonly<Record<string, unknown>>): Gates {
  const review = options.enabled !== false;
  if (options.publish === 'on') return { review, publish: true, publishFollows: false };
  if (options.publish === 'off') return { review, publish: false, publishFollows: false };
  return { review, publish: review, publishFollows: true };
}
