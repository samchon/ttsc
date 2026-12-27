import path from "node:path";

/**
 * Keep a host observation only when every valid spelling of its path agrees.
 * Null records absence. A disagreement leaves the input without proof for
 * the rest of this reply, even if a third spelling repeats the first (#3461).
 *
 * The resident check rejects malformed entries. The transform keeps valid
 * neighbors and needs the conflicting paths to withdraw any exemptions.
 *
 * @evidence contracts/common.md#principled-implementation Compare normalized targets or exact digests, including explicit absence. A rejected key cannot reenter the result.
 * @evidence contracts/common.md#clear-and-simple-design Both protocols use one decoder. The callers decide how to handle malformed entries and contradictions.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No later observation or disk read can settle a disagreement.
 * @evidence contracts/common.md#meaningful-documentation The comment explains absence, conflicts and the two caller policies.
 * @evidence contracts/portability.md#os-neutral-implementation Absolute native paths use path.resolve without assuming a case policy or following links.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the entries and their path and witness bytes. Only conflicts need a rejection set.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each reply supplies its own observations.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns at most one value or conflict per resolved path. No earlier reply is retained.
 */
export function parseHostWitnesses(
  value: unknown,
  kind: "hash" | "realpath",
): {
  values?: Record<string, string | null>;
  conflicts?: Set<string>;
  malformed?: true;
} {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return { malformed: true };
  const result: ReturnType<typeof parseHostWitnesses> = {};
  for (const [file, raw] of Object.entries(value)) {
    if (
      !path.isAbsolute(file) ||
      (raw !== null &&
        (typeof raw !== "string" ||
          (kind === "hash"
            ? !/^[0-9a-f]{64}$/.test(raw)
            : !path.isAbsolute(raw))))
    ) {
      result.malformed = true;
      continue;
    }
    const key = path.resolve(file);
    if (result.conflicts?.has(key)) continue;
    const witness =
      kind === "realpath" && raw !== null ? path.resolve(raw) : raw;
    const values: Record<string, string | null> = (result.values ??= {});
    if (Object.hasOwn(values, key) && values[key] !== witness) {
      delete values[key];
      (result.conflicts ??= new Set()).add(key);
    } else values[key] = witness;
  }
  if (result.conflicts && Object.keys(result.values!).length === 0)
    delete result.values;
  return result;
}
