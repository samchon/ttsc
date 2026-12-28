import assert from "node:assert/strict";

import { runDetails } from "../../../../packages/graph/src/server/runDetails";
import type { ITtscGraphDetails } from "../../../../packages/graph/src/structures/ITtscGraphDetails";
import { type IGraphScene, createSceneGraph } from "../internal/resolverGraph";

/**
 * Verifies which facts, relations and continuations details returns.
 *
 * 1. Give one class every fact and every relation kind, and compare its whole
 *    record.
 * 2. Ask for fewer and more relations than there are, and for the dependencies
 *    outside the project.
 * 3. Cut each kind of member list, and ask for handles that name nothing or
 *    several nodes.
 *
 * @evidence contracts/testing.md#behavioral-verification The real runDetails over the real memory index answers, and complete records, ordered relation names, cap marks and next actions are compared.
 * @evidence contracts/testing.md#independent-expectations Every record and list is written by hand from the authored declarations and relations.
 * @evidence contracts/testing.md#distinguishing-cases Each relation kind belongs to one of three lists or to none, a repeated relation keeps its earliest place, both fan-out caps are asked below, between and above their bounds, and unknown, ambiguous and resolved handles are mixed.
 * @evidence contracts/testing.md#execution-ownership An exported unit entry over in-process graph memory; it starts no compiler, producer, server or process.
 */
export function test_ttscgraph_details_projects_every_fact_and_relation(): void {
  const file = "src/shop.ts";
  const decorators = [
    { name: "Injectable", arguments: [{ literal: "root" }, {}] },
  ];
  const docTags = [{ name: "evidence", text: "docs/shop.md#sell Why." }];
  const shop: IGraphScene = {
    nodes: [
      [
        `${file}#Shop:class`,
        {
          signature: "class Shop",
          decorators,
          docTags,
          implementation: { startLine: 5, endLine: 9 },
        },
      ],
      [`${file}#Shop.sell:method`, { signature: "sell(): void", decorators }],
      ...["a", "b", "c", "d", "e"].map(
        (name) => `src/${name}.ts#${name}:function`,
      ),
      ["node_modules/v/index.d.ts#vendor:function", { external: true }],
    ],
    edges: [
      "Shop calls a 9",
      "Shop calls a 3",
      "Shop calls e 8",
      "Shop calls e 9",
      "Shop instantiates b 7",
      "Shop accesses c 5",
      "Shop renders d 6",
      "Shop calls vendor 1",
      "Shop type_ref e 1",
      "Shop extends a 2",
      "Shop overrides b 3",
      "Shop implements c 4",
      "Shop type_ref vendor 1",
      "Shop doc_ref d 1",
      "a extends Shop 1",
      "b implements Shop 2",
      "c overrides Shop 3",
      "vendor overrides Shop 1",
      "src/m.ts overrides Shop 1",
      "a accesses c 2",
      "a renders b 1",
    ],
  };
  const ask = (props: Partial<ITtscGraphDetails.IRequest> = {}) =>
    runDetails(createSceneGraph(shop), {
      type: "details",
      handles: ["Shop"],
      ...props,
    });

  const { next, result, membersCapped } = ask();
  assert.equal(next.action, "answer");
  assert.equal(membersCapped, undefined);
  assert.deepEqual(result.unknown, []);
  assert.equal(result.ambiguous, undefined);
  const { calls, types, implementedBy, ...record } = result.nodes[0]!;
  assert.deepEqual(record, {
    id: `${file}#Shop:class`,
    name: "Shop",
    kind: "class",
    file,
    line: 1,
    signature: "class Shop",
    decorators,
    docTags,
    implementation: { file, startLine: 5, endLine: 9 },
    sourceSpan: { file, startLine: 5, endLine: 9 },
    members: [
      {
        name: "Shop.sell",
        kind: "method",
        line: 2,
        signature: "sell(): void",
        decorators,
      },
    ],
  });
  assert.deepEqual(calls, [
    {
      id: "src/a.ts#a:function",
      name: "a",
      kind: "function",
      file: "src/a.ts",
      relation: "calls",
      line: 3,
      evidence: { file, startLine: 3 },
    },
    {
      id: "src/e.ts#e:function",
      name: "e",
      kind: "function",
      file: "src/e.ts",
      relation: "calls",
      line: 7,
      evidence: { file, startLine: 8 },
    },
  ]);
  assert.deepEqual(names(types), ["b", "a"]);
  assert.deepEqual(names(implementedBy), ["c", "b"]);

  for (const [limit, count] of [
    [0, 1],
    [3.9, 3],
    [99, 4],
    [Number.NaN, 2],
  ] as const) {
    const [node] = ask({ dependencyLimit: limit }).result.nodes;
    assert.deepEqual(names(node?.calls), ["a", "e", "b", "c"].slice(0, count));
    assert.deepEqual(names(node?.types), ["b", "a", "c", "e"].slice(0, count));
    assert.deepEqual(names(node?.implementedBy), ["c", "b"].slice(0, count));
  }
  assert.deepEqual(names(ask({ handles: ["a"] }).result.nodes[0]?.calls), [
    "b",
    "c",
  ]);
  const [outside] = ask({ includeExternal: true, dependencyLimit: 1 }).result
    .nodes;
  assert.deepEqual(names(outside?.calls), ["vendor"]);
  assert.deepEqual(names(outside?.implementedBy), ["vendor"]);

  for (const [neighborLimit, count] of [
    [undefined, 2],
    [0, 1],
    [99, 3],
  ] as const) {
    const [node] = ask({ neighbors: true, neighborLimit }).result.nodes;
    assert.equal(node?.dependsOn?.length, count);
    assert.equal(node?.dependedOnBy?.length, count);
  }

  const lists: IGraphScene = {
    nodes: [
      "src/a.ts#Box:interface",
      "src/a.ts#Box.open:method",
      "src/a.ts#Box.close:method",
      [
        "src/b.ts#table:variable",
        {
          objectMembers: [
            { name: "first", kind: "method", line: 4, signature: "first()" },
            { name: "second", kind: "property" },
          ],
        },
      ],
      [
        "src/c.ts#Color:enum",
        { enumMembers: [{ name: "Red", value: "0" }, { name: "Blue" }] },
      ],
      "src/d.ts#twin:function",
      "src/e.ts#twin:function",
    ],
  };
  const read = (handles: string[], memberLimit?: number) =>
    runDetails(createSceneGraph(lists), {
      type: "details",
      handles,
      memberLimit,
    });
  const members = {
    Box: [
      { name: "Box.open", kind: "method", line: 2 },
      { name: "Box.close", kind: "method", line: 3 },
    ],
    table: [
      { name: "first", kind: "method", line: 4, signature: "first()" },
      { name: "second", kind: "property" },
    ],
    Color: [
      { name: "Color.Red", kind: "property", signature: "Red = 0" },
      { name: "Color.Blue", kind: "property" },
    ],
  };
  for (const [name, all] of Object.entries(members))
    for (const [limit, count] of [
      [undefined, 2],
      [2, 2],
      [1, 1],
      [0, 1],
    ] as const) {
      const output = read([name], limit);
      assert.deepEqual(output.result.nodes[0]?.members, all.slice(0, count));
      assert.equal(output.membersCapped, count === 1 ? true : undefined, name);
    }

  const twins = {
    handle: "twin",
    candidates: [
      {
        id: "src/d.ts#twin:function",
        name: "twin",
        kind: "function",
        file: "src/d.ts",
        line: 6,
      },
      {
        id: "src/e.ts#twin:function",
        name: "twin",
        kind: "function",
        file: "src/e.ts",
        line: 7,
      },
    ],
  };
  for (const [handles, action, request, nodes, unknown, ambiguous] of [
    [["gone"], "outside", undefined, [], ["gone"], undefined],
    [["gone", "twin"], "inspect", "details", [], ["gone"], [twins]],
    [["twin", "Box", "gone"], "answer", undefined, ["Box"], ["gone"], [twins]],
  ] as const) {
    const { next, result } = read([...handles]);
    assert.equal(next.action, action);
    assert.equal(next.request, request);
    assert.deepEqual(names(result.nodes), nodes);
    assert.deepEqual(result.unknown, unknown);
    assert.deepEqual(result.ambiguous, ambiguous);
  }
}

function names(
  nodes: readonly { name: string }[] | undefined,
): string[] | undefined {
  return nodes?.map(({ name }) => name);
}
