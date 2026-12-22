import assert from "node:assert/strict";

import { loadViewerReducers } from "../internal/viewerReducers";

/**
 * Verifies the viewer draws the authored graph, cut to its busiest symbols, and
 * accounts for every node it leaves out.
 *
 * Generated code and dependencies are large and densely connected, so without
 * the cut and the two filters they are all a reader sees.
 *
 * 1. Reduce one dump with every combination of the two filters.
 * 2. Cap it at, and below, the number of nodes the filters leave.
 *
 * @evidence contracts/testing.md#behavioral-verification Each production copy of the reducer answers every row; the drawn nodes with their degree, in order, the links and the three counters are compared.
 * @evidence contracts/testing.md#independent-expectations The dump is a triangle with two tails, a lone symbol, a generated node, a dependency and an ignored dependency; every expected list and count is written by hand from it.
 * @evidence contracts/testing.md#distinguishing-cases The quiet nodes come first in the dump, so a cap that keeps the wrong end differs; a cap equal to the population leaves its order alone; the node that is both external and ignored is counted once, by the filter that dropped it.
 * @evidence contracts/testing.md#execution-ownership Pure reductions of a dump in memory, in this process.
 */
export async function test_ttscgraph_view_payload_drops_git_ignored_generated_code(): Promise<void> {
  const node = (id: string, facts: object = {}) => ({
    id,
    name: id,
    kind: "function",
    file: `src/${id}.ts`,
    ...facts,
  });
  const raw = {
    project: "fixture",
    nodes: [
      node("alone"),
      node("head"),
      node("tail"),
      node("a"),
      node("b"),
      node("c"),
      node("generated", { ignored: true }),
      node("package", { external: true }),
      node("vendored", { external: true, ignored: true }),
    ],
    edges: [
      ["head", "a"],
      ["tail", "b"],
      ["a", "b"],
      ["b", "c"],
      ["c", "a"],
      ["a", "generated"],
      ["a", "package"],
      ["a", "vendored"],
    ].map(([from, to]) => ({ from: from!, to: to!, kind: "calls" })),
  };
  const authored = "head1 tail1 a3 b3 c2";
  for (const { name, reduce } of await loadViewerReducers())
    for (const [options, nodes, links, external, ignored, capped] of [
      [{}, authored, 5, 2, 1, 0],
      [
        { keepExternal: true },
        "head1 tail1 a4 b3 c2 package1",
        6,
        0,
        2,
        0,
      ],
      [
        { keepIgnored: true },
        "head1 tail1 a4 b3 c2 generated1",
        6,
        2,
        0,
        0,
      ],
      [
        { keepExternal: true, keepIgnored: true },
        "head1 tail1 a6 b3 c2 generated1 package1 vendored1",
        8,
        0,
        0,
        0,
      ],
      [{ maxNodes: 6 }, authored, 5, 2, 1, 0],
      [{ maxNodes: 3 }, "a2 b2 c2", 3, 2, 1, 3],
      [{ maxNodes: 2 }, "a1 b1", 1, 2, 1, 4],
    ] as const) {
      const label = `${name} ${JSON.stringify(options)}`;
      const payload = reduce(raw, options);
      assert.equal(
        payload.nodes.map(({ id, degree }) => `${id}${degree}`).join(" "),
        nodes,
        label,
      );
      assert.deepEqual(
        [
          payload.links?.length,
          payload.counts.links,
          payload.counts.droppedExternal,
          payload.counts.droppedIgnored,
          payload.counts.droppedByCap,
        ],
        [links, links, external, ignored, capped],
        label,
      );
    }
}
