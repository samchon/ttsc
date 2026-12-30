import type { CapabilityPluginResolver } from "ttsc";

import type { IPublishedArtifacts } from "./IPublishedArtifacts";

/**
 * Publication paired with the exact resolver-owned asynchronous proof. The
 * session releases this proof on replacement or resolver shutdown.
 *
 * @evidence contracts/common.md#principled-implementation The publication inputs remain separate from the exact discovery generation's opaque validity query.
 * @evidence contracts/common.md#clear-and-simple-design Besides the owner of the discovery, it adds only what decides a later question: the sources that can add to the set and the publishers to open again.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The original SDK authority supplies currentness rather than a consumer-reconstructed watch list.
 * @evidence contracts/common.md#meaningful-documentation Native prose identifies asynchronous proof identity and release ownership.
 * @evidenceExclude contracts/performance.md#efficient-algorithms This data shape selects no computation strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The producing and freshness operations decide whether consumers may reuse it.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The holder must release discovery after replacement; resolver close also drops all retained proofs.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation This representation performs no filesystem or process operation.
 */
export interface IPublishedArtifactsResident extends Omit<
  IPublishedArtifacts,
  "discovery"
> {
  /** Owning asynchronous discovery authority, released by the session. */
  discovery: CapabilityPluginResolver.Resolution;

  /**
   * What a source change can still add to the set; absent when it is complete.
   *
   * A sidecar succeeds with less than the documents hold while the project's
   * configuration is invalid, a rule rejects the Program, or no source
   * activates a claim. The sources behind the last two are no inputs of the
   * publication, so a source change alone can bring the rest.
   */
  pending?: {
    /** Absolute globs of the sources that can add to it; empty for any. */
    sources: readonly string[];

    /** File time from which a source may be newer than the one asked about. */
    since: number;
  };

  /**
   * Binaries of the publishers that could not read their configuration.
   *
   * Such a publisher knows the verb and answers it once the configuration is
   * repaired, so its resident sidecar may be opened again.
   */
  broken: readonly string[];
}
