import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import type { ITtscGraphApplication } from "../../../../../packages/graph/src/structures/ITtscGraphApplication";
import { auditBenchmarkTrace } from "../../internal/auditBenchmarkTrace";

type Request = ITtscGraphApplication.IProps["request"];
type Result = ITtscGraphApplication.IOutput["result"];
type Kind = Request["type"];

/** One call of the server, and what the audit must say about it. */
interface IExchange<K extends Kind> {
  request: Extract<Request, { type: K }>;
  result: Extract<Result, { type: K }>;
  args: Record<string, unknown>;
  counts: Record<string, number>;
  chars: Record<string, number>;
}

/** Its JSON has 29 characters. */
const EVIDENCE = { file: "a.ts", startLine: 1 };
/** Its JSON has 69 characters, and 71 as the only entry of a list. */
const REFERENCE = {
  id: "b",
  name: "b",
  kind: "class",
  file: "b.ts",
  relation: "calls",
};
/** Its JSON has 53 characters. */
const ANCHOR = { reason: "r", name: "n", file: "a.ts", startLine: 1 };
const NODE = { id: "a", name: "a", kind: "class", file: "a.ts" };

/** Every kind of request that the server declares. */
const EXCHANGES: { [K in Kind]: IExchange<K> } = {
  details: {
    request: { type: "details", handles: ["a", "b"], neighbors: true },
    result: {
      type: "details",
      nodes: [
        {
          ...NODE,
          signature: "ab",
          members: [{ name: "m", kind: "method", signature: "abcd" }],
          calls: [REFERENCE],
          types: [REFERENCE],
          implementedBy: [REFERENCE],
          dependsOn: [REFERENCE],
          dependedOnBy: [REFERENCE],
        },
      ],
      unknown: ["x", "y"],
    },
    args: {
      handles: 2,
      neighbors: true,
      neighborLimit: 0,
      memberLimit: 0,
      dependencyLimit: 0,
    },
    counts: { nodes: 1, unknown: 2, ambiguous: 0, members: 1, references: 5 },
    chars: {
      detailsDependency: 355,
      detailsMemberSignature: 4,
      detailsSignature: 2,
    },
  },
  entrypoints: {
    request: { type: "entrypoints", query: "how", limit: 3, neighbors: 1 },
    result: {
      type: "entrypoints",
      hits: [{ ...NODE, signature: "abcdef", score: 1 }],
      mentions: [{ handle: "a" }, { handle: "b" }],
      neighborhood: [],
    },
    args: { limit: 3, neighbors: 1, queryChars: 3 },
    counts: { hits: 1, mentions: 2, neighborhood: 0 },
    chars: { lookupSignature: 6 },
  },
  escape: {
    request: { type: "escape", reason: "prose" },
    result: { type: "escape", skipped: true, reason: "prose" },
    args: { reasonChars: 5 },
    counts: {},
    chars: {},
  },
  lookup: {
    request: { type: "lookup", query: "docs/a.md", limit: 50 },
    result: {
      type: "lookup",
      hits: [{ ...NODE, signature: "abcde", score: 1 }],
    },
    args: { limit: 50, queryChars: 9 },
    counts: { hits: 1 },
    chars: { lookupSignature: 5 },
  },
  overview: {
    request: { type: "overview" },
    result: {
      type: "overview",
      project: "/work",
      counts: { files: 0, nodes: 0, edges: 0, byKind: {} },
      layers: [{ dir: "src", files: 1, exported: 1 }],
    },
    args: { aspect: "all" },
    counts: { publicApi: 0, hotspots: 0, layers: 1 },
    chars: {},
  },
  tour: {
    request: { type: "tour", reinterpretations: ["Job.run", "drain"] },
    result: {
      type: "tour",
      entrypoints: [],
      primaryFlow: [],
      nearby: [ANCHOR],
      tests: [],
      answerAnchors: [ANCHOR, ANCHOR],
    },
    args: { reinterpretations: 2, limit: 0, includeTests: true },
    counts: {
      entrypoints: 0,
      primaryFlow: 0,
      nearby: 1,
      tests: 0,
      answerAnchors: 2,
    },
    // 91 characters around empty lists, three anchors and one comma.
    chars: { tour: 251 },
  },
  trace: {
    request: { type: "trace", from: "a", to: "b", complete: true },
    result: {
      type: "trace",
      direction: "forward",
      hops: [
        { from: "a", to: "b", kind: "calls", depth: 1, evidence: EVIDENCE },
      ],
      reached: [NODE],
      truncated: true,
      path: [{ ...NODE, signature: "abc" }, NODE],
    },
    args: {
      direction: "forward",
      focus: "all",
      path: true,
      complete: true,
      maxDepth: 0,
      maxNodes: 0,
    },
    counts: { hops: 1, reached: 1, path: 2, candidates: 0 },
    chars: { traceEvidence: 29, tracePathSignature: 3 },
  },
};

/**
 * Verifies the audit reads every request that the graph server takes, and only
 * what the server answers (#3945).
 *
 * The audit described an older server. It did not know a tour, so all tours fell
 * into one line without arguments and without a size, and it judged source texts
 * that no answer holds.
 *
 * 1. Audit one call of each kind, in the shape that the server declares.
 * 2. Compare the arguments, the measured answer and the sums of the run.
 * 3. Audit traces on both sides of each bound of a broad one, and a lookup with a
 *    high limit.
 * 4. Audit a call of another tool.
 *
 * @evidence contracts/testing.md#behavioral-verification The case runs the audit command and reads the calls that it reports.
 * @evidence contracts/testing.md#independent-expectations The declarations of the server type the requests and answers, so a new kind or a lost field stops the type check. The sizes are counted by hand from the authored JSON.
 * @evidence contracts/testing.md#distinguishing-cases Each list has a length or a size of its own. A complete trace is broad without a target and is not with one. A limit above 12 is right for a documentation target.
 * @evidence contracts/testing.md#execution-ownership The case owns two temporary traces and starts no process.
 */
export async function test_benchmark_trace_audit_reads_every_request_of_the_server(): Promise<void> {
  const failures = new TestFailureLedger();
  const exchanges = Object.values(EXCHANGES);
  const { tools } = (await auditBenchmarkTrace([
    ...exchanges.map(({ request, result }) => call(request, result)),
    call({ type: "tour" }, { type: "tour" }, "search"),
  ])) as any;
  exchanges.forEach(({ request, result, args, counts, chars }, index) =>
    failures.row(request.type, () => {
      assert.deepEqual(tools.calls[index].args, { type: request.type, ...args });
      assert.deepEqual(tools.calls[index].graphPayload, {
        kind: request.type,
        counts,
        chars,
        truncated: "truncated" in result && result.truncated === true,
      });
    }),
  );
  failures.row("another tool", () => {
    const other = tools.calls[exchanges.length];
    assert.deepEqual(other.args, {});
    assert.equal(other.graphPayload, undefined);
  });
  failures.row("the sums of the run", () =>
    assert.deepEqual(tools.graphPayloadTotals, {
      detailsDependency: { chars: 355, estimatedTokens: 89 },
      detailsMemberSignature: { chars: 4, estimatedTokens: 1 },
      detailsSignature: { chars: 2, estimatedTokens: 1 },
      lookupSignature: { chars: 11, estimatedTokens: 3 },
      tour: { chars: 251, estimatedTokens: 63 },
      traceEvidence: { chars: 29, estimatedTokens: 8 },
      tracePathSignature: { chars: 3, estimatedTokens: 1 },
    }),
  );

  const requests: [Request, boolean][] = [
    [{ type: "trace", from: "a", complete: true }, true],
    [{ type: "trace", from: "a", to: "b", complete: true }, false],
    [{ type: "trace", from: "a", maxNodes: 30 }, true],
    [{ type: "trace", from: "a", maxDepth: 6 }, true],
    [{ type: "trace", from: "a", maxNodes: 29, maxDepth: 5 }, false],
    [{ type: "lookup", query: "docs/a.md", limit: 50 }, false],
    [{ type: "details", handles: ["a", "b"], neighbors: true }, false],
  ];
  const broad = (await auditBenchmarkTrace(
    requests.map(([request]) => call(request, {})),
  )) as any;
  requests.forEach(([request, expected], index) =>
    failures.row(JSON.stringify(request), () =>
      assert.deepEqual(
        broad.tools.calls[index].overfetchTypes,
        expected ? ["broadOpenTrace"] : [],
      ),
    ),
  );
  failures.throwIfFailed("the audit misreads the graph server");
}

/** One completed call in the stream of Codex. */
function call(
  request: object,
  result: object,
  tool = "inspect_typescript_graph",
): object {
  return {
    type: "item.completed",
    item: {
      type: "mcp_tool_call",
      tool,
      arguments: { question: "?", review: "", request },
      result: {
        content: [{ type: "text", text: JSON.stringify({ result }) }],
      },
    },
  };
}
