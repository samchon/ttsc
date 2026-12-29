import fs from "node:fs";
import path from "node:path";
import { OwnedTempDirectory } from "ttsc/internal/owned-temp";
import { systemTempOutsideProject } from "ttsc/internal/system-temp";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { pathIsWithin } from "../filesystem/pathIsWithin";

/**
 * Create compiler scratch storage outside the project snapshot and watchers.
 *
 * The SDK alone decides which folders belong to a project. It refuses every
 * system temporary parent in one, except for what the account's home directory
 * marks, and ends with the installation's private
 * `node_modules/.cache/ttsc/temp`. A second search for markers here refused the
 * system's temporary directory of a Windows account whose home directory is a
 * repository (samchon/ttsc#4024).
 *
 * The adapter adds what the SDK cannot know. A parent named inside the project
 * is refused although it is a link that leads out. The created child's physical
 * address is checked again and returned, avoiding reuse of the candidate's
 * known lexical parent alias. These path observations do not pin directory
 * handles or rule out later native replacement. Failed candidates are skipped
 * only after their owned empty child is removed. The child names this process,
 * so a later one collects what a killed bundler left (`OwnedTempDirectory`).
 *
 * @evidence contracts/common.md#principled-implementation Preflight and postflight containment reject observed scratch addresses inside the project other than the SDK-verified installation private directory; returning the checked child spelling avoids knowingly reusing an unresolved parent alias, without certifying later topology cannot change.
 * @evidence contracts/common.md#clear-and-simple-design One bounded candidate loop owns creation and immediate rejection cleanup, while the capturing generation owns the lifetime of an accepted directory.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed outside-project check never falls back to project scratch, and rejected child cleanup failures propagate instead of being hidden as another candidate miss.
 * @evidence contracts/common.md#meaningful-documentation The native paragraphs explain both identity checks, the returned physical spelling and the ownership condition on skipping a failed candidate; inline comments justify postflight removal.
 * @evidence contracts/portability.md#os-neutral-implementation The shared SDK selector qualifies native system temporary parents. Adapter containment checks retain their injected project view, and the native filesystem creates and removes the random child.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Rejected random empty children receive synchronous removal attempts; failure propagates and can leave an artifact rather than silently skipping it. Accepted directory ownership transfers to capture's finally cleanup or its separately retained clock owner. No native directory handle pins these path identities against later replacement.
 * @evidence contracts/performance.md#efficient-algorithms A bounded SDK candidate scan observes project markers without enumerating directory contents, and only a child that left its judged parent is searched for them again. Allocation tries each accepted physical parent at most once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Scratch allocation is an ownership-bearing effect for one capture and must not be shared merely because two generations select the same candidate parent.
 */
export function createTransformScratchDirectory(
  projectRoot: string,
  filesystem: TtscTransformFilesystemOperations = DEFAULT_FILESYSTEM_OPERATIONS,
  /** System temporary directories in preference order; the system's by default. */
  temporaries?: Iterable<string>,
): string {
  const root = path.resolve(projectRoot);
  const canonicalRoot = filesystem.realpath(root);
  // The installation's private directory is the one location inside a
  // project the SDK yields, after every system candidate. Project walks and
  // watches skip node_modules, as the brokered watch probes below it rely on.
  const inProject = (location: string): boolean =>
    !systemTempOutsideProject.withinInstallationTemp(location) &&
    [root, canonicalRoot].some((directory) =>
      pathIsWithin(location, directory),
    );
  const canonicalCandidates = new Set<string>();
  let failure: unknown;
  for (const {
    spelling,
    directory: canonicalCandidate,
  } of systemTempOutsideProject.candidates(root, undefined, temporaries)) {
    if (
      inProject(spelling) ||
      inProject(canonicalCandidate) ||
      canonicalCandidates.has(canonicalCandidate)
    ) {
      continue;
    }
    canonicalCandidates.add(canonicalCandidate);
    let directory: string;
    try {
      directory = OwnedTempDirectory.create(
        "ttsc-unplugin-",
        canonicalCandidate,
      );
    } catch (error) {
      failure = error;
      continue;
    }
    let canonicalDirectory: string;
    try {
      canonicalDirectory = filesystem.realpath(directory);
    } catch (error) {
      // A child this call created and cannot remove is a leak, not a skipped
      // candidate, so its removal failure propagates.
      OwnedTempDirectory.forget(directory);
      fs.rmdirSync(directory);
      failure = error;
      continue;
    }
    // Use the postflight canonical spelling from this point onward. Returning
    // the candidate-relative spelling would let another process retarget its
    // parent symlink/junction after validation, redirecting compiler writes or
    // the final recursive removal into the project through that known alias.
    // The returned path still is not an atomic handle against later replacement.
    // The SDK has judged the parent, so only a child elsewhere is new to it.
    if (
      !inProject(canonicalDirectory) &&
      (path.dirname(canonicalDirectory) === canonicalCandidate ||
        systemTempOutsideProject.outsideProjectTrees(canonicalDirectory))
    ) {
      return canonicalDirectory;
    }
    // Refuse the result and synchronously remove only our empty random child
    // through the identity that the postflight check just classified.
    OwnedTempDirectory.forget(directory);
    fs.rmdirSync(canonicalDirectory);
  }
  throw (
    failure ??
    new Error("ttsc: no temporary directory exists outside the project")
  );
}
