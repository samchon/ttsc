import type { HostWatchBridge } from "../bridge/HostWatchBridge";

/**
 * Tell a watching webpack or Rspack compiler's bridge that its compile ended,
 * and which of the bridge's files it depends on (`HostWatchBridge.compiled`),
 * read from the compilation's own file dependencies.
 *
 * The host's completed-compilation dependency collection determines which files
 * its watcher is expected to hear. The bridge forgets the modules absent from
 * that collection; input observation remains. This report does not prove a
 * generation's inputs or acknowledge that a run has been answered.
 *
 * Membership uses the host collection's native record spelling exactly. Its
 * inclusion of restored modules' dependencies is a host premise, not a
 * filesystem/watch-delivery proof supplied by this adapter.
 *
 * The collection is read once, although both hosts offer a `has` of their own.
 * Rspack's copies the whole list out of its native side at each call, and the
 * bridge asks once per delivered module.
 *
 * @param bridge The session's bridge, when one is open.
 * @param dependencies The ended compilation's `fileDependencies`: absolute
 *   paths.
 * @evidence contracts/common.md#principled-implementation Actual dependency membership marks host-watched records for the bridge's repeated-signal policy; it does not certify generation proof or answer owed signals.
 * @evidence contracts/common.md#clear-and-simple-design The adapter passes one membership predicate to the existing bridge, built the same way for both hosts.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The actual dependency collection decides acknowledgment, without target-name exceptions or a synthetic success when the bridge is absent.
 * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes host dependency membership, suspended repeated moves, retained observation/owed signals, the host cache premise and why the collection is read once.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Native absolute record spellings are compared by exact Set membership. No
 *   case/URL/slash rewrite or physical alias claim substitutes for the
 *   dependency representation the host actually supplied.
 * @evidence contracts/performance.md#efficient-algorithms
 *   One Set of the N dependencies answers one lookup per delivered module, so
 *   a report costs their sum. Asking Rspack's own has would cost their
 *   product. Missing bridge does no work.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   All record queries in this report share one dependency Set. A later
 *   compilation supplies a new population; no cross-compilation index is
 *   retained from this report.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   The membership closure and its Set are synchronous call-local state.
 *   Bridge-owned unwatched/owed state and signaling timers stay with its owner;
 *   this adapter acquires no retained handle/task.
 */
export function reportCompiledProjectRecords(
  bridge: HostWatchBridge | undefined,
  dependencies: Iterable<string>,
): void {
  if (bridge === undefined) return;
  const files = new Set(dependencies);
  bridge.compiled((file) => files.has(file));
}
