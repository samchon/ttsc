import { TtscGraphMemory } from "../model/TtscGraphMemory";
import { TtscGraphReadonly } from "../model/TtscGraphReadonly";
import { ITtscGraphNode as NodeShape } from "../structures/ITtscGraphNode";
import { ITtscGraphOverview } from "../structures/ITtscGraphOverview";
import { isPublicApiNoisePath, isSupportPath } from "./pathPolicy";
import { IRunnerOutput, resultNext } from "./resultNext";
import { nonStructuralDegree } from "./serverMetrics";

type ITtscGraphNode = TtscGraphReadonly<NodeShape>;

/**
 * Project a compact, source-read-free architecture map: counts by kind, folder
 * layering with exported-symbol counts, the highest-dependency symbols (ranked
 * by real fan-in/out, excluding structural edges so nesting does not masquerade
 * as dependency), and the exported API symbols ranked by the same dependency
 * count. Output is bounded so a model reads structure cheaply.
 *
 * @evidence contracts/common.md#principled-implementation Counts derive from resident nodes/edges; facet helpers distinguish folder population from non-structural dependency connectivity and exported declarations.
 * @evidence contracts/common.md#clear-and-simple-design The aspect selector assembles only requested facets, sharing coordinate and path policies across their helpers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Ranking uses graph connectivity and documented conventional path heuristics rather than named benchmark projects or expected answers.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains source-free facets and structural-edge exclusion; DTO comments describe population and ordering.
 * @evidence contracts/performance.md#efficient-algorithms One pass over graph.nodes computes counts, folder layers, top-10 hotspots and top-15 publicApi symbols, computing each node's non-structural degree at most once and maintaining bounded top-K lists in O(V * K + E) without sorting all V nodes.
 * @evidence contracts/performance.md#reuse-equivalent-work All facets borrow generation indexes; completed facet memoization is not implemented, so repeated requests recompute caller-owned mutable summaries.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Folder maps, candidate summaries and sets are local to one request; output facets are capped and no history or handles are retained.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation counts and ranks in-memory nodes and edges; no file, path or process.
 */
export function runOverview(
  graph: TtscGraphMemory,
  props: ITtscGraphOverview.IRequest,
): IRunnerOutput<ITtscGraphOverview> {
  const aspect = props.aspect ?? "all";
  const wantLayers = aspect === "all" || aspect === "layers";
  const wantHotspots = aspect === "all" || aspect === "hotspots";
  const wantPublicApi = aspect === "all" || aspect === "publicApi";

  const byKind: Record<string, number> = {};
  let files = 0;
  const byDir = wantLayers
    ? new Map<string, { files: Set<string>; exported: number }>()
    : undefined;
  const hotspotList: ITtscGraphOverview.IHotspot[] = [];
  const apiList: { node: ITtscGraphOverview.IPublicApi; degree: number }[] = [];

  for (const node of graph.nodes) {
    byKind[node.kind] = (byKind[node.kind] ?? 0) + 1;
    if (node.kind === "file") {
      files++;
      continue;
    }
    if (node.external || node.ignored) continue;

    const authored = !isSupportPath(node.file);
    if (byDir !== undefined && authored) {
      const dir = dirname(node.file);
      let entry = byDir.get(dir);
      if (entry === undefined) {
        entry = { files: new Set(), exported: 0 };
        byDir.set(dir, entry);
      }
      entry.files.add(node.file);
      if (node.exported) entry.exported++;
    }

    const needHotspot = wantHotspots && authored;
    const needPublicApi =
      wantPublicApi &&
      node.exported === true &&
      API_KINDS.has(node.kind) &&
      !isPublicApiNoisePath(node.file);
    if (needHotspot || needPublicApi) {
      const { fanIn, fanOut } = nonStructuralDegree(graph, node.id);
      const total = fanIn + fanOut;
      if (needHotspot && total > 0) {
        insertTopK(
          hotspotList,
          { ...nodeOf(node), fanIn, fanOut },
          10,
          (left, right) =>
            left.fanIn + left.fanOut > right.fanIn + right.fanOut,
        );
      }
      if (needPublicApi) {
        insertTopK(
          apiList,
          { node: nodeOf(node), degree: total },
          15,
          (left, right) => left.degree > right.degree,
        );
      }
    }
  }

  const result: ITtscGraphOverview = {
    type: "overview",
    project: graph.project,
    counts: {
      files,
      nodes: graph.nodes.length,
      edges: graph.edges.length,
      byKind,
    },
  };
  if (byDir !== undefined) {
    result.layers = [...byDir.entries()]
      .map(([dir, entry]) => ({
        dir,
        files: entry.files.size,
        exported: entry.exported,
      }))
      .sort((a, b) => b.files - a.files)
      .slice(0, 10);
  }
  if (wantHotspots) result.hotspots = hotspotList;
  if (wantPublicApi) result.publicApi = apiList.map((ranked) => ranked.node);
  return {
    result,
    next: resultNext(
      "answer",
      "Counts, layers, hotspots, and public API are what the graph holds about the project's shape.",
    ),
  };
}

/** Declaration kinds that make up a meaningful public API surface. */
const API_KINDS = new Set<string>([
  "class",
  "interface",
  "function",
  "type",
  "enum",
]);

/**
 * Retain at most `limit` highest-ranked items, preserving arrival order on
 * ties.
 */
function insertTopK<T>(
  list: T[],
  candidate: T,
  limit: number,
  isBetter: (left: T, right: T) => boolean,
): void {
  if (list.length === limit && !isBetter(candidate, list[limit - 1]!)) return;
  let index = list.length;
  while (index > 0 && isBetter(candidate, list[index - 1]!)) index--;
  if (index >= limit) return;
  list.splice(index, 0, candidate);
  if (list.length > limit) list.pop();
}

/** The parent directory of a project-relative path (`.` at the root). */
function dirname(file: string): string {
  const slash = file.lastIndexOf("/");
  return slash >= 0 ? file.slice(0, slash) : ".";
}

/** Stable symbol coordinate shared by overview facets. */
function nodeOf(node: ITtscGraphNode): ITtscGraphOverview.INode {
  const out: ITtscGraphOverview.INode = {
    id: node.id,
    name: node.qualifiedName ?? node.name,
    kind: node.kind,
    file: node.file,
  };
  if (node.evidence?.startLine !== undefined) {
    out.line = node.evidence.startLine;
  }
  return out;
}
