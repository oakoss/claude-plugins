// Readers for values pr-watch did not write: gh's JSON, the store, settings and
// tool input. Each narrows an unknown with a check rather than a cast.

// What a value holds down a path; undefined where a step is no object.
export function at(value: unknown, ...path: (string | number)[]): unknown {
  let here = value;
  for (const key of path) {
    if (typeof here !== 'object' || here === null) return undefined;
    here = Reflect.get(here, key);
  }
  return here;
}

export function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

// A positive safe integer, such as a pull request number or a database id.
export function id(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

// Date.parse alone accepts almost any string, "1" included.
export function isTime(value: unknown): value is string {
  return typeof value === 'string' && ISO_TIME.test(value) && Number.isFinite(Date.parse(value));
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
