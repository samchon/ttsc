import path from "node:path";

import { observeConfigCandidate } from "./observeConfigCandidate";

/**
 * Walk upward from `base` observing every candidate config filename in each
 * directory until a directory yields at least one regular file (or an
 * unreadable candidate halts the search), recording every observed input, hash,
 * and realpath.
 *
 * When `configFile` is a non-blank string, observes only that resolved path
 * without walking upward.
 *
 * @param props.base Anchor directory (resolved absolute path).
 * @param props.names Ordered candidate filenames per directory.
 * @param props.configFile Explicit `configFile` option, if provided.
 * @param props.stopOnUnreadable Stop walking if any candidate returns
 *   `unreadable` (preserving `unreadable` in the returned result so the caller
 *   can report or refuse).
 * @param props.read Optional file reader override passed to
 *   {@link observeConfigCandidate}.
 * @param props.resolveRealpath Optional physical-path resolver override passed
 *   to {@link observeConfigCandidate}.
 * @evidence contracts/common.md#principled-implementation Mirrors native upward discovery by checking every candidate in a directory before stopping, retaining absent candidates that could supersede or make a match ambiguous, and halting on unreadable candidates when requested.
 * @evidence contracts/common.md#clear-and-simple-design One loop handles both explicit `configFile` and upward discovery, returning observations and matches together.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Directories never stop upward search as files, and unreadable paths never silently fall through to an ancestor when `stopOnUnreadable` is set.
 * @evidence contracts/common.md#meaningful-documentation Parameters and return shape state explicit vs upward modes and unreadable handling.
 * @evidence contracts/portability.md#os-neutral-implementation Uses `path.resolve`/`path.join`/`path.dirname` and delegates native observations to `observeConfigCandidate`.
 * @evidence contracts/performance.md#efficient-algorithms Visits each candidate path at most once during discovery with zero repeated file reads.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Discovery observes current disk state; callers own caching of the returned fingerprints.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Retains only the returned candidate lists/maps; no handles survive return.
 */
export function discoverConfigInputs(props: {
  readonly base: string;
  readonly names: readonly string[];
  readonly configFile?: unknown;
  readonly stopOnUnreadable?: boolean;
  readonly read?: (file: string) => Uint8Array;
  readonly resolveRealpath?: (file: string) => string | null;
}): discoverConfigInputs.Result {
  const base = path.resolve(props.base);
  const inputs: string[] = [];
  const hashes: Record<string, string | null> = {};
  const realpaths: Record<string, string | null> = {};
  const matches: discoverConfigInputs.Match[] = [];
  let unreadable:
    | { readonly file: string; readonly error: unknown }
    | undefined;

  const record = (file: string): observeConfigCandidate.Result => {
    const observed = observeConfigCandidate(
      file,
      props.read,
      props.resolveRealpath,
    );
    inputs.push(file);
    if (observed.hash !== undefined) hashes[file] = observed.hash;
    realpaths[file] = observed.realpath;
    if (observed.kind === "unreadable" && unreadable === undefined) {
      unreadable = { file, error: observed.error };
    }
    return observed;
  };

  const finish = (): discoverConfigInputs.Result => ({
    hashes,
    inputs,
    matches,
    realpaths,
    ...(unreadable !== undefined ? { unreadable } : {}),
  });

  if (typeof props.configFile === "string" && props.configFile.trim() !== "") {
    const file = path.isAbsolute(props.configFile)
      ? path.resolve(props.configFile)
      : path.resolve(base, props.configFile);
    const observed = record(file);
    if (observed.kind === "file" || observed.kind === "directory") {
      matches.push({ file, observed });
    }
    return finish();
  }

  for (let directory = base; ; directory = path.dirname(directory)) {
    let foundFile = false;
    for (const name of props.names) {
      const candidate = path.join(directory, name);
      const observed = record(candidate);
      if (observed.kind === "file") {
        foundFile = true;
        matches.push({ file: candidate, observed });
      }
    }
    if (
      foundFile ||
      (props.stopOnUnreadable === true && unreadable !== undefined)
    ) {
      break;
    }
    const parent = path.dirname(directory);
    if (parent === directory) break;
  }

  return finish();
}

/**
 * Result types emitted by {@link discoverConfigInputs}.
 *
 * @evidence contracts/common.md#principled-implementation Separates matched config files, complete candidate hash/realpath maps and unreadable errors into explicit typed structures.
 * @evidence contracts/common.md#clear-and-simple-design Co-located namespace keeps result types adjacent to the single discovery owner.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Type namespace carries no implementation.
 * @evidence contracts/common.md#meaningful-documentation Describes matched entries and complete discovery outputs.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Type namespace carries no OS logic.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Type namespace runs no algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Type namespace caches nothing.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Caller owns returned records.
 */
export namespace discoverConfigInputs {
  /** One matched file (or explicit directory) returned by discovery. */
  export interface Match {
    readonly file: string;
    readonly observed: Extract<
      observeConfigCandidate.Result,
      { readonly kind: "directory" | "file" }
    >;
  }

  /** Complete candidate observations and matches of one discovery pass. */
  export interface Result {
    readonly hashes: Record<string, string | null>;
    readonly inputs: string[];
    readonly matches: Match[];
    readonly realpaths: Record<string, string | null>;
    readonly unreadable?: { readonly file: string; readonly error: unknown };
  }
}
