import assert from "node:assert/strict";
import { Session } from "node:inspector/promises";
import { isMainThread } from "node:worker_threads";

import { TtscGraphMemory } from "../../../../packages/graph/src/model/TtscGraphMemory";
import { copyGraphSnapshot } from "../../../../packages/graph/src/model/copyGraphSnapshot";
import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";
import { runCoverageCase } from "../../../utils/src/internal/runCoverageCase";

/**
 * Verifies a resident projection copies no fact the store already froze, and a
 * cold one detaches its caller's facts once (samchon/ttsc#2923).
 *
 * The shard store owns frozen rows and the projection keeps them, but each
 * rebuilt file used to clone every nested fact of them again. Supported V8 call
 * counters observe the actual source operations without replacing one. Counts
 * concern ownership work, with no elapsed-time limit.
 *
 * 1. Construct one frozen file component, then reuse its exact input.
 * 2. Replace its facts and invalidate global metadata separately.
 * 3. Require shared nested facts in the resident model, caller-independent ones in
 *    the cold model, and frozen records with class-member refinement in both.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual public Memory construction is observed through Node Inspector precise call counts: each rebuilt resident file synthesizes once and copies nothing, exact reuse does neither, and a cold model makes one final detachment. Nested identity, frozen records, literal facts and refinement assertions verify ownership remains intact.
 * @evidence contracts/testing.md#independent-expectations Frozen store rows need no copy and a caller's mutable dump needs exactly one, which define literal copy counts; authored old/new tag text, variable/property kinds and object identity define sharing and isolation independently of synthesis. Counters identify actual named operations, not source-text patterns or a timing proxy.
 * @evidence contracts/testing.md#distinguishing-cases Initial resident construction, unchanged reference reuse, changed nested facts, producer-metadata invalidation and mutable cold caller input distinguish reconstruction, reuse, sharing and isolation. Existing resident units own multi-file dependency/order, atomic validation, source authority and public mutable ShardStore.apply coverage.
 * @evidence contracts/testing.md#execution-ownership The matching source-unit export calls actual model construction in-process through the normal source loader. Node Inspector observes synchronous operations in this sequential suite; finally stops profiling and disconnects the session. No worker, native compiler, installation or build runs.
 */
export async function test_ttscgraph_resident_projection_shares_frozen_nested_facts(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const input: ITtscGraphDump = {
    project: "/authored",
    tsconfig: "tsconfig.json",
    provenance: {
      schemaVersion: 9,
      capabilities: ["docTags"],
      producer: { tool: "authored", version: "1", typescript: "none" },
      universe: { configs: [], roots: [] },
      sources: [],
    },
    diagnostics: [],
    nodes: [
      {
        id: "src/one.ts#One:class",
        name: "One",
        kind: "class",
        file: "src/one.ts",
        external: false,
        docTags: [{ name: "tag", text: "old" }],
      },
      {
        id: "src/one.ts#One.value:variable",
        name: "value",
        qualifiedName: "One.value",
        kind: "variable",
        file: "src/one.ts",
        external: false,
        literals: ["1"],
        evidence: { startLine: 2, startCol: 3, endLine: 2, endCol: 8 },
        implementation: { startLine: 4, startCol: 1, endLine: 4, endCol: 9 },
      },
    ],
    edges: [
      {
        from: "src/one.ts#One:class",
        to: "src/one.ts#One.value:variable",
        kind: "accesses",
        evidence: { startLine: 1, startCol: 1, endLine: 1, endCol: 4 },
      },
    ],
  };
  const frozen = copyGraphSnapshot(input);
  const changedInput = structuredClone(input);
  changedInput.nodes[0]!.docTags![0]!.text = "new";
  const changed = copyGraphSnapshot(changedInput);
  const metadata = Object.freeze({
    ...changed,
    provenance: Object.freeze({
      ...changed.provenance,
      producer: Object.freeze({ ...changed.provenance.producer, version: "2" }),
    }),
  });
  const inspector = new Session();
  inspector.connect();
  let enabled = false;
  let started = false;
  const failures: unknown[] = [];
  try {
    await inspector.post("Profiler.enable");
    enabled = true;
    await inspector.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    started = true;
    const sample = async (
      name: string,
      run: () => TtscGraphMemory,
      expected: { copies: number; syntheses: number },
    ) => {
      const model = run();
      const coverage = await inspector.post("Profiler.takePreciseCoverage");
      const count = (file: string, operation: string): number =>
        coverage.result
          .find((entry) => entry.url.replaceAll("\\", "/").endsWith("/" + file))
          ?.functions.find((entry) => entry.functionName === operation)
          ?.ranges[0]?.count ?? 0;
      const observed = {
        synthesize: count("TtscGraphProjection.ts", "synthesize"),
        full: count("TtscGraphProjection.ts", "full"),
        copyGraphSnapshot: count("copyGraphSnapshot.ts", "copyGraphSnapshot"),
      };
      console.log(JSON.stringify({ phase: name, observed }));
      try {
        assert.deepEqual(observed, {
          synthesize: expected.syntheses,
          full: expected.copies,
          copyGraphSnapshot: expected.copies,
        });
      } catch (cause) {
        failures.push(new Error(name, { cause }));
      }
      return model;
    };
    const rebuilt = { copies: 0, syntheses: 1 };
    const first = await sample(
      "initial",
      () => TtscGraphMemory.fromResident(frozen),
      rebuilt,
    );
    const second = await sample(
      "unchanged",
      () => TtscGraphMemory.fromResident(frozen, first),
      { copies: 0, syntheses: 0 },
    );
    const third = await sample(
      "changed facts",
      () => TtscGraphMemory.fromResident(changed, second),
      rebuilt,
    );
    const fourth = await sample(
      "metadata",
      () => TtscGraphMemory.fromResident(metadata, third),
      rebuilt,
    );
    const cold = await sample(
      "cold caller",
      () => TtscGraphMemory.from(input),
      { copies: 1, syntheses: 1 },
    );
    const id = input.nodes[0]!.id;
    const member = input.nodes[1]!.id;
    assert.equal(second.node(id), first.node(id));
    assert.notEqual(third.node(id), first.node(id));
    assert.notEqual(fourth.node(id), third.node(id));
    assert.deepEqual(fourth.nodes, third.nodes);
    assert.deepEqual(fourth.edges, third.edges);
    assert.equal(first.node(id)!.docTags![0]!.text, "old");
    assert.equal(third.node(id)!.docTags![0]!.text, "new");
    assert.deepEqual(cold.nodes, first.nodes);
    assert.deepEqual(cold.edges, first.edges);
    const assertFrozen = (value: unknown): void => {
      if (value === null || typeof value !== "object") return;
      assert.ok(Object.isFrozen(value));
      for (const child of Object.values(value)) assertFrozen(child);
    };
    for (const [model, source, shared] of [
      [first, frozen, true],
      [cold, input, false],
    ] as const) {
      assert.equal(model.node(member)!.kind, "property");
      assert.equal(source.nodes[1]!.kind, "variable");
      assert.equal(
        model.node(id)!.docTags === source.nodes[0]!.docTags,
        shared,
      );
      assert.equal(
        model.node(member)!.literals === source.nodes[1]!.literals,
        shared,
      );
      // A span gets its file back, so it is a record of the model either way.
      assert.notEqual(model.edges[0]!.evidence, source.edges[0]!.evidence);
      assert.equal(model.edges[0]!.evidence!.file, "src/one.ts");
      assertFrozen(model.nodes);
      assertFrozen(model.edges);
    }
    input.nodes[0]!.docTags![0]!.text = "caller mutation";
    input.nodes[1]!.literals!.push("2");
    input.edges[0]!.evidence!.startLine = 9;
    assert.equal(cold.node(id)!.docTags![0]!.text, "old");
    assert.deepEqual(cold.node(member)!.literals, ["1"]);
    assert.equal(cold.edges[0]!.evidence!.startLine, 1);
    assert.ok(!Object.isFrozen(input.nodes[0]!.docTags![0]));
    assert.ok(!Object.isFrozen(input.nodes[1]!.literals));
    if (failures.length)
      throw new AggregateError(failures, "Projection copy counts");
  } finally {
    try {
      try {
        if (started) await inspector.post("Profiler.stopPreciseCoverage");
      } finally {
        if (enabled) await inspector.post("Profiler.disable");
      }
    } finally {
      inspector.disconnect();
    }
  }
}
