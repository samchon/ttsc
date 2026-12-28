import type { FilesystemPathIdentityContext } from "ttsc/path-identity";
import { createCaseSensitivityObservations } from "ttsc/path-identity";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "./DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "./TtscTransformFilesystemOperations";
import { createHostPathIdentityContext } from "./createHostPathIdentityContext";

/**
 * Create the path-identity resolver of a watch.
 *
 * A directory whose case policy the system did not tell in time makes the
 * resolver of a compile throw (`CommandDeadlineError`), because a slow machine
 * must not get another result without a word. A watch asks from the callback of
 * a watcher or a timer. Nobody could catch the error there, and it would end
 * the host (samchon/ttsc#3781). The policy is unknown instead, and every watch
 * already reads an unknown policy as a missing proof.
 *
 * @evidence contracts/common.md#principled-implementation An unanswered question is unknown, and the unknown value of the shared resolver carries it to each reader.
 * @evidence contracts/common.md#clear-and-simple-design It wraps the case answers and leaves the resolution to the resolver of a compile.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No policy is guessed: neither a sensitive nor an insensitive directory is claimed.
 * @evidence contracts/common.md#meaningful-documentation The prose names the caller, why it cannot take the error and what an unknown policy means.
 * @evidence contracts/portability.md#os-neutral-implementation Only Windows starts a command for the policy, and every system takes this one path.
 * @evidence contracts/performance.md#efficient-algorithms One more call per asked directory.
 * @evidence contracts/performance.md#reuse-equivalent-work The context keeps each answer, the unknown one too, so a slow command is not started again for one event.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The answers live as long as the context, which its caller owns.
 */
export function createWatchPathIdentityContext(
  filesystem: TtscTransformFilesystemOperations = DEFAULT_FILESYSTEM_OPERATIONS,
  /** Case answers of the same filesystem; omitted, the filesystem is asked. */
  caseSensitive: TtscTransformFilesystemOperations["caseSensitive"] = filesystem.caseSensitive,
): FilesystemPathIdentityContext {
  const probe =
    caseSensitive ??
    createCaseSensitivityObservations({
      lstat: filesystem.lstat,
      platform: filesystem.platform,
      readdir: (directory) =>
        filesystem.readdir(directory).map((entry) => entry.name),
      realpath: filesystem.realpath,
    });
  return createHostPathIdentityContext(filesystem, (directory) => {
    try {
      return probe(directory);
    } catch {
      return undefined;
    }
  });
}
