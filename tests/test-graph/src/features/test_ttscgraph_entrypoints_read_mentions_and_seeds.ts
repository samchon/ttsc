import assert from "node:assert/strict";

import { runEntrypoints } from "../../../../packages/graph/src/server/runEntrypoints";
import { type IGraphScene, createSceneGraph } from "../internal/resolverGraph";

/**
 * Verifies which names entrypoints reads from a question and where it starts.
 *
 * 1. Write a declaration as an id, a stale id, a quoted and a dotted name, and
 *    compare every mention with what it resolved to.
 * 2. Give one mention a lower rank than a hit and require it to lead the
 *    neighborhood.
 * 3. Exceed the hit, the seed and the reference limit, require each cut to be
 *    marked, and compare one full neighborhood.
 *
 * @evidence contracts/testing.md#behavioral-verification The real runEntrypoints over the real memory index answers every row through its public mentions, hits, neighborhood, truncation mark and next action.
 * @evidence contracts/testing.md#independent-expectations Handles and ids are written by hand from the question and the authored declarations.
 * @evidence contracts/testing.md#distinguishing-cases An id whose file or dotted symbol could be read as a second name yields one mention; an ambiguous name lists its candidates, an unknown one nothing, and quoted prose is no name. Each limit is met and exceeded.
 * @evidence contracts/testing.md#execution-ownership An exported unit entry over in-process graph memory; it starts no compiler, producer, server or process.
 */
export function test_ttscgraph_entrypoints_read_mentions_and_seeds(): void {
  const sell = "src/shop.ts#Shop.sell:method";
  const stale = "src/old.ts#Shop.sell:method";
  const shop: IGraphScene = {
    nodes: [
      "src/shop.ts#Shop:class",
      sell,
      "src/pay.ts#pay:function",
      "src/door.ts#open:function",
      "src/cart.ts#open:function",
    ],
  };
  for (const [query, mentions] of [
    [`How does (\`${sell}\`), work?`, { [sell]: sell }],
    [`Trace ${sell}.`, { [sell]: sell }],
    [`Trace ${stale}`, { [stale]: sell }],
    [
      "`pay` then Shop.sell",
      { pay: "src/pay.ts#pay:function", "Shop.sell": sell },
    ],
    [
      "Which `open`?",
      { open: ["src/cart.ts#open:function", "src/door.ts#open:function"] },
    ],
    ["`missing` and gone.away", { missing: undefined, "gone.away": undefined }],
    ["the `quoted words` only", {}],
  ] as const) {
    const { next, result } = entrypoints(shop, query);
    assert.deepEqual(
      result.mentions.map(({ handle, node, candidates }) => [
        handle,
        node?.id ?? candidates?.map(({ id }) => id),
      ]),
      Object.entries(mentions),
      query,
    );
    const found = Object.values(mentions).some((value) => value !== undefined);
    assert.equal(next.action, found ? "inspect" : "outside", query);
  }

  const ranked = entrypoints(
    { nodes: ["src/a.ts#xRun:function", "src/job.ts#Job.run:method"] },
    "x.run",
  ).result;
  assert.deepEqual(names(ranked.hits), ["xRun", "Job.run"]);
  assert.deepEqual(names(ranked.neighborhood), ["Job.run", "xRun"]);
  assert.equal(ranked.truncated, undefined);

  const zips = (count: number): IGraphScene => ({
    nodes: Array.from(
      { length: count },
      (_, index) => `src/${index}.ts#zip${index}:function`,
    ),
  });
  for (const [count, limit, hits, seeds, truncated] of [
    [7, undefined, 4, 3, true],
    [7, 0, 1, 1, true],
    [7, 9, 6, 3, true],
    [3, undefined, 3, 3, undefined],
  ] as const) {
    const { result } = entrypoints(zips(count), "zip", { limit });
    assert.equal(result.hits.length, hits);
    assert.equal(result.neighborhood.length, seeds);
    assert.equal(result.truncated, truncated);
  }

  const decorators = [{ name: "Injectable", arguments: [] }];
  const hub: IGraphScene = {
    nodes: [
      ["src/hub.ts#hub:function", { signature: "hub(): void", decorators }],
      ...["a", "b", "c"].map((name) => `src/${name}.ts#${name}:function`),
    ],
    edges: [
      "src/hub.ts exports hub",
      "hub calls a 7",
      "hub calls a 8",
      "src/m.ts calls hub",
      "b calls hub",
      "c calls hub",
    ],
  };
  const busy = { ...hub, edges: [...hub.edges!, "a calls hub"] };
  for (const [scene, neighbors, out, incoming, truncated] of [
    [hub, undefined, 0, 0, true],
    [hub, 1, 1, 1, true],
    [hub, 2, 1, 2, undefined],
    [busy, 9, 1, 2, true],
  ] as const) {
    const { result } = entrypoints(scene, "hub", { neighbors });
    const [seed] = result.neighborhood;
    assert.equal(seed?.dependsOn.length, out);
    assert.equal(seed?.dependedOnBy.length, incoming);
    assert.equal(result.truncated, truncated);
  }
  assert.deepEqual(
    entrypoints({ ...hub, edges: ["hub calls a 7"] }, "hub", { neighbors: 1 })
      .result.neighborhood,
    [
      {
        id: "src/hub.ts#hub:function",
        name: "hub",
        kind: "function",
        file: "src/hub.ts",
        line: 1,
        signature: "hub(): void",
        decorators,
        dependsOn: [
          {
            id: "src/a.ts#a:function",
            name: "a",
            kind: "function",
            file: "src/a.ts",
            relation: "calls",
            line: 2,
            evidence: { file: "src/hub.ts", startLine: 7 },
          },
        ],
        dependedOnBy: [],
      },
    ],
  );
}

function entrypoints(
  scene: IGraphScene,
  query: string,
  props: { limit?: number; neighbors?: number } = {},
): ReturnType<typeof runEntrypoints> {
  return runEntrypoints(createSceneGraph(scene), {
    type: "entrypoints",
    query,
    ...props,
  });
}

function names(nodes: readonly { name: string }[]): string[] {
  return nodes.map(({ name }) => name);
}
