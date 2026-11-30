import path from "node:path";

/**
 * Decode optional workspace project paths from a check host.
 *
 * @evidence contracts/common.md#principled-implementation A missing field delegates nothing. A present list must contain absolute native paths so the receiving cwd cannot select a different project.
 * @evidence contracts/common.md#clear-and-simple-design The one-shot observation reader owns decoding, and this validator owns the path constraint on its optional workspace field.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Invalid paths are rejected rather than resolved against an invented origin.
 * @evidence contracts/common.md#meaningful-documentation The comment identifies the check host as the producer and the field as optional.
 * @evidence contracts/portability.md#os-neutral-implementation Node's native absolute-path test keeps host path syntax. No filesystem access or casing conversion occurs.
 * @evidence contracts/performance.md#efficient-algorithms Validation visits the list once and checks path strings without allocating a copy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work No past host responses are retained or reused.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned record borrows the decoded list and owns no handle or history.
 */
export function parseWorkspaceCheckConfigs(value: unknown): {
  workspaceConfigs?: readonly string[];
} {
  if (value === undefined) return {};
  if (
    !Array.isArray(value) ||
    !value.every(
      (config) => typeof config === "string" && path.isAbsolute(config),
    )
  )
    throw new Error("expected absolute workspace project config paths");
  return { workspaceConfigs: value };
}
