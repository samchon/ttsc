import crypto from "node:crypto";
import fs from "node:fs";

import { RuntimeFilesystem } from "../launcher/internal/runtime/RuntimeFilesystem";
import { HostInputObservationPhase } from "../plugin/internal/load/HostInputObservationPhase";
import { isMissingPathError } from "../system/path/isMissingPathError";

/**
 * Observe one plugin configuration candidate's existence, content bytes,
 * SHA-256 digest, and lossless physical path in a single safe pass.
 *
 * Unifies the config-candidate observation previously duplicated across `ttsc`,
 * `@ttsc/banner`, `@ttsc/strip`, and `@ttsc/lint`, keeping every safety guard:
 *
 * - Distinguishes absent (`ENOENT`/`ENOTDIR`) from unreadable
 *   (`EACCES`/`ELOOP`/etc.).
 * - Reports directories with `HostInputObservationPhase.DIRECTORY_HASH` without
 *   allowing any regular file to publish that marker digest (#3343).
 * - Opens regular files with `O_NONBLOCK` so a FIFO replacing the candidate
 *   cannot hang discovery (#3572), and re-checks `fstatSync` `dev`/`ino` and
 *   `isFile()` against the initial `statSync` before reading.
 * - Reads the file bytes once and returns `content` alongside `hash` so callers
 *   such as `@ttsc/lint` never pay a second read (#3467).
 * - Resolves physical paths via `RuntimeFilesystem.hostInputRealpath` so
 *   non-UTF-8 POSIX byte paths are never lossily misreported.
 *
 * @param file Candidate path to observe.
 * @param read Optional file reader override for callers with custom I/O seams;
 *   when omitted, performs the `O_NONBLOCK` + `fstatSync` guarded descriptor
 *   read.
 * @param resolveRealpath Optional physical-path resolver override; defaults to
 *   `RuntimeFilesystem.hostInputRealpath`. Missing-path errors (`ENOENT`/
 *   `ENOTDIR`) return `absent` and other errors return `unreadable`.
 * @evidence contracts/common.md#principled-implementation Combines non-blocking regular-file open, dev/ino TOCTOU validation, directory-marker collision refusal, unreadable-error distinction and lossless realpath in one owner.
 * @evidence contracts/common.md#clear-and-simple-design Returns a four-variant discriminated union (`absent`, `unreadable`, `directory`, `file`) so callers handle every outcome explicitly.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never treats unreadable paths as absent, never blocks on FIFOs, and never lets a regular file forge `DIRECTORY_HASH`.
 * @evidence contracts/common.md#meaningful-documentation Prose lists every preserved security and performance invariant and the optional reader seam.
 * @evidence contracts/portability.md#os-neutral-implementation Uses `O_NONBLOCK` where defined, bigint `dev`/`ino` on all platforms, `isMissingPathError` for `ENOENT`/`ENOTDIR`, and `RuntimeFilesystem.hostInputRealpath` for native byte paths.
 * @evidence contracts/performance.md#efficient-algorithms Absent candidates cost one `statSync` without exceptions; present regular files pay one stat, one realpath, one guarded read and one SHA-256 pass.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each observation reads current disk state; callers own phase/cache reuse.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Descriptors always close in `finally`; returned bytes and hashes belong to the caller.
 */
export function observeConfigCandidate(
  file: string,
  read?: (file: string) => Uint8Array,
  resolveRealpath: (
    file: string,
  ) => string | null = RuntimeFilesystem.hostInputRealpath,
): observeConfigCandidate.Result {
  let stat: fs.BigIntStats | undefined;
  try {
    stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
  } catch (error) {
    if (!isMissingPathError(error)) {
      return { kind: "unreadable", error, realpath: null };
    }
  }
  if (stat === undefined) return ABSENT;
  let realpath: string | null;
  try {
    realpath = resolveRealpath(file);
  } catch (error) {
    if (isMissingPathError(error)) return ABSENT;
    return { kind: "unreadable", error, realpath: null };
  }
  if (stat.isDirectory()) {
    return {
      kind: "directory",
      hash: HostInputObservationPhase.DIRECTORY_HASH,
      realpath,
    };
  }
  if (!stat.isFile()) return { kind: "file", realpath };
  try {
    const content =
      read !== undefined ? read(file) : readGuardedRegularFile(file, stat);
    if (content === undefined) return { kind: "file", realpath };
    const hash = crypto.createHash("sha256").update(content).digest("hex");
    if (hash === HostInputObservationPhase.DIRECTORY_HASH) {
      return { kind: "file", content, realpath };
    }
    return { kind: "file", content, hash, realpath };
  } catch {
    return { kind: "file", realpath };
  }
}

/**
 * Result union emitted by {@link observeConfigCandidate}.
 *
 * @evidence contracts/common.md#principled-implementation Discriminates absent, unreadable, directory and regular-file observations so callers never conflate missing files with read failures or directories.
 * @evidence contracts/common.md#clear-and-simple-design Co-located namespace keeps the discriminated union adjacent to its sole producer.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Type namespace carries no implementation.
 * @evidence contracts/common.md#meaningful-documentation Documents the candidate observation union.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Type namespace carries no OS logic.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Type namespace runs no algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Type namespace caches nothing.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Caller owns returned observation objects.
 */
export namespace observeConfigCandidate {
  /** Discriminated observation of one config candidate path. */
  export type Result =
    | { readonly kind: "absent"; readonly hash: null; readonly realpath: null }
    | {
        readonly kind: "unreadable";
        readonly error: unknown;
        readonly hash?: undefined;
        readonly realpath: null;
      }
    | {
        readonly kind: "directory";
        readonly hash: string;
        readonly realpath: string | null;
      }
    | {
        readonly kind: "file";
        readonly content?: Uint8Array;
        readonly hash?: string;
        readonly realpath: string | null;
      };
}

const ABSENT: observeConfigCandidate.Result = {
  kind: "absent",
  hash: null,
  realpath: null,
};

function readGuardedRegularFile(
  file: string,
  expected: fs.BigIntStats,
): Buffer | undefined {
  const descriptor = fs.openSync(
    file,
    fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0),
  );
  try {
    const opened = fs.fstatSync(descriptor, { bigint: true });
    if (
      !opened.isFile() ||
      opened.dev !== expected.dev ||
      opened.ino !== expected.ino
    ) {
      return undefined;
    }
    return fs.readFileSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}
