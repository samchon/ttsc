import type { TtscInputLocations } from "../validation/TtscInputLocations";

/**
 * The inputs proven after one watcher drain round, shared by the deliveries
 * that joined that round (samchon/ttsc#1967).
 *
 * A delivery joins a round when it starts settling the generation's trackers
 * while the round is pending; the round ends when its first member's drains
 * resolve. Every member proves inputs only after its own drains resolve, so a
 * proof made by one member is at least as fresh as the start of every other
 * member. A member therefore accepts another member's proof instead of reading
 * the same metadata again. A delivery that starts after the round ended joins a
 * new one.
 *
 * A round whose trackers lost their authority proves the complete snapshot
 * instead, which covers every recorded input at once, so one member's success
 * stands for the others in either validator.
 *
 * Only successful proofs that were read are recorded. A tracker's silence
 * proves nothing for another member: trackers drain separately, and a member
 * that joins while one is still draining drains the finished ones again, so it
 * can hear a change that the earlier silence predates. A proof that restores a
 * tracker's authority reuses nothing either, because the reads can precede the
 * gap it closes.
 *
 * @evidence contracts/common.md#principled-implementation A proof read after the round ended postdates the start of every member, so it stands for each of them; a failure or a tracker's silence is never recorded.
 * @evidence contracts/common.md#clear-and-simple-design One record per round holds the read input and universal spellings and the walk, probe and snapshot verdicts; settling owns rounds and validators own proofs.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Native config predicates and plugin trees are not recorded here and stay mandatory on each delivery.
 * @evidence contracts/common.md#meaningful-documentation The comment defines a round, its membership, the freshness argument and what is recorded.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The record holds lexical spellings and flags; it has no native boundary.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The interface declares a shape; it computes nothing.
 * @evidence contracts/performance.md#reuse-equivalent-work Members of one round reuse each other's successful metadata proofs; a later round starts empty.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A record lives while a member's proof transaction holds it and is bounded by the generation's input spellings; it holds no handle.
 */
export interface TtscDeliveryFrontier {
  /** Whether a member proved the project walk after the round ended. */
  walk: boolean;

  /**
   * Input spellings a member read as unchanged after the round ended, with
   * whether it read the input's location too. A member whose tracker's silence
   * excused the location cannot answer for one that has to read it.
   */
  readonly inputs: Map<string, boolean>;

  /** Where the members found the inputs' directories after the round ended. */
  readonly locations: TtscInputLocations;

  /** Universal entry spellings a member read after the round ended. */
  readonly entries: Set<string>;

  /** Whether a member probed the universal absences after the round ended. */
  probes: boolean;

  /**
   * Whether a member read the walk and every external input of the complete
   * snapshot; universal inputs, native predicates and plugin trees are not
   * covered.
   */
  snapshot: boolean;
}
