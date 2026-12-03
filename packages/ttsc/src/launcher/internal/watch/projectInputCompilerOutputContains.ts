import type { ProjectInputPathIdentityContext } from "../../../internal/pathIdentity/ProjectInputPathIdentityContext";

/**
 * Recognize an output subtree that contains only compiler products.
 *
 * An output directory can also contain declared inputs. Keep the project root
 * and any subtree sharing compiler membership eligible for observation. Cache
 * the membership comparison within the caller's identity transaction.
 *
 * @evidence contracts/common.md#principled-implementation A containing output qualifies only when it contains neither the declared project root nor a compiler input.
 * @evidence contracts/common.md#clear-and-simple-design One classification loop checks containment and reuses a membership answer indexed by physical identity transaction and output directory.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The caller's resolved compiler membership and path containment operation establish overlap. An output directory alone cannot suppress all project inputs.
 * @evidence contracts/common.md#meaningful-documentation The headline states the condition, and the next paragraph explains mixed input/output subtrees and the reuse lifetime.
 * @evidence contracts/portability.md#os-neutral-implementation The supplied identity operation owns case and physical containment, including native aliases and path boundaries.
 * @evidence contracts/performance.md#efficient-algorithms Each classification scans outputs and checks compiler membership at most once per containing output in the identity transaction. The membership traversal ends at the first overlap.
 * @evidence contracts/performance.md#reuse-equivalent-work One transaction stores both overlap outcomes by output and assumes unchanged compiler membership. A new identity context establishes a fresh transaction.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The supplied weak map retains only a boolean per examined output, scoped by the identity context. All iteration state is call-local and no resource is acquired.
 */
export function projectInputCompilerOutputContains(props: {
  compilerInputs: ReadonlyMap<string, string>;
  directoryOverlaps: WeakMap<
    Pick<ProjectInputPathIdentityContext, "isWithin">,
    Map<string, boolean>
  >;
  identities: Pick<ProjectInputPathIdentityContext, "isWithin">;
  location: string;
  outputs: ReadonlyMap<string, string>;
  projectRoot: string;
}): boolean {
  const {
    compilerInputs,
    directoryOverlaps,
    identities,
    location,
    outputs,
    projectRoot,
  } = props;
  let overlaps = directoryOverlaps.get(identities);
  if (overlaps === undefined) {
    overlaps = new Map();
    directoryOverlaps.set(identities, overlaps);
  }
  for (const output of outputs.values()) {
    if (!identities.isWithin(output, location)) continue;
    if (projectRoot !== "" && identities.isWithin(output, projectRoot))
      continue;
    let overlapsCompilerInput = overlaps.get(output);
    if (overlapsCompilerInput === undefined) {
      overlapsCompilerInput = false;
      for (const input of compilerInputs.values())
        if (identities.isWithin(output, input)) {
          overlapsCompilerInput = true;
          break;
        }
      overlaps.set(output, overlapsCompilerInput);
    }
    if (!overlapsCompilerInput) return true;
  }
  return false;
}
