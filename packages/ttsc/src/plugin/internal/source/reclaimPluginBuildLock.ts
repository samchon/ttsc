import type { PluginBuildLockFence } from "./PluginBuildLockFence";
import { PluginBuildLockProtocol } from "./PluginBuildLockProtocol";

/**
 * Retire exactly the generation carried by an abandoned observation, by its
 * observer-protected tombstone identity.
 *
 * Returns false when another retire already made progress or the fence is
 * invalid; unexpected filesystem failures propagate.
 *
 * @evidence contracts/common.md#principled-implementation Retirement uses the observed generation's reserved destination.
 * @evidence contracts/common.md#clear-and-simple-design The operation derives the coordination directory and passes the fence on, without taking acquisition or process-liveness responsibility.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Reclamation uses the caller's observed token rather than refreshing it to a successor or deleting current recursively.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs describe the race result, invalid fences and error propagation before the tags.
 * @evidence contracts/portability.md#os-neutral-implementation The protocol owns native rename differences; Windows sharing refusals use its capability probe instead of weakening retirement to unlinking.
 * @evidence contracts/performance.md#efficient-algorithms Retirement addresses one deterministic destination rather than scanning historical owners. Eligible Windows refusals add sibling capability probes and synchronous poll waits, without a retry-count or elapsed-time bound; the probe does not establish a peer read as the refusal's cause.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Retirement changes ownership and cannot be reused as a cached boolean; repeated callers must attempt the generation's atomic destination themselves.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources Retirement transfers ownership into history; cooperating collectors require holder/observer absence before removing it. Eligible native retries can block indefinitely, and best-effort probe removal may leave empty siblings.
 */
export function reclaimPluginBuildLock(
  lockDir: string,
  fence: PluginBuildLockFence,
): boolean {
  return PluginBuildLockProtocol.retireV3PluginBuildLock(
    PluginBuildLockProtocol.pluginBuildLockProtocolDir(lockDir),
    fence.generation,
  );
}
