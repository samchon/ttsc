import { pluginSourceState } from "ttsc/plugin-source";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { pluginBuildEnvironments } from "./pluginBuildEnvironments";
import { pluginSourceFilesDigest } from "./pluginSourceFilesDigest";

/**
 * Whether one plugin source directory still holds the state a transform
 * reported for it: its sources and the environment a build there is keyed on
 * (samchon/ttsc#1493).
 *
 * The view's build-environment reading is reused while its toolchain witnesses
 * hold, and is read again before a mismatch rejects the state. This avoids
 * repeatedly rejecting a new build solely because the consumer retained an
 * older environment reading.
 *
 * The source digest is reused only while metadata and fresh clock-separability
 * evidence permit it. Otherwise source bytes are read again. Unavailable source
 * or environment observations return false rather than proving unchanged state.
 * Async generation and delivery owners can supply an environment they just
 * qualified through the shared reading owner. That path performs no cold native
 * fallback. A fresh environment cannot repair a redirected root (#3457).
 *
 * @param directory The source directory, as the envelope names it.
 * @param state The state the envelope, a record, or a capture recorded.
 * @param filesystem The operations whose clock reference the caller refreshed.
 * @param prepared Current environment and optional refresh batch.
 * @param projectRoot Project whose plugin cache records prove the sources and
 *   the SDK in a new process (samchon/ttsc#1725).
 * @evidence contracts/common.md#principled-implementation A physical root and readable digest precede the build-state comparison. Only that comparison can request a fresh environment. Both callers reject a redirected or unavailable source.
 * @evidence contracts/common.md#clear-and-simple-design This adapter supplies a proven source digest and the view's environment to ttsc's state composition; only the one refresh before a refusal is decided here.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The fresh environment comparison corrects an actual stale environment witness; unreadable source is not hidden by expected state exceptions or perpetual compensating retries.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain source versus environment proof, failure semantics and refreshed-clock parameters, followed by separated tags under documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation OS-neutral source/environment comparison uses the build's native boundaries. Injected metadata must describe that same native source tree; arbitrary foreign-filesystem views are not established by this adapter.
 * @evidence contracts/performance.md#efficient-algorithms One realpath checks the root. One digest serves the prepared comparison or both synchronous comparisons. A mismatch appends at most one directory to the caller's batch.
 * @evidence contracts/performance.md#reuse-equivalent-work Metadata-proven source digests and current native environment witnesses qualify reuse; async preparation and synchronous mismatch refresh remain distinct owning paths. A named project lets the source and SDK readings come from its plugin cache records across processes.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This comparison acquires no retained source cache or native handle; digest storage and process-environment retention have separate owners.
 */
export function pluginSourceHolds(
  directory: string,
  state: string,
  filesystem: TtscTransformFilesystemOperations = DEFAULT_FILESYSTEM_OPERATIONS,
  prepared?: { environment: string | undefined; refresh?: string[] },
  projectRoot?: string,
): boolean {
  try {
    // A root reported by the build is physical, even if its declaration
    // used an alias. Equal bytes behind a new link cannot prove that choice.
    if (filesystem.realpath(directory) !== directory) return false;
    const sourceDigest = pluginSourceFilesDigest(
      directory,
      filesystem,
      projectRoot,
    );
    const holds = (environment: string): boolean =>
      pluginSourceState(directory, { environment, sourceDigest }) === state;
    if (prepared !== undefined) {
      if (prepared.environment !== undefined && holds(prepared.environment))
        return true;
      prepared.refresh?.push(directory);
      return false;
    }
    const environments = pluginBuildEnvironments(filesystem);
    return (
      holds(environments.read(directory, false, projectRoot)) ||
      holds(environments.read(directory, true, projectRoot))
    );
  } catch {
    return false;
  }
}
