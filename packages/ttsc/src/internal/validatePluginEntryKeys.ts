/**
 * Reject any `tsconfig` plugin-entry key in `entry` that is not present in
 * `allowed`.
 *
 * When multiple unsupported keys exist, always reports the lexicographically
 * smallest key so diagnostics never depend on object property insertion order,
 * matching Go's `driver.ValidatePluginEntryKeys`. Optional `guidance` is
 * appended after a semicolon.
 *
 * @param pluginName Package or plugin identifier prefixing the error message.
 * @param entry Raw `tsconfig` plugin-entry record, or `undefined`/`null`.
 * @param allowed Set or list of accepted plugin-entry keys.
 * @param guidance Optional guidance appended after `"; "` when provided.
 * @throws {Error} When `entry` contains any own key outside `allowed`.
 * @evidence contracts/common.md#principled-implementation Scanning all own entry keys and selecting the lexicographically smallest unsupported key guarantees deterministic diagnostics independent of property insertion order, matching Go `driver.ValidatePluginEntryKeys`.
 * @evidence contracts/common.md#clear-and-simple-design One shared helper owns `tsconfig` plugin-entry key validation while each plugin supplies its own `pluginName`, allowed key set and guidance text.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Allowed keys and guidance are caller policy with no hardcoded plugin names or special-cased keys.
 * @evidence contracts/common.md#meaningful-documentation Native prose states deterministic lexicographic selection, Go parity and optional guidance formatting.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Key validation inspects in-memory strings with no filesystem, path or process boundary.
 * @evidence contracts/performance.md#efficient-algorithms A single pass over `Object.keys(entry)` tracks the minimum unsupported key without sorting or allocating an intermediate unsupported-key array.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Validation inspects one caller-owned record with no shared state or cache.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No handles or state are retained beyond a thrown error.
 */
export function validatePluginEntryKeys(
  pluginName: string,
  entry: Readonly<Record<string, unknown>> | null | undefined,
  allowed: ReadonlySet<string> | readonly string[],
  guidance?: string,
): void {
  if (entry === null || entry === undefined) return;
  const accepted = Array.isArray(allowed)
    ? new Set<string>(allowed)
    : (allowed as ReadonlySet<string>);
  let unsupported: string | undefined;
  for (const key of Object.keys(entry)) {
    if (accepted.has(key)) continue;
    if (unsupported === undefined || key < unsupported) unsupported = key;
  }
  if (unsupported === undefined) return;
  const prefix = `${pluginName}: tsconfig plugin entry contains unsupported key ${JSON.stringify(unsupported)}`;
  throw new Error(
    guidance !== undefined && guidance.length !== 0
      ? `${prefix}; ${guidance}`
      : prefix,
  );
}
