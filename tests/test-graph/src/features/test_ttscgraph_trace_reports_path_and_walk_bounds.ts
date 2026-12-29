import assert from "node:assert/strict";

import { TtscGraphApplication } from "../../../../packages/graph/src/TtscGraphApplication";
import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";
import type { ITtscGraphTrace } from "../../../../packages/graph/src/structures/ITtscGraphTrace";
import {
  type ResolverGraphNode,
  createSyntheticGraph,
} from "../internal/resolverGraph";

/**
 * Verifies that a trace distinguishes an exhausted path from an omitted edge.
 *
 * 1. Author graphs with reachable targets, disconnected ends and a junction.
 * 2. Inspect normal and complete paths at exact and insufficient depths.
 * 3. Compare open walks whose limits include or omit an eligible node or hop, also
 *    where one node takes the whole hop limit.
 * 4. Ask for a target nobody declares, for a junction that only one focus follows,
 *    and backward along types alone.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual application indexes authored graph data and runs trace in its path, forward, reverse and impact modes.
 * @evidence contracts/testing.md#independent-expectations Literal edges define the three-hop seam, thirteen-hop chain, junction, cycles, external and type edges, and implementation relation. Exact hops, path length, follow-up action and truncation follow from those edges.
 * @evidence contracts/testing.md#distinguishing-cases Found paths include a zero-hop identity. Exhaustion contrasts with a depth-limited path, an external filtered by policy, and an already visited cycle. The walk rows distinguish exact and exceeded depth, node and hop limits, including cross edges and cycles. A shared type joins two ends for every relation and not for execution, and a type walk leaves the call and the dispatch out.
 * @evidence contracts/testing.md#execution-ownership The test-graph runner invokes this export directly in one Node process. Producer facts, transport and native session shutdown remain boundary assertions.
 */
export async function test_ttscgraph_trace_reports_path_and_walk_bounds(): Promise<void> {
  const longPath = Array.from({ length: 14 }, (_, index) => `n${index}`);
  const calls = [
    ["seamStart", "seamA"],
    ["seamA", "seamB"],
    ["seamB", "seamEnd"],
    ["holderA", "shared"],
    ["holderB", "shared"],
    ["externalStart", "externalBoundary"],
    ["externalBoundary", "externalWork"],
    ["cycleA", "cycleB"],
    ["cycleB", "cycleA"],
    ["leafStart", "leaf"],
    ["chainStart", "chainMiddle"],
    ["chainMiddle", "chainTail"],
    ["typeStart", "typeBoundary"],
    ["crossStart", "crossLeft"],
    ["crossStart", "crossRight"],
    ["crossLeft", "crossRight"],
    ["exactHopStart", "exactHopA"],
    ["exactHopStart", "exactHopB"],
    ["exactHopA", "exactHopStart"],
    ["exactHopA", "exactHopB"],
    ["overflowHopStart", "overflowHopA"],
    ["overflowHopStart", "overflowHopB"],
    ["overflowHopA", "overflowHopStart"],
    ["overflowHopA", "overflowHopB"],
    ["overflowHopB", "overflowHopA"],
    ["useEmitter", "Emitter.fire"],
    ...longPath.slice(1).map((to, index) => [longPath[index]!, to]),
  ] as const;
  const functions = new Set([
    "apartLeft",
    "apartRight",
    "typeLeft",
    "typeRight",
    "manyStart",
    "manyTarget",
    ...calls.flat().filter((name) => name !== "Emitter.fire"),
  ]);
  const node = (
    qualifiedName: string,
    kind: ResolverGraphNode["kind"],
  ): ResolverGraphNode => ({
    id: `src/flow.ts#${qualifiedName}:${kind}`,
    name: qualifiedName.split(".").at(-1)!,
    qualifiedName,
    kind,
    file: "src/flow.ts",
    external: qualifiedName === "externalWork",
  });
  const nodes = [
    ...Array.from(functions, (name) => node(name, "function")),
    node("TypeLeaf", "interface"),
    node("TypeMiddle", "interface"),
    node("TypeBase", "interface"),
    node("TypeShared", "interface"),
    node("TypeOther", "interface"),
    node("Emitter", "interface"),
    node("Emitter.fire", "method"),
    node("Silent", "class"),
    node("Silent.fire", "method"),
    node("First.duplicate", "function"),
    node("Second.duplicate", "function"),
  ];
  const ids = new Map(
    nodes.map(({ qualifiedName, id }) => [qualifiedName, id]),
  );
  const edge = (
    from: string,
    to: string,
    kind: ITtscGraphDump.IEdge["kind"],
  ): ITtscGraphDump.IEdge => ({
    from: ids.get(from)!,
    to: ids.get(to)!,
    kind,
  });
  const graph = createSyntheticGraph(nodes, [
    ...calls.map(([from, to]) => edge(from!, to!, "calls")),
    edge("typeBoundary", "TypeBase", "type_ref"),
    edge("TypeLeaf", "TypeMiddle", "extends"),
    edge("TypeMiddle", "TypeBase", "extends"),
    edge("Silent.fire", "Emitter.fire", "implements"),
    edge("typeLeft", "TypeShared", "type_ref"),
    edge("typeRight", "TypeShared", "type_ref"),
    ...(["calls", "instantiates", "renders", "accesses"] as const).map((kind) =>
      edge("manyStart", "manyTarget", kind),
    ),
    edge("manyStart", "TypeOther", "type_ref"),
  ]);
  const application = new TtscGraphApplication(graph);
  const trace = async (request: Omit<ITtscGraphTrace.IRequest, "type">) => {
    const { next, result } = await application.inspect_typescript_graph({
      question: "Which authored dependencies connect these declarations?",
      draft: {
        reason: "Trace follows the recorded graph edges.",
        type: "trace",
      },
      review: "Keep the requested trace.",
      request: { type: "trace", ...request },
    });
    assert.equal(result.type, "trace");
    if (result.type !== "trace") assert.fail("expected a trace");
    return { next, result };
  };

  const disconnected = await trace({ from: "apartLeft", to: "apartRight" });
  assert.equal(disconnected.next.action, "outside");
  const junction = await trace({
    from: "holderA",
    to: "holderB",
    focus: "all",
  });
  assert.equal(junction.next.action, "inspect");
  assert.deepEqual(
    junction.result.junctions?.map(({ name }) => name),
    ["shared"],
  );

  const seam = { from: "seamStart", to: "seamEnd", focus: "all" } as const;
  const bounded = await trace({ ...seam, maxDepth: 2 });
  assert.equal(bounded.next.action, "inspect");
  assert.equal(bounded.next.request, "trace");
  assert.notEqual(bounded.next.reason, disconnected.next.reason);
  assert.notEqual(bounded.next.reason, junction.next.reason);
  assert.equal(bounded.result.junctions, undefined);
  assert.equal(bounded.result.truncated, true);
  const found = await trace({ ...seam, maxDepth: 3 });
  assert.equal(found.next.action, "answer");
  assert.deepEqual(
    found.result.path?.map(({ name }) => name),
    ["seamStart", "seamA", "seamB", "seamEnd"],
  );

  const long = { from: "n0", to: "n13", focus: "execution" } as const;
  assert.equal((await trace({ ...long, maxDepth: 12 })).next.action, "inspect");
  for (const limits of [
    { maxDepth: 13 },
    { complete: true, maxDepth: 1, maxNodes: 1 },
  ]) {
    const response = await trace({ ...long, ...limits });
    assert.equal(response.next.action, "answer");
    assert.equal(response.result.hops.length, 13);
    assert.deepEqual(
      response.result.path?.map(({ name }) => name),
      longPath,
    );
  }
  for (const depth of [1, 12]) {
    const response = await trace({ ...long, to: `n${depth}`, maxDepth: depth });
    assert.equal(response.next.action, "answer");
    assert.equal(response.result.hops.length, depth);
  }

  const self = await trace({ from: "apartLeft", to: "apartLeft" });
  assert.equal(self.next.action, "answer");
  assert.deepEqual(
    self.result.path?.map(({ id }) => id),
    [ids.get("apartLeft")],
  );
  assert.deepEqual(self.result.hops, []);
  assert.deepEqual(self.result.steps, []);
  assert.equal(self.result.junctions, undefined);
  for (const [from, to, action] of [
    ["duplicate", "duplicate", "clarify"],
    ["apartLeft", "duplicate", "inspect"],
  ] as const) {
    const response = await trace({ from, to });
    assert.equal(response.next.action, action);
    assert.deepEqual(response.result.candidates?.map(({ id }) => id).sort(), [
      ids.get("First.duplicate"),
      ids.get("Second.duplicate"),
    ]);
  }

  const external = {
    from: "externalStart",
    to: "apartRight",
    focus: "execution",
    maxDepth: 1,
  } as const;
  // The first hop lands on the local boundary. The onward external is
  // therefore an eligible depth frontier only when externals are allowed.
  assert.equal(
    (await trace({ ...external, includeExternal: false })).next.action,
    "outside",
  );
  assert.equal(
    (await trace({ ...external, includeExternal: true })).next.action,
    "inspect",
  );
  assert.equal(
    (
      await trace({
        from: "cycleA",
        to: "apartRight",
        focus: "execution",
        maxDepth: 1,
      })
    ).next.action,
    "outside",
  );

  const types = { from: "TypeLeaf", to: "TypeBase", focus: "types" } as const;
  assert.equal((await trace({ ...types, maxDepth: 1 })).next.action, "inspect");
  assert.equal((await trace({ ...types, maxDepth: 2 })).next.action, "answer");
  const dispatch = {
    from: "useEmitter",
    to: "Silent.fire",
    focus: "execution",
  } as const;
  assert.equal(
    (await trace({ ...dispatch, maxDepth: 1 })).next.action,
    "inspect",
  );
  assert.equal(
    (await trace({ ...dispatch, maxDepth: 2 })).result.hops.at(-1)?.kind,
    "dispatches",
  );

  const nowhere = await trace({ from: "apartLeft", to: "nowhere" });
  assert.equal(nowhere.next.action, "outside");
  assert.equal(nowhere.result.start?.name, "apartLeft");
  assert.equal(nowhere.result.path, undefined);
  assert.equal(nowhere.result.candidates, undefined);

  // The type both ends name is a seam between them, but no code runs in it.
  const typed = { from: "typeLeft", to: "typeRight" } as const;
  const shared = await trace({ ...typed, focus: "all" });
  assert.equal(shared.next.action, "inspect");
  assert.deepEqual(
    shared.result.junctions?.map(({ name }) => name),
    ["TypeShared"],
  );
  const executed = await trace({ ...typed, focus: "execution" });
  assert.equal(executed.next.action, "outside");
  assert.equal(executed.result.junctions, undefined);

  // Types alone: neither the call of a function that names one, nor the
  // dispatch that leads from an implementation to its callers.
  for (const [from, reached] of [
    ["TypeBase", ["TypeMiddle", "typeBoundary", "TypeLeaf"]],
    ["Silent.fire", []],
  ] as const)
    assert.deepEqual(
      (
        await trace({ from, direction: "reverse", focus: "types" })
      ).result.reached.map(({ name }) => name),
      reached,
    );

  for (const [direction, completeStart, omittedStart] of [
    ["forward", "leafStart", "chainStart"],
    ["reverse", "leaf", "chainTail"],
    ["impact", "leaf", "chainTail"],
  ] as const) {
    const limits = {
      direction,
      focus: "execution",
      maxDepth: 1,
      maxNodes: 8,
    } as const;
    assert.equal(
      (await trace({ ...limits, from: completeStart })).result.truncated,
      false,
    );
    assert.equal(
      (await trace({ ...limits, from: omittedStart })).result.truncated,
      true,
    );
  }
  for (const includeExternal of [false, true]) {
    const result = await trace({
      from: "externalStart",
      focus: "execution",
      includeExternal,
      maxDepth: 1,
    });
    assert.equal(result.result.truncated, includeExternal);
  }
  for (const focus of ["execution", "all"] as const) {
    const result = await trace({ from: "typeStart", focus, maxDepth: 1 });
    assert.equal(result.result.truncated, focus === "all");
  }
  for (const [from, numHops] of [
    ["cycleA", 2],
    ["crossStart", 3],
  ] as const) {
    const limits = { from, focus: "execution" } as const;
    assert.equal(
      (await trace({ ...limits, maxDepth: 1 })).result.truncated,
      true,
    );
    const complete = await trace({ ...limits, maxDepth: 2 });
    assert.equal(complete.result.hops.length, numHops);
    assert.equal(complete.result.truncated, false);
  }
  for (const [from, truncated] of [
    ["leafStart", false],
    ["crossStart", true],
  ] as const) {
    const result = await trace({
      from,
      focus: "execution",
      maxDepth: 3,
      maxNodes: 1,
    });
    assert.equal(result.result.reached.length, 1);
    assert.equal(result.result.truncated, truncated);
  }
  for (const [from, truncated] of [
    ["exactHopStart", false],
    ["overflowHopStart", true],
  ] as const) {
    const result = await trace({
      from,
      focus: "execution",
      maxDepth: 3,
      maxNodes: 2,
    });
    assert.equal(result.result.hops.length, 4);
    assert.equal(result.result.truncated, truncated);
  }
  // Two hops for each node. Four relations to one node take all four, so the
  // second node has no hop left although it has a place.
  for (const [maxNodes, numHops, reached] of [
    [2, 4, ["manyTarget"]],
    [3, 5, ["manyTarget", "TypeOther"]],
  ] as const) {
    const { result } = await trace({
      from: "manyStart",
      focus: "all",
      maxNodes,
    });
    assert.equal(result.hops.length, numHops);
    assert.deepEqual(
      result.reached.map(({ name }) => name),
      reached,
    );
    assert.equal(result.truncated, maxNodes === 2);
  }
}
