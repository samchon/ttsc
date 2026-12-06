import assert from "node:assert/strict";

import { TtscGraphApplication } from "../../../../packages/graph/src/TtscGraphApplication";
import type { ITtscGraphApplication } from "../../../../packages/graph/src/structures/ITtscGraphApplication";
import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";
import {
  type ResolverGraphNode,
  createSyntheticGraph,
} from "../internal/resolverGraph";

/**
 * Verifies that documentation references keep their own dependency relation.
 *
 * 1. Author one call, type reference and documentation link at a declaration.
 * 2. Observe full, execution and type traces and details from either endpoint.
 * 3. Check that bounded tour and trace results omit an existing tag.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual Graph application walks and projects the independently authored relations and tag through trace, details and tour.
 * @evidence contracts/testing.md#independent-expectations Literal node names, the three different edge kinds and one present evidence tag supply positive and negative expected results.
 * @evidence contracts/testing.md#distinguishing-cases Broad focus admits the documentation edge. Narrow focuses admit only execution or type edges. Neighbor details keep the bidirectional relation separate, and bounded results omit the tag that named details returns.
 * @evidence contracts/testing.md#execution-ownership The test-graph runner invokes the application and graph memory directly. The packed Graph boundary verifies that an actual source comment and checker propagate this relation over MCP.
 */
export async function test_ttscgraph_document_links_obey_focus_and_result_schema(): Promise<void> {
  const file = "src/notice.ts";
  const node = (
    name: string,
    kind: ResolverGraphNode["kind"],
    startLine: number,
  ): ResolverGraphNode => ({
    id: `${file}#${name}:${kind}`,
    name,
    kind,
    file,
    external: false,
    exported: true,
    evidence: { startLine },
  });
  const tag = {
    name: "evidence",
    text: "{@link ICited} The mirrored contract.",
  };
  const notice = { ...node("DocLinkedNotice", "function", 12), docTags: [tag] };
  const helper = node("helper", "function", 8);
  const used = node("IUsed", "interface", 4);
  const cited = node("ICited", "interface", 1);
  const edges: ITtscGraphDump.IEdge[] = [
    { from: notice.id, to: helper.id, kind: "calls" },
    { from: notice.id, to: used.id, kind: "type_ref" },
    { from: notice.id, to: cited.id, kind: "doc_ref" },
  ];
  const application = new TtscGraphApplication(
    createSyntheticGraph([notice, helper, used, cited], edges),
  );
  const ask = (request: ITtscGraphApplication.IProps["request"]) =>
    application.inspect_typescript_graph({
      question: "What does DocLinkedNotice depend on?",
      draft: {
        type: request.type,
        reason: "Read the distinct authored relationships.",
      },
      review: "Keep the requested Graph operation.",
      request,
    });

  for (const [focus, names, kinds] of [
    ["all", ["ICited", "IUsed", "helper"], ["calls", "doc_ref", "type_ref"]],
    ["execution", ["helper"], ["calls"]],
    ["types", ["IUsed"], ["type_ref"]],
  ] as const) {
    const { result } = await ask({
      type: "trace",
      from: notice.id,
      focus,
      maxDepth: 1,
    });
    if (result.type !== "trace") assert.fail("expected trace");
    assert.deepEqual(result.reached.map(({ name }) => name).sort(), names);
    assert.deepEqual(result.hops.map(({ kind }) => kind).sort(), kinds);
    assert.ok(!JSON.stringify(result).includes("docTags"));
  }

  const { result: details } = await ask({
    type: "details",
    handles: [notice.id, cited.id],
    neighbors: true,
    neighborLimit: 3,
  });
  if (details.type !== "details") assert.fail("expected details");
  const documenter = details.nodes.find(({ id }) => id === notice.id);
  const documented = details.nodes.find(({ id }) => id === cited.id);
  assert.deepEqual(documenter?.docTags, [tag]);
  assert.deepEqual(
    documenter?.calls?.map(({ name }) => name),
    ["helper"],
  );
  assert.deepEqual(
    documenter?.types?.map(({ name }) => name),
    ["IUsed"],
  );
  assert.ok(
    documenter?.dependsOn?.some(
      ({ id, relation }) => id === cited.id && relation === "doc_ref",
    ),
  );
  assert.ok(
    documented?.dependedOnBy?.some(
      ({ id, relation }) => id === notice.id && relation === "doc_ref",
    ),
  );

  const { result: tour } = await ask({
    type: "tour",
    reinterpretations: [notice.name],
  });
  if (tour.type !== "tour") assert.fail("expected tour");
  assert.ok(
    tour.entrypoints.some(({ id, line }) => id === notice.id && line === 12),
  );
  assert.ok(!JSON.stringify(tour).includes("docTags"));
}
