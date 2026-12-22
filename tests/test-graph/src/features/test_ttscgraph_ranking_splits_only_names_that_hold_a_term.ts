import assert from "node:assert/strict";
import vm from "node:vm";

import { runLookup } from "../../../../packages/graph/src/server/runLookup";
import { runTour } from "../../../../packages/graph/src/server/runTour";
import {
  type ResolverGraphNode,
  createSyntheticGraph,
} from "../internal/resolverGraph";

/**
 * Verifies a name that shares nothing with the request is not split into words.
 *
 * Splitting a name costs two replacements, a split and a lowercased copy, and
 * nearly every name of a project matches no term of a request. The answer must
 * not depend on whether those names were split.
 *
 * 1. Rank a small graph by lookup and by tour, counting the splits.
 * 2. Add four hundred unrelated names to the same file and rank again.
 * 3. Require the same answers and the same number of splits.
 * 4. Ask for a name that starts with an acronym: its two words find a name that
 *    holds them the other way around, by lookup and before another flow by
 *    tour.
 * 5. Ask for a very long run of capitals: it is read once, not once from each of
 *    its letters (samchon/ttsc#2620).
 *
 * @evidence contracts/testing.md#behavioral-verification The real runLookup and runTour rank an authored graph. The first hit and the tour's flow are asserted, so a ranking that splits nothing and matches nothing fails.
 * @evidence contracts/testing.md#independent-expectations The matching names and the four hundred unrelated ones are authored. The count comes from the split built-in, not from a counter in the product.
 * @evidence contracts/testing.md#distinguishing-cases A CamelCase part, a qualified member and a derived word ("cancellation" for `cancelOrder`) must match while the unrelated plain and qualified names grow.
 * @evidence contracts/testing.md#execution-ownership An exported unit entry over the in-process graph memory; no compiler, process or build. The replaced built-in is restored in a finally block.
 */
export function test_ttscgraph_ranking_splits_only_names_that_hold_a_term(): void {
  const small = rank(0);
  assert.deepEqual(small.hits, [
    "OrderService.cancelOrder",
    "OrderService",
    "chargeOrderCard",
  ]);
  assert.deepEqual(small.flows, [
    ["OrderService.cancelOrder -[calls]-> chargeOrderCard"],
  ]);
  assert.ok(small.splits > 0);
  assert.deepEqual(rank(200), small);

  // 4.
  const other = declaration("function", "alphaStart", 1);
  const server = declaration("function", "serverOfHttp", 2);
  const [otherEnd, serverEnd] = [
    declaration("function", "alphaEnd", 3),
    declaration("function", "betaEnd", 4),
  ];
  const graph = createSyntheticGraph(
    [other, server, otherEnd, serverEnd],
    [
      { from: other.id, to: otherEnd.id, kind: "calls" },
      { from: server.id, to: serverEnd.id, kind: "calls" },
    ],
  );
  const lookup = (query: string): string[] =>
    runLookup(graph, { type: "lookup", query }).result.hits.map(
      ({ name }) => name,
    );
  const tour = (name: string): string[] | undefined =>
    runTour(graph, { type: "tour", reinterpretations: [name] }, "Follow it")
      .result.primaryFlow[0]?.steps;
  assert.deepEqual(lookup("HTTPServer"), ["serverOfHttp"]);
  assert.deepEqual(tour("HTTPServer"), ["serverOfHttp -[calls]-> betaEnd"]);

  // 5.
  const long = "A".repeat(400_000);
  for (const run of [() => lookup(long).length, () => tour(long)?.length])
    vm.runInNewContext("run()", { run }, { timeout: 30_000 });
  assert.deepEqual(lookup(long), []);
}

const file = "src/shop.ts";

function declaration(
  kind: ResolverGraphNode["kind"],
  name: string,
  line: number,
  owner?: string,
): ResolverGraphNode {
  const qualifiedName = owner === undefined ? name : `${owner}.${name}`;
  return {
    id: `${file}#${qualifiedName}:${kind}`,
    kind,
    name,
    ...(owner === undefined ? {} : { qualifiedName }),
    file,
    external: false,
    evidence: { startLine: line },
  };
}

/** Rank one graph with pairs of unrelated names, and count the splits. */
function rank(pairs: number): {
  hits: string[];
  flows: string[][];
  splits: number;
} {
  const service = declaration("class", "OrderService", 1);
  const cancel = declaration("method", "cancelOrder", 2, "OrderService");
  const charge = declaration("function", "chargeOrderCard", 3);
  const graph = createSyntheticGraph(
    [
      service,
      cancel,
      charge,
      ...Array.from({ length: pairs }, (_, index) => [
        declaration("function", `unrelatedName${index}`, 4 + index),
        declaration("method", `run${index}`, 4 + index, "UnrelatedOwner"),
      ]).flat(),
    ],
    [{ from: cancel.id, to: charge.id, kind: "calls" }],
  );

  let splits = 0;
  const original = String.prototype.split;
  String.prototype.split = function (
    this: string,
    ...props: Parameters<typeof original>
  ) {
    splits++;
    return original.apply(this, props);
  } as typeof original;
  try {
    const { hits } = runLookup(graph, {
      type: "lookup",
      query: "order cancel",
    }).result;
    const { primaryFlow } = runTour(
      graph,
      { type: "tour", reinterpretations: ["cancellation"] },
      "Undo purchases",
    ).result;
    return {
      hits: hits.map(({ name }) => name),
      flows: primaryFlow.map(({ steps }) => steps),
      splits,
    };
  } finally {
    String.prototype.split = original;
  }
}
