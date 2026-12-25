/**
 * Whether the last build still stands for the disk.
 *
 * - About paths outside a host's Program: whether loading the Program again could
 *   hold other files because of them. `unknown` stands for a launcher without a
 *   host that can tell, where the compiler has to list.
 * - About a source rewritten during a build: whether the build read it otherwise
 *   than it is now. `unknown` stands for a build some reader of which cannot
 *   tell, where another build has to follow later.
 *
 * @evidence contracts/common.md#principled-implementation Only a proof yields `same`; a missing proof has its own answer instead of being read as either one.
 * @evidence contracts/common.md#clear-and-simple-design Three names cover the topology's continuations of both questions: nothing, one build at once, and one listing or a later build.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The type executes nothing.
 * @evidence contracts/common.md#meaningful-documentation The prose defines each answer by what the watch does with it.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The values carry no native path or observation.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The type executes no algorithm.
 * @evidence contracts/performance.md#reuse-equivalent-work `same` lets the current membership stand without a Program load.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The value owns no resource.
 */
export type WatchMembershipAnswer = "moved" | "same" | "unknown";
