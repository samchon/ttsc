import { TtscGraphMemory } from "../../../../packages/graph/src/model/TtscGraphMemory";
import { resolveGraphHandle } from "../../../../packages/graph/src/server/resolveHandle";
import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";

export type ResolverGraphNode = ITtscGraphDump.INode;
type ResolverGraphEdge = ITtscGraphDump.IEdge;
export type GraphMemory = TtscGraphMemory;

/** Resolve a handle through the authored memory indexes and resolver. */
export function resolveSyntheticGraph(
  nodes: ResolverGraphNode[],
  handle: string,
  candidateLimit = 12,
  edges: ResolverGraphEdge[] = [],
): ReturnType<typeof resolveGraphHandle> {
  const graph = createSyntheticGraph(nodes, edges);
  return resolveGraphHandle(graph, handle, candidateLimit);
}

/** A graph written as short as it can be read. */
export interface IGraphScene {
  /** Declarations as `file#Qualified.Name:kind`, each on the next line. */
  nodes: readonly (
    | string
    | readonly [id: string, facts: Partial<ResolverGraphNode>]
  )[];

  /**
   * Relations as `from kind to [line[:column]]` over symbol names. A source
   * that is no symbol is a file. An omitted position is the next line from 101,
   * and `-` leaves the relation without one.
   */
  edges?: readonly string[];
}

/** Build the real memory indexes from a scene. */
export function createSceneGraph(scene: IGraphScene): GraphMemory {
  const nodes: ResolverGraphNode[] = [];
  const ids = new Map<string, string>();
  for (const [index, entry] of scene.nodes.entries()) {
    const [id, facts] = typeof entry === "string" ? [entry, {}] : entry;
    const [file, symbol] = id.split("#") as [string, string];
    const [qualifiedName, kind] = symbol.split(":") as [string, string];
    ids.set(qualifiedName, id);
    nodes.push({
      id,
      name: qualifiedName.split(".").at(-1)!,
      qualifiedName,
      kind: kind as ResolverGraphNode["kind"],
      file,
      external: false,
      evidence: { startLine: index + 1 },
      ...facts,
    });
  }
  const edges = (scene.edges ?? []).map((edge, index): ResolverGraphEdge => {
    const [source, kind, target, position] = edge.split(" ") as [
      string,
      string,
      string,
      string?,
    ];
    let from = ids.get(source);
    if (from === undefined) {
      from = `${source}#module:module`;
      ids.set(source, from);
      nodes.push({
        id: from,
        name: source,
        kind: "module",
        file: source,
        external: false,
      });
    }
    const [startLine, startCol] = (position ?? String(index + 101))
      .split(":")
      .map(Number);
    return {
      from,
      to: ids.get(target)!,
      kind: kind as ResolverGraphEdge["kind"],
      ...(position === "-"
        ? {}
        : {
            evidence: {
              startLine: startLine!,
              ...(startCol === undefined ? {} : { startCol }),
            },
          }),
    };
  });
  return createSyntheticGraph(nodes, edges);
}

/** Build the package's real memory indexes from a compact synthetic dump. */
export function createSyntheticGraph(
  nodes: ResolverGraphNode[],
  edges: ResolverGraphEdge[] = [],
): GraphMemory {
  const graph = TtscGraphMemory.from({
    project: "C:/synthetic-graph",
    tsconfig: "tsconfig.json",
    provenance: {
      schemaVersion: 8,
      capabilities: [],
      producer: { tool: "unit-fixture", version: "", typescript: "" },
      universe: { configs: [], roots: [] },
      sources: [],
    },
    diagnostics: [],
    nodes,
    edges,
  });
  return graph;
}
