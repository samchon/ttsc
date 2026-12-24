import path from "node:path";

import { OwnedTempDirectory } from "./OwnedTempDirectory";
import { systemTempOutsideProject } from "./systemTempOutsideProject";

/**
 * Allocate below a private parent qualified against the operation's project
 * roots and the invoking process. A consumer without a project root, such as an
 * orphan emit in a runtime without a manifest, relies on the native selector to
 * exclude marked project directories.
 *
 * The selector's candidates end with the project's private
 * `node_modules/.cache/ttsc/temp`, so a project whose every system temp parent
 * is refused still allocates. Without a project root or a usable installation,
 * the allocation fails.
 *
 * A failed postflight can leave an allocation whose ownership was unproven. The
 * directory's name tells its owner, so a later process removes what a killed
 * one left (`OwnedTempDirectory`).
 *
 * @param temporaries The system temporary directories to consider, in order;
 *   those of this process and platform by default.
 * @evidence contracts/common.md#principled-implementation A project consumer supplies the project it actually read, including a custom config outside the process cwd. A projectless consumer relies on the selector's project markers. The selector's last candidate is the project's ignored installation directory.
 * @evidence contracts/common.md#clear-and-simple-design The system selector owns placement, including its installation fallback, and the owned directory its name, allocation and collection.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Ambient temp must pass the same project-boundary check as each platform fallback. No second fallback rule lives here.
 * @evidence contracts/common.md#meaningful-documentation Identifies the operation roots, the last candidate, the failure case and the allocation owner.
 * @evidence contracts/portability.md#os-neutral-implementation Delegates native containment, aliases, platform candidates and the installation directory to the system selector.
 * @evidence contracts/performance.md#efficient-algorithms Observes supplied roots and candidate ancestry; only a process's first allocation lists the chosen parent, for the collection. Only permission refusals advance to a second allocation, and the installation directory is reached only after every system candidate.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each allocation requires current observations and a unique destination.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The accepted physical directory transfers to the operation for cleanup, and a later process collects it after a kill. Failed postflight can retain an allocation, including when a permission refusal advances to another parent. This helper retains no native handles.
 */
export function createProjectTempDirectory(
  prefix: string,
  projectRoot?: string,
  additionalProjectRoots?: readonly string[],
  temporaries?: Iterable<string>,
): string {
  let refusal: unknown;
  const cwd = process.cwd();
  for (const { directory } of systemTempOutsideProject.candidates(
    projectRoot ?? path.parse(cwd).root,
    [
      ...(additionalProjectRoots ?? []),
      ...(projectRoot === undefined
        ? []
        : systemTempOutsideProject.invocationRoot(cwd)),
    ],
    temporaries,
  )) {
    try {
      return OwnedTempDirectory.create(prefix, directory);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "EACCES" && code !== "EPERM" && code !== "EROFS")
        throw error;
      refusal ??= error;
    }
  }
  throw (
    refusal ??
    new Error(
      projectRoot === undefined
        ? "ttsc: no existing system temporary directory"
        : `ttsc: no existing system temporary directory outside ${projectRoot}`,
    )
  );
}
