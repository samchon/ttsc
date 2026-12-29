import assert from "node:assert/strict";

import { reduce } from "../../../../packages/graph/src/reduce";

/**
 * Verifies the viewer projection keeps two distinct files distinct.
 *
 * The reduction rewrites node ids with the display path it computes, so a
 * non-injective projection does not merely mislabel — two declarations in two
 * files become one node, and an edge drawn between them resolves back to the
 * wrong end. The old fallback collapsed anything outside the common root to its
 * basename, which two shapes reach: disjoint absolute roots, and the mixed path
 * forms one valid project can emit, where the common root comes out empty and
 * every relative file falls through to its basename.
 *
 * 1. Reduce a dump whose two files share a basename under disjoint roots.
 * 2. Reduce a dump mixing an absolute file with two relative ones sharing a
 *    basename.
 * 3. Assert both keep two nodes with distinct ids and a resolvable edge.
 * 4. Reduce a dump with authored, external, ignored and dual-tagged nodes through
 *    a read-counting proxy and assert raw.nodes is scanned once.
 *
 * @evidence contracts/testing.md#behavioral-verification reduce preserves distinct node identities and the connecting edge for disjoint and mixed path inputs, and computes boundary selection, reroot candidates and drop counters in a single pass over raw.nodes.
 * @evidence contracts/testing.md#independent-expectations Distinct authored file paths identify distinct declarations; equal basenames must not merge them, and one scan over N input nodes performs at most N element reads.
 * @evidence contracts/testing.md#distinguishing-cases Disjoint absolute roots and mixed absolute/relative paths with repeated basenames distinguish injective projection from basename collapse; a mixed boundary dump with an indexed-read proxy distinguishes single-pass classification from repeated filter passes.
 * @evidence contracts/testing.md#execution-ownership The named exported src/features entry calls authored operations through the unit loader; fixtures are in-memory and no installed artifact, native build or product process is needed.
 */
export function test_ttscgraph_view_payload_keeps_distinct_files_distinct(): void {
  const disjoint = reduce({
    project: "disjoint",
    nodes: [
      {
        id: "/a/foo.ts#same:function",
        name: "same",
        kind: "function",
        file: "/a/foo.ts",
      },
      {
        id: "/b/foo.ts#same:function",
        name: "same",
        kind: "function",
        file: "/b/foo.ts",
      },
    ],
    edges: [
      {
        from: "/a/foo.ts#same:function",
        to: "/b/foo.ts#same:function",
        kind: "calls",
      },
    ],
  });
  assert.equal(new Set(disjoint.nodes.map((n) => n.id)).size, 2);
  assert.equal(disjoint.links.length, 1);
  assert.deepEqual(
    disjoint.links.map(({ source, target }) => [source, target]),
    [["/a/foo.ts#same:function", "/b/foo.ts#same:function"]],
  );

  const mixed = reduce({
    project: "mixed",
    nodes: [
      {
        id: "/out/lib.ts#lib:function",
        name: "lib",
        kind: "function",
        file: "/out/lib.ts",
      },
      {
        id: "src/main.ts#main:function",
        name: "main",
        kind: "function",
        file: "src/main.ts",
      },
      {
        id: "src/nested/main.ts#nested:function",
        name: "nested",
        kind: "function",
        file: "src/nested/main.ts",
      },
    ],
    edges: [
      {
        from: "src/main.ts#main:function",
        to: "src/nested/main.ts#nested:function",
        kind: "calls",
      },
    ],
  });
  const files = mixed.nodes.map((n) => n.file);
  assert.equal(mixed.nodes.length, 2, "both connected relative files survive");
  assert.equal(
    new Set(mixed.nodes.map((n) => n.id)).size,
    mixed.nodes.length,
    `viewer ids collided: ${JSON.stringify(files)}`,
  );
  assert.equal(mixed.links.length, 1);
  assert.deepEqual(
    mixed.links.map(({ source, target }) => [source, target]),
    [["src/main.ts#main:function", "src/nested/main.ts#nested:function"]],
  );
  for (const payload of [disjoint, mixed]) {
    const ids = new Set(payload.nodes.map((node) => node.id));
    for (const link of payload.links) {
      assert.ok(ids.has(link.source));
      assert.ok(ids.has(link.target));
    }
  }

  // Work-count guard: boundary filtering, reroot candidates and drop counters
  // must read each raw.nodes entry once instead of rescanning raw.nodes.
  const rawNodes = [
    {
      id: "/work/src/a.ts#a:function",
      name: "a",
      kind: "function",
      file: "/work/src/a.ts",
    },
    {
      id: "/work/src/b.ts#b:function",
      name: "b",
      kind: "function",
      file: "/work/src/b.ts",
    },
    {
      id: "/work/gen/c.ts#c:function",
      name: "c",
      kind: "function",
      file: "/work/gen/c.ts",
      ignored: true,
    },
    {
      id: "/work/node_modules/pkg/d.ts#d:function",
      name: "d",
      kind: "function",
      file: "/work/node_modules/pkg/d.ts",
      external: true,
    },
    {
      id: "/work/node_modules/pkg/e.ts#e:function",
      name: "e",
      kind: "function",
      file: "/work/node_modules/pkg/e.ts",
      external: true,
      ignored: true,
    },
  ];
  let nodeElementReads = 0;
  const countedNodes = new Proxy(rawNodes, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        nodeElementReads++;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  const counted = reduce({
    project: "single-pass",
    nodes: countedNodes,
    edges: [
      {
        from: "/work/src/a.ts#a:function",
        to: "/work/src/b.ts#b:function",
        kind: "calls",
      },
    ],
  });
  assert.equal(
    nodeElementReads,
    rawNodes.length,
    `reduce() must scan raw.nodes in a single pass (${rawNodes.length} element reads), observed ${nodeElementReads}`,
  );
  assert.deepEqual(
    [
      counted.counts.nodes,
      counted.counts.links,
      counted.counts.droppedExternal,
      counted.counts.droppedIgnored,
    ],
    [2, 1, 2, 1],
  );
}
