import assert from "node:assert/strict";
import vm from "node:vm";

import { identifierWords } from "../../../../packages/graph/src/server/identifierWords";
import { runLookup } from "../../../../packages/graph/src/server/runLookup";
import { runTour } from "../../../../packages/graph/src/server/runTour";
import {
  type ResolverGraphNode,
  createSyntheticGraph,
} from "../internal/resolverGraph";

/**
 * Verifies a request finds a name by the words the name consists of, whatever
 * other names stand beside it.
 *
 * Ranking splits a name into words only when the name holds a term of the
 * request, because nearly every name of a project holds none. A test of the
 * unsplit name that is too narrow loses a declaration without a trace.
 *
 * 1. Rank a small graph by lookup and by tour, and again with four hundred
 *    unrelated names in the same file.
 * 2. Ask for the words of a name with a searched part and of one without: the
 *    second has none. Rank a graph whose names report each split: both rankings
 *    split the names with a part of the request and no other
 *    (samchon/ttsc#2892).
 * 3. Ask for a name that starts with an acronym: its two words find a name that
 *    holds them the other way around, by lookup and before another flow by
 *    tour.
 * 4. Ask for a very long run of capitals: it is read once, not once from each of
 *    its letters (samchon/ttsc#2620).
 *
 * @evidence contracts/testing.md#behavioral-verification The real runLookup and runTour rank an authored graph. The hits and the tour's flow are asserted, so a ranking that matches nothing fails. The names they rank are strings that report being split, so both rankings show which names they split.
 * @evidence contracts/testing.md#independent-expectations The matching names, their order and the four hundred unrelated ones are authored.
 * @evidence contracts/testing.md#distinguishing-cases A CamelCase part, a qualified member and a derived word ("cancellation" for `cancelOrder`) must match while the unrelated plain and qualified names grow. A reading of the capitals that starts at each of them exceeds the limit of its context.
 * @evidence contracts/testing.md#execution-ownership An exported unit entry over the in-process graph memory; no compiler, process or build.
 */
export function test_ttscgraph_ranking_finds_a_name_by_its_words(): void {
  const small = rank(0);
  assert.deepEqual(small, {
    hits: ["OrderService.cancelOrder", "OrderService", "chargeOrderCard"],
    flows: [["OrderService.cancelOrder -[calls]-> chargeOrderCard"]],
  });
  assert.deepEqual(rank(200), small);

  // 2.
  const words = (name: string) =>
    identifierWords.matching(name, name.toLowerCase(), ["cancel", "http"]);
  assert.deepEqual(words("OrderService.cancelOrder"), [
    "order",
    "service",
    "cancel",
    "order",
  ]);
  assert.deepEqual(words("getHTTPResponse"), ["get", "http", "response"]);
  assert.deepEqual(words("UnrelatedOwner.run1"), []);
  splitsOnlyMatchingNames();

  // 3.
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

  // 4.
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

/** Rank names that report being split, most of which hold no searched part. */
function splitsOnlyMatchingNames(): void {
  const split = new Set<string>();
  class Name extends String {
    override replace(searched: any, replacement: any): string {
      split.add(this.toString());
      return super.replace(searched, replacement);
    }
  }
  const nodes = [
    declaration("method", "cancelOrder", 1, "OrderService"),
    declaration("function", "chargeOrderCard", 2),
    ...Array.from({ length: 20 }, (_, index) =>
      declaration("method", `run${index}`, 3 + index, "UnrelatedOwner"),
    ).map((node) => ({ ...node, file: "src/unrelated.ts" })),
  ];
  const graph = createSyntheticGraph(nodes, [
    { from: nodes[0]!.id, to: nodes[1]!.id, kind: "calls" },
  ]);
  const reporting: typeof graph = Object.create(graph, {
    nodes: {
      value: graph.nodes.map((node) => ({
        ...node,
        name: new Name(node.name),
        ...(node.qualifiedName === undefined
          ? {}
          : { qualifiedName: new Name(node.qualifiedName) }),
      })),
    },
  });
  const splits = (rank: () => unknown): string[] => {
    split.clear();
    rank();
    return [...split].sort();
  };
  assert.deepEqual(
    splits(() => runLookup(reporting, { type: "lookup", query: "cancel" })),
    ["OrderService.cancelOrder", "cancelOrder"],
  );
  assert.deepEqual(
    splits(() =>
      runTour(
        reporting,
        { type: "tour", reinterpretations: ["cancellation"] },
        "Undo purchases",
      ),
    ),
    ["OrderService.cancelOrder", "cancelOrder"],
  );
}

/** Rank one graph with pairs of unrelated names. */
function rank(pairs: number): { hits: string[]; flows: string[][] } {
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
  };
}
