import fs from "node:fs";

import { keepDrive } from "../../../internal/pathIdentity/keepDrive";
import { RuntimeFilesystem } from "../../../launcher/internal/runtime/RuntimeFilesystem";

type Owner =
  | "selected config"
  | "extended config"
  | "project root"
  | "bundled Go executable";

/**
 * Resolve a project path before a reader uses its physical spelling. An
 * unavailable lookup retains the selected spelling. A POSIX physical path
 * outside UTF-8 cannot supply a string address for the compiler or VFS.
 *
 * @param location The path as it was selected.
 * @param owner What the path names, for the error.
 * @param realpath The native lookup. It throws for an unavailable path and
 *   returns a witness with a NUL for one no string can hold.
 * @evidence contracts/common.md#principled-implementation The native path either has a lossless string spelling, is unavailable and retains its lexical name, or proves an unsupported byte address and stops before the reader opens it.
 * @evidence contracts/common.md#clear-and-simple-design Selection, root ownership and config inheritance share one physical path policy.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A successful byte lookup cannot authorize opening the UTF-8 lookalike of another file.
 * @evidence contracts/common.md#meaningful-documentation Identifies the physical-path requirement and the difference between unavailable lookup and a known byte path.
 * @evidence contracts/portability.md#os-neutral-implementation The existing Windows realpath preserves alias behavior, and a link to a network share keeps its own path, which the compiler can open. POSIX native realpath uses byte-level witnesses and qualifies their string spelling before returning an address.
 * @evidence contracts/performance.md#efficient-algorithms One filesystem realpath attempt plus POSIX path encoding, with no directory listing or input read.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Mutable aliases require a fresh native lookup.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The helper retains only call-local path text and returns no handle.
 */
export function resolvePhysicalProjectPath(
  location: string,
  owner: Owner,
  realpath: (location: string) => string = nativeRealpath,
): string {
  return (
    resolvePhysicalProjectPath.lookup(location, owner, realpath) ?? location
  );
}

/**
 * Let a watch distinguish an unavailable config from a resolved direct path.
 *
 * @evidence contracts/common.md#principled-implementation A failed lookup has no physical spelling. An unrepresentable native path still raises the project path error.
 * @evidence contracts/common.md#clear-and-simple-design Readers and watchers use one lookup. Only readers that need a spelling substitute the selected name.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The result distinguishes success from failure even when the selected name matches the resolved path.
 * @evidence contracts/common.md#meaningful-documentation The lookup documents the unavailable result and the separate encoding error.
 * @evidence contracts/portability.md#os-neutral-implementation Native realpath follows links and the POSIX byte witness keeps undecodable paths distinct.
 * @evidence contracts/performance.md#efficient-algorithms One realpath attempt supplies both the target and its availability without a separate existence check.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each visit needs the current target.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The lookup retains no state or handles.
 */
export namespace resolvePhysicalProjectPath {
  /** Return null on lookup failure. Reject a known non-UTF-8 target. */
  export function lookup(
    location: string,
    owner: Owner,
    realpath: (location: string) => string = nativeRealpath,
  ): string | null {
    let physical: string;
    try {
      physical = realpath(location);
    } catch {
      return null;
    }
    if (physical.includes("\0"))
      throw Object.assign(
        new Error(`ttsc: ${owner} has no UTF-8 physical path: ${location}`),
        {
          code: "TTSC_UNREPRESENTABLE_PROJECT_PATH",
        },
      );
    return physical;
  }
}

/**
 * The host's physical path, as a byte witness where a string cannot hold it,
 * and never as a network path the compiler refuses (samchon/ttsc#3717).
 */
function nativeRealpath(location: string): string {
  return process.platform === "win32"
    ? keepDrive(location, fs.realpathSync(location))
    : RuntimeFilesystem.realpathWitness(location);
}
