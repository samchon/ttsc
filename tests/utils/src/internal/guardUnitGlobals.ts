/**
 * Refuse every replacement of a global that all cases of a worker share.
 *
 * A case that puts its own clock, runtime path or stream in place changes every
 * module and thread callback of the worker, not only the code under test. The
 * product takes such a thing as a parameter instead.
 *
 * @param owners Each object with the name a refusal gives it and its members
 *   that keep their value.
 * @param refuse Records the refused deed and throws.
 * @evidence contracts/common.md#principled-implementation An assignment reaches the setter of the member itself, so the check needs no comparison after each case and also sees a value that was put back.
 * @evidence contracts/common.md#clear-and-simple-design One loop turns each named member into an accessor; which members are named belongs to installUnitProcessGuard.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every assignment is refused, the same value included, and a redefinition fails in Node itself because the member is not configurable.
 * @evidence contracts/common.md#meaningful-documentation States what a replacement reaches and what a case does instead.
 * @evidence contracts/portability.md#os-neutral-implementation Property accessors behave the same on every system.
 * @evidence contracts/performance.md#efficient-algorithms Each named member is defined once, and a read costs one call.
 * @evidence contracts/performance.md#reuse-equivalent-work The value is read once and returned from then on.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the named values are held, as long as their owner.
 */
export function guardUnitGlobals(
  owners: readonly (readonly [
    label: string,
    owner: object,
    names: readonly string[],
  ])[],
  refuse: (deed: string) => never,
): void {
  for (const [label, owner, names] of owners)
    for (const name of names) {
      const value: unknown = Reflect.get(owner, name);
      Object.defineProperty(owner, name, {
        configurable: false,
        enumerable: Object.prototype.propertyIsEnumerable.call(owner, name),
        get: () => value,
        set: () => refuse(`replace ${label}.${name}`),
      });
    }
}
