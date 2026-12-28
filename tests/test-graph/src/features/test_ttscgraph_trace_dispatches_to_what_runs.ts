import assert from "node:assert/strict";

import { runTrace } from "../../../../packages/graph/src/server/runTrace";
import type { ITtscGraphTrace } from "../../../../packages/graph/src/structures/ITtscGraphTrace";
import {
  type IGraphScene,
  type ResolverGraphNode,
  createSceneGraph,
} from "../internal/resolverGraph";

/**
 * Verifies where a call on a declaration without a body continues, and what a
 * walk says of the fanout it did not follow.
 *
 * 1. Call one member whose owner, own facts and implementation vary, and compare
 *    whether the walk continues in the implementation.
 * 2. Let a second class name the owner, whose member of the same name the compiler
 *    accepted for no declaration, and require the walk to leave it out.
 * 3. Compare every hop, reached node and path node of one dispatched call.
 * 4. Give the member eleven and twelve implementations, and ask backward from one
 *    of them, and for an end no route reaches.
 *
 * @evidence contracts/testing.md#behavioral-verification The real runTrace over the real memory index answers every row, and complete hops, depths, names, truncation marks and next actions are compared.
 * @evidence contracts/testing.md#independent-expectations Whether a declaration has a body, which code runs and what the walk left out are written by hand from the authored declarations and relations.
 * @evidence contracts/testing.md#distinguishing-cases Each row changes one fact of the member or of its implementation. A member with a relation contrasts with one of the same name without it. Eleven implementations are followed and twelve withheld in both directions, and a withheld implementation that every route already reached is no boundary while one unreached is.
 * @evidence contracts/testing.md#execution-ownership An exported unit entry over in-process graph memory; it starts no compiler, producer, server or process.
 */
export function test_ttscgraph_trace_dispatches_to_what_runs(): void {
  for (const [label, base, implementation, dispatches] of [
    ["interface", { owner: "interface" }, {}, true],
    ["class", { owner: "class" }, {}, false],
    ["abstract member", { modifiers: ["abstract"] }, {}, true],
    ["in an abstract class", { ownerModifiers: ["abstract"] }, {}, false],
    ["in an ambient class", { ownerModifiers: ["declare"] }, {}, true],
    ["abstract override", { owner: "interface" }, ABSTRACT, false],
  ] as [string, IBase, Partial<ResolverGraphNode>, boolean][]) {
    const { hops } = trace(
      {
        nodes: [
          "src/use.ts#use:function",
          [
            `src/port.ts#Port:${base.owner ?? "class"}`,
            { modifiers: base.ownerModifiers },
          ],
          ["src/port.ts#Port.run:method", { modifiers: base.modifiers }],
          "src/impl.ts#Impl:class",
          ["src/impl.ts#Impl.run:method", implementation],
        ],
        edges: ["use calls Port.run", "Impl.run overrides Port.run"],
      },
      { from: "use", focus: "execution" },
    );
    assert.deepEqual(
      hops.map(({ kind }) => kind),
      dispatches ? ["calls", "dispatches"] : ["calls"],
      label,
    );
  }

  const refused = trace(
    {
      nodes: [
        "src/use.ts#use:function",
        "src/port.ts#Port:interface",
        "src/port.ts#Port.run:method",
        "src/impl.ts#Good:class",
        "src/impl.ts#Good.run:method",
        "src/impl.ts#Bad:class",
        "src/impl.ts#Bad.run:method",
        "src/impl.ts#rejected:function",
      ],
      edges: [
        "use calls Port.run",
        "Good implements Port",
        "Good.run implements Port.run",
        "Bad implements Port",
        "Bad.run calls rejected",
      ],
    },
    { from: "use", focus: "execution" },
  );
  assert.deepEqual(
    refused.reached.map(({ name }) => name),
    ["Port.run", "Good.run"],
    "an equal name is no relation",
  );

  const one = fanout(1);
  const hops = [
    {
      from: "src/use.ts#use:function",
      to: "src/port.ts#Port.run:method",
      kind: "calls",
      depth: 1,
      evidence: { file: "src/use.ts", startLine: 1 },
    },
    {
      from: "src/port.ts#Port.run:method",
      to: "src/impl0.ts#Impl0.run:method",
      kind: "dispatches",
      depth: 2,
      evidence: { file: "src/impl0.ts", startLine: 10 },
    },
  ];
  const open = trace(one, { from: "use", focus: "execution" });
  assert.deepEqual(open.hops, hops);
  assert.deepEqual(depths(open.reached), [
    ["Port.run", 1],
    ["Impl0.run", 2],
  ]);
  const route = trace(one, { from: "use", to: "Impl0.run" });
  assert.deepEqual(route.hops, hops);
  assert.deepEqual(depths(route.path), [
    ["use", 0],
    ["Port.run", 1],
    ["Impl0.run", 2],
  ]);

  for (const direction of ["reverse", "impact"] as const)
    for (const [count, reached, truncated] of [
      [11, ["Port.run", "use"], false],
      [12, [], true],
    ] as const) {
      const result = trace(fanout(count), {
        from: "Impl0.run",
        direction,
        focus: "execution",
      });
      assert.deepEqual(
        result.reached.map(({ name }) => name),
        reached,
        `${direction} ${count}`,
      );
      assert.equal(result.truncated, truncated, `${direction} ${count}`);
    }

  for (const [direct, action, truncated] of [
    [11, "inspect", true],
    [12, "outside", false],
  ] as const) {
    const { next, result } = runTrace(createSceneGraph(fanout(12, direct)), {
      type: "trace",
      from: "use",
      to: "alone",
      focus: "execution",
    });
    assert.equal(next.action, action);
    assert.equal(result.truncated, truncated);
  }
}

/** What the called member and the declaration around it say of themselves. */
interface IBase {
  owner?: "class" | "interface";
  ownerModifiers?: ResolverGraphNode["modifiers"];
  modifiers?: ResolverGraphNode["modifiers"];
}

const ABSTRACT: Partial<ResolverGraphNode> = { modifiers: ["abstract"] };

/** A called interface member with so many implementations, some called too. */
function fanout(count: number, direct = 0): IGraphScene {
  const implementations = Array.from({ length: count }, (_, i) => `Impl${i}`);
  return {
    nodes: [
      "src/use.ts#use:function",
      "src/alone.ts#alone:function",
      "src/port.ts#Port:interface",
      "src/port.ts#Port.run:method",
      ...implementations.map(
        (name) => `src/${name.toLowerCase()}.ts#${name}.run:method`,
      ),
    ],
    edges: [
      "use calls Port.run 1",
      ...implementations.map(
        (name, i) => `${name}.run implements Port.run 1${i}`,
      ),
      ...implementations
        .slice(0, direct)
        .map((name, i) => `use calls ${name}.run 2${i}`),
    ],
  };
}

function trace(
  scene: IGraphScene,
  props: Omit<ITtscGraphTrace.IRequest, "type">,
): ITtscGraphTrace {
  return runTrace(createSceneGraph(scene), { type: "trace", ...props }).result;
}

function depths(
  nodes: readonly ITtscGraphTrace.INode[] | undefined,
): [string, number | undefined][] | undefined {
  return nodes?.map(({ name, depth }) => [name, depth]);
}
