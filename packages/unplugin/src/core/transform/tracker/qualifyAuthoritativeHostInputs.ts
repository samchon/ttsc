import path from "node:path";
import { isMissingPathError } from "ttsc/internal/missing-path";
import type { FilesystemPathIdentityContext } from "ttsc/path-identity";

import type { TtscProjectSpellings } from "../filesystem/TtscProjectSpellings";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { pathIdentityKey } from "../filesystem/pathIdentityKey";
import { relativeToProject } from "../filesystem/relativeToProject";
import { hostInputRealpath } from "../inputs/hostInputRealpath";
import { missingPathProbe } from "../inputs/missingPathProbe";
import { pathTraversesSymbolicLink } from "./pathTraversesSymbolicLink";

/**
 * Filter caller-claimed covered inputs down to those qualified for silent
 * notification proof.
 *
 * Excludes inputs whose parent directory has an unknown case policy, inputs
 * traversing a symbolic link below their watched directory, lexical symlinks or
 * multi-link regular files, and inputs whose physical target disagrees with
 * their resolved identity.
 *
 * @evidence contracts/common.md#principled-implementation Admits only inputs with known directory case policy, no traversed link below the watched directory, no symlink or hard-link aliasing, and consistent realpath identity.
 * @evidence contracts/common.md#clear-and-simple-design Single qualification pass over `covered` separated from watch construction and event classification.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unmeasured case policy, non-missing lstat errors, symlinks, and hard links all stay off silent coverage so metadata validation runs.
 * @evidence contracts/common.md#meaningful-documentation Native prose enumerates every exclusion rule governing notification authority.
 * @evidence contracts/portability.md#os-neutral-implementation Uses the filesystem's path dialect (`win32`/`posix`), observed directory case capability, and native link/realpath checks without OS guesses.
 * @evidence contracts/performance.md#efficient-algorithms Single pass over `covered` reusing a shared `linkedAncestors` memo and `identities` transaction without intermediate array allocations.
 * @evidence contracts/performance.md#reuse-equivalent-work Shares ancestor link observations and path identity memos across all inputs in one tracker construction.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns the qualified `Set<string>` to the tracker owner and retains no state.
 */
export function qualifyAuthoritativeHostInputs(props: {
  covered: ReadonlySet<string>;
  filesystem: TtscTransformFilesystemOperations;
  identities: FilesystemPathIdentityContext;
  internal: TtscProjectSpellings | undefined;
  paths: typeof path.posix | typeof path.win32;
}): Set<string> {
  const { covered, filesystem, identities, internal, paths } = props;
  const internalRoot = internal?.spelling;
  const linkedAncestors = new Map<string, boolean>();
  const authoritative = new Set<string>();
  for (const raw of covered) {
    const input = paths.resolve(raw);
    if (identities.caseSensitive(paths.dirname(input)) === undefined) {
      continue;
    }
    const watched =
      internal !== undefined &&
      relativeToProject(input, internal, filesystem.platform) !== undefined
        ? internalRoot
        : filesystem.exists(input)
          ? paths.dirname(input)
          : missingPathProbe(input, filesystem).directory;
    if (
      pathTraversesSymbolicLink(input, filesystem, linkedAncestors, watched)
    ) {
      continue;
    }
    try {
      const lexical = filesystem.lstat(input);
      if (lexical.isSymbolicLink() || (lexical.isFile() && lexical.nlink > 1n))
        continue;
    } catch (error) {
      if (!isMissingPathError(error)) continue;
    }
    const target = hostInputRealpath(input, filesystem);
    if (
      target === null ||
      pathIdentityKey(target, identities) === pathIdentityKey(input, identities)
    ) {
      authoritative.add(input);
    }
  }
  return authoritative;
}
