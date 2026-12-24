import type { TtscTransformFilesystemOperations } from "@ttsc/unplugin/api";
import {
  WatchInputWitnesses,
  projectMembershipMatches,
} from "@ttsc/unplugin/api";

import {
  type TransformEvidence,
  type TransformEvidenceRound,
  validateTransformEvidence,
} from "./transformEvidence";

/**
 * Validates cached results in rounds, so the reads Metro has in flight share
 * one observation of each input (samchon/ttsc#2273).
 *
 * A read joins the round that starts at the next turn of the event loop. The
 * round closes to new reads before it observes anything, so every fact it
 * answers with is newer than the start of each read in it. A round blocks the
 * loop while it reads, and the store reads that finish meanwhile form the next
 * one. The number of rounds therefore follows the depth of the module graph
 * rather than the number of modules.
 *
 * @evidence contracts/common.md#principled-implementation Members join before the round's first observation and none joins after it, so no read uses a fact older than itself.
 * @evidence contracts/common.md#clear-and-simple-design The validator owns only the grouping; comparison and observation stay with their owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No verdict outlives its round, and no time window extends one.
 * @evidence contracts/common.md#meaningful-documentation The comment states when a round starts, who joins it and why its facts are current.
 * @evidence contracts/portability.md#os-neutral-implementation Grouping uses the event loop alone.
 * @evidence contracts/performance.md#efficient-algorithms A round observes its distinct inputs once, and walks the directories of each distinct project once, whatever the number of results that name them.
 * @evidence contracts/performance.md#reuse-equivalent-work Rounds share the witnesses that let an unchanged input answer without a content read.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One pending round and one witness per distinct input; the pending turn ends by itself.
 */
export class TransformEvidenceValidator {
  private readonly witnesses: WatchInputWitnesses;
  private pending: Promise<TransformEvidenceRound> | undefined;

  public constructor(
    /** Project whose plugin cache records prove a plugin tree. */
    projectRoot: string,

    /** Permission that decides the effective compiler arguments. */
    private readonly runExternalCode: boolean | undefined,

    /** View the inputs are observed in; the host's own when omitted. */
    private readonly filesystem?: TtscTransformFilesystemOperations,

    /** Environment recorded reads are compared with. */
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {
    this.witnesses = new WatchInputWitnesses(projectRoot, filesystem);
  }

  /**
   * Whether every fact of one result holds now.
   *
   * @evidence contracts/common.md#principled-implementation The verdict comes from observations made after this call.
   * @evidence contracts/common.md#clear-and-simple-design Joining a round and comparing within it are the whole operation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every fact is compared; none is assumed from another result.
   * @evidence contracts/common.md#meaningful-documentation The comment states the question the call answers.
   * @evidence contracts/portability.md#os-neutral-implementation Comparison delegates to the native path and codec owners.
   * @evidence contracts/performance.md#efficient-algorithms One turn of latency and one lookup per repeated fact.
   * @evidence contracts/performance.md#reuse-equivalent-work Members of a round share its verdicts.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The round is released when its members finish.
   */
  public async holds(evidence: TransformEvidence): Promise<boolean> {
    this.pending ??= new Promise((resolve) =>
      setImmediate(() => {
        this.pending = undefined;
        resolve({
          environment: new Map(),
          membership: (root, state) =>
            projectMembershipMatches(root, state, this.filesystem),
          observe: this.witnesses.round(),
          variables: this.environment,
          verdicts: new Map(),
        });
      }),
    );
    return validateTransformEvidence(
      evidence,
      await this.pending,
      this.runExternalCode,
    );
  }
}
