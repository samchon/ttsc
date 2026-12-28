import path from "node:path";

import type { TtscProjectSpellings } from "../transform/filesystem/TtscProjectSpellings";
import { relativeToProject } from "../transform/filesystem/relativeToProject";

/**
 * Spell a file of the project below the name the project was opened by, or
 * answer `undefined` for a file outside it.
 *
 * Windows compares the names of a relative path without case, although a folder
 * can tell two such names apart. A file whose prefix differs from both names of
 * the project therefore belongs to it only if the folders themselves equate the
 * two paths.
 *
 * @param file The absolute path to spell.
 * @param project The two names of the project root.
 * @param identify The identity of a path under the case rule of each folder. It
 *   is asked only for a differing prefix.
 * @param platform The system the paths belong to; the running one by default.
 * @evidence contracts/common.md#principled-implementation A containment that text alone cannot prove is confirmed by the identity of the paths.
 * @evidence contracts/common.md#clear-and-simple-design One relative path gives both names, and at most three identities compare them.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No case is folded here; the owner of the folders decides.
 * @evidence contracts/common.md#meaningful-documentation States why Windows needs the second question and when it is asked.
 * @evidence contracts/portability.md#os-neutral-implementation The path rules of the given system are used explicitly, so every system can judge both.
 * @evidence contracts/performance.md#efficient-algorithms An equal prefix costs two joins. Only a differing one asks for identities.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller owns the case answers behind the identity.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
 */
export function projectSpelling(
  file: string,
  project: TtscProjectSpellings,
  identify: (file: string) => string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const paths = platform === "win32" ? path.win32 : path.posix;
  const below = relativeToProject(file, project, platform);
  if (below === undefined) return undefined;
  const named = paths.join(project.spelling, below);
  const physical = paths.join(project.physical, below);
  if (file === named || file === physical) return named;
  const key = identify(file);
  return key === identify(named) || key === identify(physical)
    ? named
    : undefined;
}
