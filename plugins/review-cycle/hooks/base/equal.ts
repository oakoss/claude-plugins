// Exact type equality: assigning `true` to it fails the typecheck unless A and
// B are the same type.
export type Equal<A, B> =
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the exact-equality idiom compares two generic signatures
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
