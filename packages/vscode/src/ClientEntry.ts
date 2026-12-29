import type { ManagedClient } from "./ManagedClient";

/**
 * One language client that the registry holds for a project root.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The identity key and the stored root spelling are both kept, because a key
 *   computed again later can differ after the filesystem changes.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   The record joins a client with its root, its first start and its owned
 *   resources; the registry alone creates and removes it.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   A start in progress is visible through ready instead of being presented as
 *   a running client.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   Member comments state when ready settles and who reports its failure.
 *
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   ClientEntry only describes values and opens no file or process.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   ClientEntry is a type definition with no computation to cost.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   ClientEntry is a type definition and coordinates no work across requests.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   ClientEntry is a type definition; the registry owns its lifetime.
 */
export type ClientEntry<C extends ManagedClient> = {
  client: C;

  /** Physical identity key of the root when the entry was created. */
  id: string;

  /** Path and version of the launcher that started the client, and its config. */
  launcher: string;

  /**
   * Settles with the first start. The registry already reports a rejection, so
   * a reader may ignore it.
   */
  ready: Promise<void>;

  /**
   * Release what was created beside the client, such as a file watcher.
   *
   * @evidence contracts/common.md#principled-implementation
   *   Resources created with the client are released by the entry that owns it,
   *   so a replaced client leaves no watcher behind.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   One callback hides from the registry which resources a client has.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Release is separate from stop, so it also happens when stop fails.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   The comment names a file watcher as the kind of resource it releases.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   release is a function type and opens no file or process.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   release is a function type with no computation to cost.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   release is a function type; its implementation owns any reuse.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   release is a function type and holds no state, handle or task.
   */
  release: () => void;

  /** Project root in the spelling that opened the client. */
  root: string;
};
