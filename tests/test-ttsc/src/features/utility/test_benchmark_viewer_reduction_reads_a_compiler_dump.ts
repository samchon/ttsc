import { TestFailureLedger, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runBenchmarkCommand } from "../../internal/runBenchmarkCommand";

/**
 * Verifies the viewer reduction reads the dump that the compiler writes
 * (#4019).
 *
 * A dump proves its snapshot in an object beside its facts. The viewer needs
 * the facts only, and it names the graph after the folder of the project.
 *
 * 1. Write a dump with every member of the envelope that `ttscgraph dump` prints.
 * 2. Reduce it as the executable does, once for a path of each system.
 * 3. Compare the nodes, the links, the name and the label of the origin.
 * 4. Refuse a document without edges, and leave no output for it.
 *
 * @evidence contracts/testing.md#behavioral-verification Each row calls the function that the executable calls, with a dump on the disk, and reads the file that the website would show.
 * @evidence contracts/testing.md#independent-expectations The envelope is written by hand from the documented members of the native dump, and the expected graph is its one relation.
 * @evidence contracts/testing.md#distinguishing-cases The old reader refused every envelope with a provenance object. A reader that copies the object fails the label, one that keeps the whole path fails the name, and one that accepts anything fails the last row.
 * @evidence contracts/testing.md#execution-ownership The command runs in a thread with arguments of its own and starts no compiler. Every file stays in a temporary directory.
 */
export async function test_benchmark_viewer_reduction_reads_a_compiler_dump(): Promise<void> {
  const root: string = TestProject.tmpdir("viewer-reduction-");
  const ledger = new TestFailureLedger();

  const reduce = async (name: string, dump: object) => {
    const input: string = path.join(root, `${name}.raw.json`);
    const output: string = path.join(root, `${name}.json`);
    fs.writeFileSync(input, JSON.stringify(dump));
    const result = await runBenchmarkCommand(
      new URL(
        "../../../../../benchmarks/graph/src/TtscBenchmarkGraphReduceCommand.ts",
        import.meta.url,
      ),
      "TtscBenchmarkGraphReduceCommand",
      [`--in=${input}`, `--out=${output}`],
    );
    return {
      result,
      graph: fs.existsSync(output)
        ? JSON.parse(fs.readFileSync(output, "utf8"))
        : undefined,
    };
  };

  for (const [name, project] of [
    ["posix", "/work/shop"],
    ["windows", "D:/work/shop"],
  ] as const)
    await ledger.rowAsync(`a dump of ${project}`, async () => {
      const { result, graph } = await reduce(name, envelope(project));
      assert.deepEqual(result, {});
      assert.equal(graph.project, "shop");
      assert.equal(graph.provenance, "checker-resolved");
      assert.deepEqual(
        graph.nodes.map((node: { id: string }) => node.id),
        [CALLER, CALLEE],
      );
      assert.deepEqual(graph.links, [
        { source: CALLER, target: CALLEE, kind: "value-call" },
      ]);
    });

  await ledger.rowAsync("a document without edges", async () => {
    const { result, graph } = await reduce("edgeless", {
      ...envelope("/work/shop"),
      edges: undefined,
    });
    assert.deepEqual(result, {
      error: "graph dump must contain valid nodes and edges",
    });
    assert.equal(graph, undefined);
  });

  ledger.throwIfFailed("viewer reduction failures");
}

const CALLER = "src/order.ts#order:function";
const CALLEE = "src/price.ts#price:function";

/** One call between two files, in the envelope of `ttscgraph dump`. */
function envelope(project: string) {
  const node = (id: string, name: string) => ({
    id,
    kind: "function",
    name,
    file: `src/${name}.ts`,
    external: false,
    exported: true,
    evidence: { startLine: 1 },
  });
  return {
    project,
    tsconfig: "tsconfig.json",
    provenance: {
      schemaVersion: 9,
      capabilities: ["sourceDigests", "docTags"],
      producer: { tool: "ttscgraph", version: "", typescript: "7.0.0-dev" },
      universe: { configs: [], roots: [] },
      sources: [],
    },
    diagnostics: [],
    nodes: [node(CALLER, "order"), node(CALLEE, "price")],
    edges: [{ from: CALLER, to: CALLEE, kind: "calls" }],
  };
}
