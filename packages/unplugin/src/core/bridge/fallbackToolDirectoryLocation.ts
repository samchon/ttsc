import path from "node:path";
import { unpluginState } from "ttsc/internal/unplugin-state";

import { userStateDirectory } from "../transform/filesystem/userStateDirectory";
import { BoundedMap } from "../transform/utils/BoundedMap";

/**
 * Name a host's private record directory so startup can identify its inventory
 * even when the storage lost qualification after a previous delivery.
 *
 * Only a found name is kept. The look for the user's directory can fail once
 * and succeed at the next request (samchon/ttsc#3954).
 *
 * @evidence contracts/common.md#principled-implementation The native temporary selector, current uid and resolved host root determine the same spelling used by fallbackToolDirectory. A failed look says nothing about the next one.
 * @evidence contracts/common.md#clear-and-simple-design The startup address is obtained separately from qualification for writing or replay.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A name neither creates the directory nor certifies that its contents may be accessed.
 * @evidence contracts/common.md#meaningful-documentation The comment explains why cache inventory needs the address independent of access, and which answer is kept.
 * @evidence contracts/portability.md#os-neutral-implementation The temporary selector supplies long physical spelling and native joins preserve the host volume.
 * @evidence contracts/performance.md#efficient-algorithms Resolving the host root precedes a memo lookup. A miss selects the native temporary parent, hashes the resolved root text and joins the managed path. A host without such a directory repeats the selection at each request.
 * @evidence contracts/performance.md#reuse-equivalent-work Names are shared for the same resolved root within a process. Consumers separately recheck native storage qualification.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Retains at most 64 least-recently-used resolved root names per process via BoundedMap. No handles are acquired.
 */
export function fallbackToolDirectoryLocation(
  root: string,
  /** Finds the user's state directory outside a host root, or throws. */
  locate: (root: string) => string = userStateDirectory.location,
): string | undefined {
  const key = path.resolve(root);
  let directory = BoundedMap.touch(FALLBACKS, key);
  if (directory === undefined) {
    try {
      directory = unpluginState.fallbackHostDirectory(locate(key), key);
      BoundedMap.set(FALLBACKS, key, directory, MAX_FALLBACKS);
    } catch {
      // No system temporary directory outside this host's project now.
    }
  }
  return directory;
}

const MAX_FALLBACKS = 64;

/** Each host root's fallback name, bounded per process. */
const FALLBACKS = new Map<string, string>();
