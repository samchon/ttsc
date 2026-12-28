import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { auditBenchmarkTrace } from "../../internal/auditBenchmarkTrace";

/**
 * Verifies the audit counts the text of an evidence as avoidable only when the
 * same answer holds its lines as source.
 *
 * An answer that sends lines twice could send them once. A text from outside of
 * the returned source came once, and counting it would promise a saving that no
 * server can reach.
 *
 * 1. Return the lines 10 to 12 of a file as the source of one declaration.
 * 2. Add one evidence at a time: on the first and the last line, on both sides of
 *    the relation, and one step outside in each direction.
 * 3. Audit each answer alone and compare its exact savings.
 *
 * @evidence contracts/testing.md#behavioral-verification The audit command reads an authored trace with one answer, and its saving is the one that the report subtracts.
 * @evidence contracts/testing.md#independent-expectations Without the text, the answer is shorter by the member that held it. Its 2,000 characters are 500 tokens of four characters.
 * @evidence contracts/testing.md#distinguishing-cases Each refused row differs from an accepted one by one fact: a line before, a line behind, an end behind the source, another file or no source at all.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary trace per row and starts no process.
 */
export async function test_benchmark_trace_audit_counts_evidence_text_the_source_holds(): Promise<void> {
  const failures = new TestFailureLedger();
  for (const [name, evidence, expected, node] of [
    ["the first line", { startLine: 10 }, 500, {}],
    ["the last line", { startLine: 12 }, 500, {}],
    ["all lines", { startLine: 10, endLine: 12 }, 500, {}],
    ["a line before", { startLine: 9, endLine: 10 }, 0, {}],
    ["a line behind", { startLine: 13 }, 0, {}],
    ["an end behind", { startLine: 12, endLine: 13 }, 0, {}],
    ["another file", { file: "src/b.ts", startLine: 10 }, 0, {}],
    ["no source", { startLine: 10 }, 0, { source: undefined }],
  ] as const)
    for (const side of ["dependsOn", "dependedOnBy"])
      await failures.rowAsync(`${name}, ${side}`, async () => {
        const { tools } = await auditBenchmarkTrace([
          answer({
            file: "src/a.ts",
            line: 10,
            source: "a\nb\nc",
            ...node,
            [side]: [{ evidence: { file: "src/a.ts", ...evidence, text } }],
          }),
        ]);
        assert.equal(tools.exactAvoidableOutputTokens, expected);
      });
  failures.throwIfFailed("the audit misjudged the text of an evidence");
}

/** With its name, quotes and comma, the member takes 2,000 characters. */
const text = "y".repeat(2_000 - ',"text":""'.length);

/** One call of the graph that returns one declaration. */
function answer(node: object): object {
  return {
    type: "item.completed",
    item: {
      type: "mcp_tool_call",
      tool: "query",
      arguments: { request: { type: "details", handles: ["a"] } },
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              result: { type: "details", nodes: [node] },
            }),
          },
        ],
      },
    },
  };
}
