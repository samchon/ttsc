import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { inputMetadataSignature } from "../../../../../packages/unplugin/src/core/transform/inputs/inputMetadataSignature";
import type { TtscExternalDependencyWitness } from "../../../../../packages/unplugin/src/core/transform/validation/TtscExternalDependencyWitness";
import { captureExternalInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/captureExternalInputSnapshot";
import { PERMISSIVE_PROJECT_MEMBERSHIP_POLICY } from "../../../../../packages/unplugin/src/core/tsconfig/PERMISSIVE_PROJECT_MEMBERSHIP_POLICY";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the snapshot of the files outside the program is complete only while
 * a plugin's dependency still is what its reader saw.
 *
 * A plugin reads its own files while it compiles. The snapshot is taken later,
 * so a file written in between would be recorded as the one that was read.
 *
 * 1. Witness a dependency of a plugin, capture it and require a complete answer.
 * 2. Change each part of the witness alone and require the named refusal.
 * 3. Withhold the witness, then break the observation of a candidate instead.
 *
 * @evidence contracts/testing.md#behavioral-verification captureExternalInputSnapshot compares authored witnesses with a real file.
 * @evidence contracts/testing.md#independent-expectations The unit computes the digest itself and changes one part, so the file cannot be the one that was read.
 * @evidence contracts/testing.md#distinguishing-cases The unchanged witness is complete. Every other row differs from it in one part of the witness or of the graph.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No plugin and no compiler starts.
 */
export function test_plugin_dependency_is_admitted_only_as_its_reader_saw_it(): void {
  const ledger = new TestFailureLedger();
  const text = '{"rule":1}\n';
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "src/main.ts": "export {};\n",
      "plugin.json": text,
    }),
  );
  const dependency = path.join(root, "plugin.json");
  const candidate = path.join(root, "absent.d.ts");
  const digest = createHash("sha256").update(text).digest("hex");
  const seen: TtscExternalDependencyWitness = {
    hash: digest,
    realpath: dependency,
    signature: inputMetadataSignature(dependency),
    stable: true,
  };
  const capture = (
    input: string,
    witness: ReadonlyMap<string, TtscExternalDependencyWitness> | undefined,
    graph?: ITtscCompilerTransformation.IReferenceGraph,
  ) => {
    const cached: TtscCachedProjectTransform = {
      authority: GenerationAuthority.INCOMPLETE,
      inputHashes: {},
      membershipPolicy: PERMISSIVE_PROJECT_MEMBERSHIP_POLICY,
      projectRoot: root,
      result: {
        type: "success",
        typescript: {},
        dependencies: { "src/main.ts": ["plugin.json"] },
        graph,
      },
      tsconfig: path.join(root, "tsconfig.json"),
    };
    return captureExternalInputSnapshot(cached, [input], witness);
  };

  ledger.row("the file its reader saw", () => {
    const captured = capture(dependency, new Map([[dependency, seen]]));
    assert.equal(captured.complete, true);
    assert.equal(captured.dependenciesProven, true);
    assert.deepEqual(captured.dependencies, [dependency]);
    assert.deepEqual(Object.values(captured.hashes), [digest]);
    assert.deepEqual(captured.failures.entries, []);
  });
  const moved: [string, Partial<TtscExternalDependencyWitness>][] = [
    ["was written while it was read", { stable: false }],
    ["has another content", { hash: "0".repeat(64) }],
    ["has another target", { realpath: candidate }],
    ["has another metadata", { signature: "another" }],
  ];
  for (const [title, part] of moved)
    ledger.row(`a file that ${title}`, () => {
      const captured = capture(
        dependency,
        new Map([[dependency, { ...seen, ...part }]]),
      );
      assert.equal(captured.complete, false);
      assert.equal(captured.dependenciesProven, false);
      assert.deepEqual(captured.failures.entries, [
        { domain: "external", kind: "dependency-changed", path: dependency },
      ]);
    });
  ledger.row("a file that no reader reported", () => {
    const captured = capture(dependency, new Map());
    assert.equal(captured.dependenciesProven, false);
    assert.deepEqual(captured.failures.entries, [
      { domain: "external", kind: "dependency-unwitnessed", path: dependency },
    ]);
  });
  ledger.row("a candidate with a broken observation", () => {
    const captured = capture(candidate, undefined, {
      edges: {},
      globals: [],
      configs: [],
      candidates: { "src/main.ts": ["absent.d.ts"] },
      inputObservations: { "absent.d.ts": {} },
    });
    assert.equal(captured.complete, false);
    assert.equal(captured.dependenciesProven, true);
    assert.deepEqual(captured.hashes, {});
    assert.deepEqual(captured.failures.entries, [
      {
        domain: "external",
        kind: "graph-proof-conflict",
        detail: "malformed-observation",
        path: candidate,
      },
    ]);
  });
  ledger.throwIfFailed("a plugin dependency was admitted wrongly");
}
