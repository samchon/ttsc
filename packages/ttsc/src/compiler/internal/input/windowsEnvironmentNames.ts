/**
 * Index the spelling each variable has in a Windows environment.
 *
 * Node takes the lexically first spelling of a name within one layer. Index
 * names alone so a caller checking one variable reads no unrelated values.
 * Child processes group names by uppercase spelling. A launcher with its own
 * lookup rule can supply the same fold that it uses for a requested name.
 *
 * @evidence contracts/common.md#principled-implementation Each folded name selects the minimum original spelling regardless of insertion order.
 * @evidence contracts/common.md#clear-and-simple-design Merging layers and replaying recorded reads share the same selection rule.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts All own enumerable names participate without guessing which variables matter.
 * @evidence contracts/common.md#meaningful-documentation The comment explains the selected spelling and why values remain with the caller.
 * @evidence contracts/portability.md#os-neutral-implementation Callers select this rule only for Windows child environments.
 * @evidence contracts/performance.md#efficient-algorithms A single enumeration and one map lookup per spelling avoid sorting or rescanning for each read.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller owns the snapshot and the lifetime of this index.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The returned map contains only names from one layer and no environment values.
 */
export function windowsEnvironmentNames(
  layer: NodeJS.ProcessEnv,
  fold: (key: string) => string = (key) => key.toUpperCase(),
): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const key of Object.keys(layer)) {
    const identity = fold(key);
    const previous = names.get(identity);
    if (previous === undefined || key < previous) names.set(identity, key);
  }
  return names;
}
