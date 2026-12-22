import assert from "node:assert/strict";

import { runDetails } from "../../../../packages/graph/src/server/runDetails";
import { runEntrypoints } from "../../../../packages/graph/src/server/runEntrypoints";
import { runTrace } from "../../../../packages/graph/src/server/runTrace";
import type { ITtscGraphTrace } from "../../../../packages/graph/src/structures/ITtscGraphTrace";
import {
  type IGraphScene,
  type ResolverGraphNode,
  createSceneGraph,
} from "../internal/resolverGraph";

/**
 * Verifies which of two relations a list of one keeps, in every runner that
 * cuts its lists.
 *
 * 1. Relate a hub to two declarations that differ in one criterion, in both
 *    directions, and ask details and entrypoints for one reference and for
 *    two.
 * 2. Trace the hub to one node forward, backward and by impact.
 * 3. Join two unconnected ends by seven shared symbols and a file, draw a trace
 *    longer than its step list, and give limits that are no whole number.
 *
 * @evidence contracts/testing.md#behavioral-verification The real runDetails, runEntrypoints and runTrace over the real memory index answer every row, and the kept names, their order, the truncation mark and the roles are compared.
 * @evidence contracts/testing.md#independent-expectations Each row names the relation that must stay, written by hand from the documented criteria.
 * @evidence contracts/testing.md#distinguishing-cases The relation that must go is written first and has the earlier position, so source order alone keeps the wrong one. Lines past 1000 and columns past 100 rule out a summed weight.
 * @evidence contracts/testing.md#execution-ownership An exported unit entry over in-process graph memory; it starts no compiler, producer, server or process.
 */
export function test_ttscgraph_short_lists_keep_what_matters_first(): void {
  for (const { keep, drop } of REFERENCES)
    for (const outward of [true, false]) {
      const graph = createSceneGraph(around(keep, drop, outward));
      const side = outward ? "dependsOn" : "dependedOnBy";
      const label = `${side}: ${keep[0]} before ${drop[0]}`;
      for (const [limit, expected] of [
        [1, ["keep"]],
        [2, ["keep", "drop"]],
      ] as const) {
        const [detail] = runDetails(graph, {
          type: "details",
          handles: ["hub"],
          neighbors: true,
          neighborLimit: limit,
          includeExternal: true,
        }).result.nodes;
        assert.deepEqual(names(detail?.[side]), expected, label);
        const { neighborhood, truncated } = runEntrypoints(graph, {
          type: "entrypoints",
          query: "hub",
          neighbors: limit,
        }).result;
        assert.deepEqual(names(neighborhood[0]?.[side]), expected, label);
        assert.equal(truncated, limit === 1 ? true : undefined, label);
      }
    }

  for (const { direction, keep, drop } of TRACES) {
    const label = `${direction}: ${keep[0]} before ${drop[0]}`;
    const { reached, truncated } = trace(
      around(keep, drop, direction === "forward"),
      { from: "hub", direction, maxNodes: 1 },
    );
    assert.deepEqual(names(reached), ["keep"], label);
    assert.equal(truncated, true, label);
  }

  assert.deepEqual(
    trace(
      {
        nodes: [
          "src/hub.ts#hub:function",
          ["test/a.ts#tested:function", { exported: true }],
          ["src/b.ts#published:function", { exported: true }],
          "src/c.ts#plain:function",
        ],
        edges: ["plain calls hub", "published calls hub", "tested calls hub"],
      },
      { from: "hub", direction: "impact" },
    ).reached.map(({ name, roles }) => [name, roles]),
    [
      ["tested", ["exported", "test"]],
      ["published", ["exported"]],
      ["plain", undefined],
    ],
  );

  // What both ends hold comes before what they merely call: 7, 4, 4, 3 and 2.
  const shared: [string, string, string][] = [
    ["call", "calls", "calls"],
    ["read", "accesses", "calls"],
    ["value", "calls", "calls"],
    ["held", "accesses", "accesses"],
    ["state", "accesses", "accesses"],
    ["foreign", "accesses", "accesses"],
  ];
  const apart = trace(
    {
      nodes: [
        "src/x.ts#start:function",
        "src/y.ts#end:function",
        "src/s.ts#call:function",
        "src/s.ts#read:function",
        "src/s.ts#value:variable",
        "src/s.ts#held:function",
        "src/s.ts#state:property",
        "src/s.ts#user:function",
        ["src/s.ts#foreign:variable", { external: true }],
      ],
      edges: [
        ...shared.flatMap(([name, first, second], index) => [
          `start ${first} ${name} ${index + 1}`,
          `end ${second} ${name} ${index + 11}`,
        ]),
        // A file is no symbol to inspect, though it touches both ends.
        "src/top.ts accesses start 1",
        "src/top.ts accesses end 2",
        "user accesses start 21",
        "user accesses end 22",
      ],
    },
    { from: "start", to: "end" },
  );
  assert.deepEqual(
    apart.junctions?.map(({ name, fromStart, fromTarget }) => [
      name,
      ...[fromStart, fromTarget].map(
        ({ kind, outgoing, evidence }) =>
          `${outgoing ? "out" : "in"} ${kind} ${evidence?.file}:${evidence?.startLine}`,
      ),
    ]),
    [
      ["state", "out accesses src/x.ts:5", "out accesses src/y.ts:15"],
      ["held", "out accesses src/x.ts:4", "out accesses src/y.ts:14"],
      ["user", "in accesses src/s.ts:21", "in accesses src/s.ts:22"],
      ["value", "out calls src/x.ts:3", "out calls src/y.ts:13"],
    ],
  );

  const wide: IGraphScene = {
    nodes: [
      "src/hub.ts#hub:function",
      ...Array.from({ length: 13 }, (_, i) => `src/t.ts#task${i}:function`),
    ],
    edges: Array.from({ length: 13 }, (_, i) => `hub calls task${i} ${i + 1}`),
  };
  for (const [props, hops, steps] of [
    [{}, 12, 12],
    [{ maxNodes: 13 }, 13, 12],
    [{ complete: true }, 13, 13],
  ] as const) {
    const result = trace(wide, { from: "hub", ...props });
    assert.equal(result.hops.length, hops);
    assert.equal(result.steps?.length, steps);
    assert.equal(result.truncated, hops < 13);
    assert.equal(result.steps?.[0], "hub -[calls at src/hub.ts:1]-> task0");
  }

  // A limit is a whole number of at least one, or the default.
  const chain: IGraphScene = {
    nodes: Array.from({ length: 14 }, (_, i) => `src/n.ts#n${i}:function`),
    edges: Array.from({ length: 13 }, (_, i) => `n${i} calls n${i + 1}`),
  };
  for (const [limit, depth, nodes] of [
    [undefined, 3, 12],
    [Number.NaN, 3, 12],
    [0, 1, 1],
    [1.9, 1, 1],
  ] as const) {
    const deep = trace(chain, { from: "n0", maxDepth: limit });
    assert.equal(deep.reached.length, depth, `depth ${limit}`);
    const broad = trace(wide, { from: "hub", maxNodes: limit });
    assert.equal(broad.reached.length, nodes, `nodes ${limit}`);
  }
  for (const [to, length] of [
    ["n12", 13],
    ["n13", 0],
  ] as const)
    assert.equal(trace(chain, { from: "n0", to }).path?.length, length);
}

/** A relation kind with its position, then what its far end is. */
type Relation = [
  relation: string,
  place?: string,
  facts?: Partial<ResolverGraphNode>,
];

const REFERENCES: { keep: Relation; drop: Relation }[] = [
  { keep: ["calls 1500"], drop: ["instantiates 1"] },
  { keep: ["instantiates 1500"], drop: ["accesses 1"] },
  { keep: ["instantiates 1500"], drop: ["renders 1"] },
  { keep: ["accesses 1500"], drop: ["overrides 1"] },
  { keep: ["renders 1500"], drop: ["overrides 1"] },
  { keep: ["overrides 1500"], drop: ["extends 1"] },
  { keep: ["overrides 1500"], drop: ["implements 1"] },
  { keep: ["extends 1500"], drop: ["type_ref 1"] },
  { keep: ["implements 1500"], drop: ["type_ref 1"] },
  { keep: ["type_ref 1500"], drop: ["doc_ref 1"] },
  // Kinds of one rank follow the source.
  { keep: ["accesses 1"], drop: ["renders 2"] },
  { keep: ["renders 1"], drop: ["accesses 2"] },
  { keep: ["extends 1"], drop: ["implements 2"] },
  { keep: ["implements 1"], drop: ["extends 2"] },
  { keep: ["calls 1:150"], drop: ["calls 2:1"] },
  { keep: ["calls 1:2"], drop: ["calls 1:3"] },
  { keep: ["calls 20000"], drop: ["calls -"] },
  // The place of the far end.
  { keep: ["calls 1500"], drop: ["calls 1", "bundled://lib.d.ts"] },
  { keep: ["calls 2", "bundled://lib.d.ts"], drop: ["instantiates 1"] },
  { keep: ["type_ref 1500"], drop: ["calls 1", "test/a.ts"] },
];

/** What a walk follows first, whichever way it goes. */
const STEPS: { keep: Relation; drop: Relation }[] = [
  { keep: ["calls 1500"], drop: ["instantiates 1"] },
  { keep: ["instantiates 1500"], drop: ["renders 1"] },
  { keep: ["renders 1500"], drop: ["accesses 1"] },
  { keep: ["accesses 1500"], drop: ["overrides 1"] },
  { keep: ["overrides 1500"], drop: ["extends 1"] },
  { keep: ["overrides 1500"], drop: ["implements 1"] },
  { keep: ["extends 1500"], drop: ["type_ref 1"] },
  { keep: ["implements 1500"], drop: ["type_ref 1"] },
  { keep: ["type_ref 1500"], drop: ["doc_ref 1"] },
  { keep: ["calls 1:150"], drop: ["calls 2:1"] },
  {
    keep: ["calls 2"],
    drop: ["calls 1", undefined, { kind: "variable" }],
  },
  {
    keep: ["calls 2", undefined, { kind: "variable" }],
    drop: ["calls 1", undefined, { kind: "enum" }],
  },
  {
    keep: ["calls 2", undefined, { kind: "enum" }],
    drop: ["calls 1", undefined, { kind: "interface" }],
  },
  {
    keep: ["calls 2", undefined, { kind: "type" }],
    drop: ["calls 1", "test/a.ts"],
  },
];

const TRACES: {
  direction: NonNullable<ITtscGraphTrace.IRequest["direction"]>;
  keep: Relation;
  drop: Relation;
}[] = [
  ...(["forward", "reverse"] as const).flatMap((direction) =>
    STEPS.map((step) => ({ direction, ...step })),
  ),
  // An impact names the tests first, then what is published.
  {
    direction: "impact",
    keep: ["type_ref 2", "test/a.ts"],
    drop: ["calls 1", undefined, { exported: true }],
  },
  {
    direction: "impact",
    keep: ["type_ref 2", undefined, { exported: true }],
    drop: ["calls 1"],
  },
  {
    direction: "impact",
    keep: ["type_ref 2"],
    drop: ["calls 1", undefined, { ignored: true }],
  },
  { direction: "impact", keep: ["calls 1500"], drop: ["type_ref 1"] },
  { direction: "impact", keep: ["calls 1:150"], drop: ["calls 2:1"] },
];

/** A hub related to both declarations, the one to drop written first. */
function around(keep: Relation, drop: Relation, outward: boolean): IGraphScene {
  const ends = [
    ["drop", drop],
    ["keep", keep],
  ] as const;
  return {
    nodes: [
      "src/hub.ts#hub:function",
      ...ends.map(
        ([name, [, file = `src/${name}.ts`, facts = {}]]) =>
          [`${file}#${name}:function`, facts] as const,
      ),
    ],
    edges: ends.map(([name, [relation]]) => {
      const [kind, position] = relation.split(" ");
      return outward
        ? `hub ${kind} ${name} ${position}`
        : `${name} ${kind} hub ${position}`;
    }),
  };
}

function trace(
  scene: IGraphScene,
  props: Omit<ITtscGraphTrace.IRequest, "type">,
): ITtscGraphTrace {
  return runTrace(createSceneGraph(scene), { type: "trace", ...props }).result;
}

function names(
  nodes: readonly { name: string }[] | undefined,
): string[] | undefined {
  return nodes?.map(({ name }) => name);
}
