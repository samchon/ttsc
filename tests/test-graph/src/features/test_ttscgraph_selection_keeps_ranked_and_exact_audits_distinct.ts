import assert from "node:assert/strict";

import { TtscGraphApplication } from "../../../../packages/graph/src/TtscGraphApplication";
import {
  RESULT_AUDIT,
  RESULT_AUDIT_DETAILS,
  RESULT_AUDIT_ESCAPE,
  RESULT_AUDIT_SELECTION,
} from "../../../../packages/graph/src/server/resultAudit";
import type { ITtscGraphApplication } from "../../../../packages/graph/src/structures/ITtscGraphApplication";
import {
  type ResolverGraphNode,
  createSyntheticGraph,
} from "../internal/resolverGraph";

/**
 * Verifies ranked selection returns bounded handles for exact Graph requests.
 *
 * 1. Find handlers by rank and bound first-pass neighborhoods separately.
 * 2. Follow a returned handle through an exact trace and request details.
 * 3. Verify tour, overview and escape report their own audit contracts.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual Graph application ranks and projects independently authored functions, then follows one returned handle through the exact traversal.
 * @evidence contracts/testing.md#independent-expectations Twenty handlers all call the authored report and log functions. All stand in one file, which gives a ranking three hits. Literal source coordinates admit the declarations to the tour. Output envelopes, audit constants and actions identify the independent branches.
 * @evidence contracts/testing.md#distinguishing-cases Ranked lookup, bounded entrypoint neighborhood, tour shortlist, exact trace, details, overview and escape expose distinct branch results and continuation semantics.
 * @evidence contracts/testing.md#execution-ownership The test-graph runner invokes this unit against the application and graph memory in process. The packed Graph candidate separately checks the actual MCP wire response and producer connection.
 */
export async function test_ttscgraph_selection_keeps_ranked_and_exact_audits_distinct(): Promise<void> {
  const file = "src/handlers.ts";
  const node = (name: string, startLine: number): ResolverGraphNode => ({
    id: `${file}#${name}:function`,
    name,
    kind: "function",
    file,
    external: false,
    exported: true,
    evidence: { startLine },
  });
  const handlers = Array.from({ length: 20 }, (_, index) =>
    node(`handler${index}`, index + 1),
  );
  const report = node("report", 21);
  const log = node("log", 22);
  const application = new TtscGraphApplication(
    createSyntheticGraph(
      [...handlers, report, log],
      handlers.flatMap((handler) =>
        [report, log].map((callee) => ({
          from: handler.id,
          to: callee.id,
          kind: "calls" as const,
        })),
      ),
    ),
  );
  const ask = (request: ITtscGraphApplication.IProps["request"]) =>
    application.inspect_typescript_graph({
      question: "How do handler0 and the other handlers report and log?",
      draft: { type: request.type, reason: "Read authored handler facts." },
      review: "Keep the requested Graph operation.",
      request,
    });
  assert.equal(
    new Set([RESULT_AUDIT, RESULT_AUDIT_DETAILS, RESULT_AUDIT_SELECTION]).size,
    3,
  );
  const lookup = await ask({ type: "lookup", query: "handler", limit: 3 });
  assert.equal(lookup.audit, RESULT_AUDIT_SELECTION);
  if (lookup.result.type !== "lookup") assert.fail("expected ranked lookup");
  const hits = lookup.result.hits;
  assert.equal(new Set(hits.map(({ id }) => id)).size, 3);
  assert.equal(hits.length, 3);
  assert.equal(lookup.result.truncated, true);
  assert.ok(
    hits.every(
      ({ name, score }, index) =>
        /^handler(?:\d|1\d)$/.test(name) &&
        Number.isFinite(score) &&
        (index === 0 || hits[index - 1]!.score >= score),
    ),
  );

  const entrypoints = await ask({
    type: "entrypoints",
    query: "handler report log",
    limit: 8,
    neighbors: 1,
  });
  assert.equal(entrypoints.audit, RESULT_AUDIT_SELECTION);
  assert.equal(entrypoints.next.action, "inspect");
  if (entrypoints.result.type !== "entrypoints")
    assert.fail("expected entrypoint selection");
  // One file gives three hits. A handler only calls and the others are only
  // called, so each of them keeps one relation of two or of twenty.
  assert.equal(entrypoints.result.hits.length, 3);
  assert.deepEqual(
    entrypoints.result.neighborhood.map(({ name, dependsOn, dependedOnBy }) => [
      name,
      dependsOn.length,
      dependedOnBy.length,
    ]),
    entrypoints.result.hits.map(({ name }) =>
      name.startsWith("handler") ? [name, 1, 0] : [name, 0, 1],
    ),
  );
  assert.equal(entrypoints.result.truncated, true);

  const trace = await ask({
    type: "trace",
    from: hits[0]!.id,
    focus: "execution",
  });
  assert.equal(trace.audit, RESULT_AUDIT);
  if (trace.result.type !== "trace") assert.fail("expected exact trace");
  assert.equal(trace.result.start?.id, hits[0]!.id);
  assert.deepEqual(trace.result.reached.map(({ name }) => name).sort(), [
    "log",
    "report",
  ]);

  const tour = await ask({ type: "tour", reinterpretations: ["handler0"] });
  assert.equal(tour.audit, RESULT_AUDIT_SELECTION);
  if (tour.result.type !== "tour") assert.fail("expected tour");
  assert.ok(
    tour.result.primaryFlow.some(
      ({ start, reached }) =>
        start.name === "handler0" &&
        start.line === 1 &&
        reached.some(({ name }) => name === "report"),
    ),
  );

  for (const [request, audit] of [
    [{ type: "details", handles: ["handler0"] }, RESULT_AUDIT_DETAILS],
    [{ type: "overview", aspect: "all" }, RESULT_AUDIT],
    [
      { type: "escape", reason: "Read the outside specification." },
      RESULT_AUDIT_ESCAPE,
    ],
  ] as const satisfies readonly [
    ITtscGraphApplication.IProps["request"],
    string,
  ][]) {
    const reply = await ask(request);
    assert.deepEqual(Object.keys(reply), ["audit", "next", "result"]);
    assert.equal(reply.audit, audit);
    assert.equal(reply.result.type, request.type);
    if (reply.result.type === "escape")
      assert.equal(reply.next.action, "outside");
  }
}
