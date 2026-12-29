import { TtscGraphMemory } from "../model/TtscGraphMemory";
import { edgeRoles } from "./edgeRoles";

/**
 * Clamp an optional numeric request limit to `[min, max]`, falling back when
 * absent or non-finite.
 *
 * @evidence contracts/common.md#principled-implementation Finite caller numbers floor into the declared inclusive bounds while absent or non-finite values use the documented fallback.
 * @evidence contracts/common.md#clear-and-simple-design One shared helper replaces five duplicate limit-clamping functions across graph runners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Bounds are explicit caller parameters rather than hidden per-fixture overrides.
 * @evidence contracts/common.md#meaningful-documentation Native headline states clamping, flooring and fallback behavior.
 * @evidenceExclude contracts/performance.md#efficient-algorithms constant-time arithmetic.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work pure numeric helper, nothing to share.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources returns one primitive number and retains nothing.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation pure numeric clamping in memory.
 */
export function boundLimit(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number = Infinity,
): number {
  const n = value === undefined || !Number.isFinite(value) ? fallback : value;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

/**
 * Count non-structural incoming and outgoing edges for one node, excluding
 * nesting and re-export structure edges.
 *
 * @evidence contracts/common.md#principled-implementation Adjacency buckets are filtered by the shared edgeRoles structure flag so nesting never masquerades as dependency.
 * @evidence contracts/common.md#clear-and-simple-design One shared counter replaces duplicate degree loops in overview and lookup runners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Edge role classification comes exclusively from edgeRoles without special-case kind lists.
 * @evidence contracts/common.md#meaningful-documentation Native headline states non-structural incoming/outgoing counts.
 * @evidence contracts/performance.md#efficient-algorithms Scans only the node's own incoming and outgoing adjacency buckets once each in O(deg(id)).
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Borrows generation adjacency buckets; callers share the returned counts across facets within one request.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns one two-number record and retains nothing.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation reads in-memory adjacency buckets only.
 */
export function nonStructuralDegree(
  graph: TtscGraphMemory,
  id: string,
): { fanIn: number; fanOut: number } {
  let fanIn = 0;
  for (const edge of graph.incoming(id))
    if (!edgeRoles[edge.kind].structure) fanIn++;
  let fanOut = 0;
  for (const edge of graph.outgoing(id))
    if (!edgeRoles[edge.kind].structure) fanOut++;
  return { fanIn, fanOut };
}
