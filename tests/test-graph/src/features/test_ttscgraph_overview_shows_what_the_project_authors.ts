import assert from "node:assert/strict";

import { runOverview } from "../../../../packages/graph/src/server/runOverview";
import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";
import {
  type ResolverGraphNode,
  createSyntheticGraph,
} from "../internal/resolverGraph";

/**
 * Verifies an overview counts the whole graph and ranks only what the project
 * authors.
 *
 * Tests, dependencies and generated code are often the larger part of a graph.
 * One of them in a list takes the place of what the reader came for.
 *
 * 1. Compare every facet of a small shop, together and one at a time.
 * 2. Fill each list past its limit.
 *
 * @evidence contracts/testing.md#behavioral-verification The real runOverview over the real memory index answers; the whole result is compared, with every coordinate of every symbol.
 * @evidence contracts/testing.md#independent-expectations Each count, fan and order is worked out by hand from the declarations and relations written below.
 * @evidence contracts/testing.md#distinguishing-cases The largest folder and the busiest symbol do not come first in the dump. A test, an external, an ignored, an internal and a typings declaration each differ from authored code by one fact, a barrel declares nothing, and an exported class has structural relations only.
 * @evidence contracts/testing.md#execution-ownership An in-process graph from authored records; no compiler, producer or server.
 */
export function test_ttscgraph_overview_shows_what_the_project_authors(): void {
  const lines = new Map<string, number>();
  const node = (
    id: string,
    facts: Partial<ResolverGraphNode> = {},
  ): ResolverGraphNode => {
    const [file, symbol] = id.split("#") as [string, string];
    const [qualifiedName, kind] = symbol.split(":") as [string, string];
    const startLine = lines.size + 1;
    lines.set(id, startLine);
    return {
      id,
      name: qualifiedName.split(".").at(-1)!,
      ...(qualifiedName.includes(".") ? { qualifiedName } : {}),
      kind: kind as ResolverGraphNode["kind"],
      file,
      external: false,
      exported: true,
      evidence: { startLine },
      ...facts,
    };
  };
  const relate = (nodes: ResolverGraphNode[], edges: string[]) =>
    createSyntheticGraph(
      nodes,
      edges.map((edge) => {
        const [from, kind, to] = edge.split(" ");
        const idOf = (name: string | undefined) =>
          nodes.find((entry) => (entry.qualifiedName ?? entry.name) === name)!
            .id;
        return {
          from: idOf(from),
          to: idOf(to),
          kind: kind as ITtscGraphDump.IEdge["kind"],
        };
      }),
    );

  const shop = relate(
    [
      node("src/util/text.ts#helper:function", { exported: false }),
      node("src/util/text.ts#slug:function"),
      node("src/util/text.ts#Port:interface"),
      node("src/util/text.ts#Mode:enum"),
      node("src/util/text.ts#Text:type"),
      node("src/shop/shop.ts#Shop:class"),
      node("src/shop/shop.ts#Shop.sell:method", { exported: false }),
      node("src/shop/shop.ts#LIMIT:variable"),
      node("src/shop/open.ts#open:function"),
      node("main.ts#main:function"),
      node("src/internal/core.ts#core:function", { evidence: undefined }),
      node("src/orm.typings.ts#Row:type"),
      node("test/shop.ts#check:function"),
      node("src/prisma/client.ts#Client:class", { ignored: true }),
      node("../sibling/lib.ts#Lib:class", { external: true }),
      node("src/index.ts#index:module"),
    ],
    [
      "index exports Shop",
      "index calls slug",
      "main calls open",
      "main calls Shop.sell",
      "open calls helper",
      "Shop.sell calls helper",
      "helper calls slug",
      "core calls helper",
      "Client calls main",
      "Lib calls main",
      "check calls main",
    ],
  );
  const shown = (id: string) => {
    const [file, symbol] = id.split("#") as [string, string];
    const [name, kind] = symbol.split(":") as [string, string];
    return {
      id,
      name,
      kind,
      file,
      ...(name === "core" ? {} : { line: lines.get(id)! }),
    };
  };
  const counts = {
    files: 9,
    nodes: 24,
    edges: 25,
    byKind: {
      function: 6,
      interface: 1,
      enum: 1,
      type: 2,
      class: 3,
      method: 1,
      variable: 1,
      file: 9,
    },
  };
  const facets = {
    layers: [
      { dir: "src/shop", files: 2, exported: 3 },
      { dir: "src/util", files: 1, exported: 4 },
      { dir: ".", files: 1, exported: 1 },
      { dir: "src/internal", files: 1, exported: 1 },
      { dir: "src", files: 1, exported: 1 },
    ],
    hotspots: (
      [
        ["main.ts#main:function", 3, 2],
        ["src/util/text.ts#helper:function", 3, 1],
        ["src/util/text.ts#slug:function", 2, 0],
        ["src/shop/shop.ts#Shop.sell:method", 1, 1],
        ["src/shop/open.ts#open:function", 1, 1],
        ["src/internal/core.ts#core:function", 0, 1],
      ] as const
    ).map(([id, fanIn, fanOut]) => ({ ...shown(id), fanIn, fanOut })),
    publicApi: [
      "main.ts#main:function",
      "src/util/text.ts#slug:function",
      "src/shop/open.ts#open:function",
      "src/util/text.ts#Port:interface",
      "src/util/text.ts#Mode:enum",
      "src/util/text.ts#Text:type",
      "src/shop/shop.ts#Shop:class",
    ].map(shown),
  };
  const envelope = { type: "overview", project: shop.project, counts };
  for (const aspect of [undefined, "all"] as const)
    assert.deepEqual(runOverview(shop, { type: "overview", aspect }).result, {
      ...envelope,
      ...facets,
    });
  for (const aspect of ["layers", "hotspots", "publicApi"] as const)
    assert.deepEqual(runOverview(shop, { type: "overview", aspect }).result, {
      ...envelope,
      [aspect]: facets[aspect],
    });

  const callers = Array.from({ length: 16 }, (_, index) => `caller${index}`);
  const { result } = runOverview(
    relate(
      [
        ...callers.map((name) => node(`src/${name}/x.ts#${name}:function`)),
        node("src/hub.ts#hub:function"),
      ],
      callers.map((name) => `${name} calls hub`),
    ),
    { type: "overview" },
  );
  assert.deepEqual(
    [result.layers, result.hotspots, result.publicApi].map(
      (list) => list?.length,
    ),
    [10, 10, 15],
  );
  assert.equal(result.hotspots![0]!.name, "hub");
}
