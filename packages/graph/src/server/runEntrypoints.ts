import { TtscGraphMemory } from "../model/TtscGraphMemory";
import { TtscGraphReadonly } from "../model/TtscGraphReadonly";
import { ITtscGraphEdge } from "../structures/ITtscGraphEdge";
import { ITtscGraphEntrypoints } from "../structures/ITtscGraphEntrypoints";
import { ITtscGraphNode as NodeShape } from "../structures/ITtscGraphNode";
import { EntryHandles } from "./EntryHandles";
import { edgeRoles } from "./edgeRoles";
import { compareReferences } from "./referenceOrder";
import { IRunnerOutput, resultNext } from "./resultNext";
import { edgeEvidenceOf } from "./runDetails";
import { boundLimit } from "./serverMetrics";

type ITtscGraphNode = TtscGraphReadonly<NodeShape>;

const DEFAULT_LIMIT = 4;
const MAX_LIMIT = 6;
const DEFAULT_NEIGHBORS = 0;
const MAX_NEIGHBORS = 2;
const MAX_SEEDS = 3;

/**
 * Build the first source-free entrypoints list for a code question. The result
 * gives the model stable handles, declaration signatures, and direct graph
 * context. It is deliberately not a source reader; details adds selected symbol
 * shape and ranges, not implementation text.
 *
 * @evidence contracts/common.md#principled-implementation Lookup hits and directly written handles seed deduplicated graph neighborhoods; unresolved mentions remain explicit instead of inferred starts.
 * @evidence contracts/common.md#clear-and-simple-design EntryHandles finds the hits and mentions, as it does for a tour, while this runner owns first-pass context assembly.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A cut of the hits, the seeds or the references sets the one mark, and structural or file ends are left out by their role.
 * @evidence contracts/common.md#meaningful-documentation Native prose states first-pass scope and the distinction between details ranges and implementation text.
 * @evidence contracts/performance.md#efficient-algorithms One shared lookup supplies ranked candidates; exact mentions use indexed resolution and at most three seeds contribute bounded direct neighbors.
 * @evidence contracts/performance.md#reuse-equivalent-work This composer borrows lookup and generation indexes; identical entrypoint DTOs are not memoized and remain caller-owned mutable results.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Seed sets and projected arrays are request-local, with fixed seed and neighbor caps; no query history or native handle survives the call.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation ranks and projects in-memory facts through runLookup and the resolver; no file, path or process.
 */
export function runEntrypoints(
  graph: TtscGraphMemory,
  props: ITtscGraphEntrypoints.IRequest,
): IRunnerOutput<ITtscGraphEntrypoints> {
  const query = props.query.trim();
  const limit = boundLimit(props.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  const neighborLimit = boundLimit(
    props.neighbors,
    DEFAULT_NEIGHBORS,
    0,
    MAX_NEIGHBORS,
  );

  const handles = EntryHandles.of(graph, query, limit);
  const { hits, mentions } = handles;

  const seeds: ITtscGraphNode[] = [];
  const seen = new Set<string>();
  const addSeed = (node: ITtscGraphNode | undefined): void => {
    if (node === undefined || seen.has(node.id)) return;
    seen.add(node.id);
    seeds.push(node);
  };
  for (const mention of mentions) {
    if (mention.node !== undefined) addSeed(graph.node(mention.node.id));
  }
  for (const hit of hits) addSeed(graph.node(hit.id));

  let truncated = handles.truncated || seeds.length > MAX_SEEDS;
  const neighborhood: ITtscGraphEntrypoints.INeighborhood[] = [];
  for (const seed of seeds.slice(0, MAX_SEEDS)) {
    const outgoing = refs(graph, graph.outgoing(seed.id), "to", neighborLimit);
    const incoming = refs(
      graph,
      graph.incoming(seed.id),
      "from",
      neighborLimit,
    );
    if (outgoing.truncated || incoming.truncated) truncated = true;
    neighborhood.push({
      ...EntryHandles.nodeOf(graph, seed),
      dependsOn: outgoing.items,
      dependedOnBy: incoming.items,
    });
  }

  const resolved =
    hits.length > 0 || mentions.some((mention) => mention.node !== undefined);
  return {
    result: {
      type: "entrypoints",
      hits,
      mentions,
      neighborhood,
      ...(truncated ? { truncated: true } : {}),
    },
    next: resolved
      ? resultNext(
          "inspect",
          "These are first-pass handles: one trace or details on the handle the question targets completes the answer.",
          "trace",
        )
      : resultNext(
          "outside",
          "No entry handle resolved for this query, so the graph holds nothing for it.",
        ),
  };
}

function refOf(
  node: ITtscGraphNode,
  edge: ITtscGraphEdge,
): ITtscGraphEntrypoints.IReference {
  const out: ITtscGraphEntrypoints.IReference = {
    id: node.id,
    name: node.qualifiedName ?? node.name,
    kind: node.kind,
    file: node.file,
    relation: edge.kind,
  };
  if (node.evidence?.startLine !== undefined)
    out.line = node.evidence.startLine;
  const evidence = edgeEvidenceOf(edge);
  if (evidence !== undefined) out.evidence = evidence;
  return out;
}

function refs(
  graph: TtscGraphMemory,
  edges: readonly ITtscGraphEdge[],
  end: "to" | "from",
  limit: number,
): { items: ITtscGraphEntrypoints.IReference[]; truncated: boolean } {
  if (limit <= 0) {
    for (const edge of edges) {
      if (edgeRoles[edge.kind].structure) continue;
      const other = graph.node(end === "to" ? edge.to : edge.from);
      if (other !== undefined && other.kind !== "file") {
        return { items: [], truncated: true };
      }
    }
    return { items: [], truncated: false };
  }
  const ranked: ITtscGraphEntrypoints.IReference[] = [];
  const seen = new Set<string>();
  for (const edge of edges) {
    if (edgeRoles[edge.kind].structure) continue;
    const other = graph.node(end === "to" ? edge.to : edge.from);
    if (other === undefined || other.kind === "file") continue;
    const key = `${edge.kind}:${other.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const candidate = refOf(other, edge);
    let position = ranked.length;
    while (
      position > 0 &&
      compareReferences(candidate, ranked[position - 1]!) < 0
    ) {
      position--;
    }
    if (position < limit) {
      ranked.splice(position, 0, candidate);
      if (ranked.length > limit) ranked.pop();
    }
  }
  return { items: ranked, truncated: seen.size > limit };
}
