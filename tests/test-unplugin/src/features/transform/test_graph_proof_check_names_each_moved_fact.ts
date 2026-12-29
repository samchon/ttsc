import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { compilerGraphInputProofFailures } from "../../../../../packages/unplugin/src/core/transform/validation/compilerGraphInputProofFailures";
import { PERMISSIVE_PROJECT_MEMBERSHIP_POLICY } from "../../../../../packages/unplugin/src/core/tsconfig/PERMISSIVE_PROJECT_MEMBERSHIP_POLICY";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a compiler graph is admitted only while every file it names shows
 * the content and the target that the compiler recorded.
 *
 * The check runs once, after the compile. A name that passes without its proof
 * makes the output of an older program the output of this one.
 *
 * 1. Record the proof of a module and its declaration, and require no failure.
 * 2. Contradict, withhold or move one proof and compare the named failure.
 * 3. Name a candidate that the compiler only looked for and require no failure.
 *
 * @evidence contracts/testing.md#behavioral-verification compilerGraphInputProofFailures checks authored graphs against real files.
 * @evidence contracts/testing.md#independent-expectations The authored difference decides each failure. Two contents for one file cannot both be true.
 * @evidence contracts/testing.md#distinguishing-cases The first graph passes, and every other one differs from it in the proof of one file. The absent candidate differs from the missing proof only in being a candidate.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. The graphs are authored and no compiler starts.
 */
export function test_graph_proof_check_names_each_moved_fact(): void {
  const ledger = new TestFailureLedger();
  const files = {
    "src/main.ts": 'import "../lib";\n',
    "lib.d.ts": "export {};\n",
  };
  const root = TestProject.physicalPath(TestProject.createProject(files));
  const declaration = path.join(root, "lib.d.ts");
  const hashes: Record<string, string> = Object.fromEntries(
    Object.entries(files).map(([name, text]) => [
      name,
      createHash("sha256").update(text).digest("hex"),
    ]),
  );
  const realpaths: Record<string, string> = Object.fromEntries(
    Object.keys(files).map((name) => [name, path.join(root, name)]),
  );
  const { "lib.d.ts": _hash, ...hashesOfMain } = hashes;
  const other = "0".repeat(64);
  const rows: {
    title: string;
    graph: Partial<ITtscCompilerTransformation.IReferenceGraph>;
    expected: { kind: string; detail?: string }[];
  }[] = [
    { title: "every proof holds", graph: {}, expected: [] },
    {
      title: "an absent candidate has no proof",
      graph: { candidates: { "src/main.ts": ["absent.d.ts"] } },
      expected: [],
    },
    {
      title: "no proof and no reason",
      graph: { inputHashes: hashesOfMain },
      expected: [{ kind: "proof-missing" }],
    },
    {
      title: "no proof and a reason",
      graph: {
        inputHashes: hashesOfMain,
        inputProofFailures: { "lib.d.ts": "read-refused" },
      },
      expected: [{ kind: "proof-missing", detail: "read-refused" }],
    },
    {
      title: "a proof beside the reason why there is none",
      graph: { inputProofFailures: { "lib.d.ts": "read-refused" } },
      expected: [{ kind: "proof-conflict", detail: "read-refused" }],
    },
    {
      title: "two spellings with two contents",
      graph: {
        inputHashes: { ...hashes, "./lib.d.ts": other },
        inputRealpaths: { ...realpaths, "./lib.d.ts": declaration },
      },
      expected: [{ kind: "proof-conflict" }],
    },
    {
      title: "another content",
      graph: { inputHashes: { ...hashes, "lib.d.ts": other } },
      expected: [{ kind: "content-changed" }],
    },
    {
      title: "another target",
      graph: {
        inputRealpaths: {
          ...realpaths,
          "lib.d.ts": path.join(root, "src", "main.ts"),
        },
      },
      expected: [{ kind: "realpath-changed" }],
    },
  ];
  for (const { title, graph, expected } of rows)
    ledger.row(title, () => {
      const cached: TtscCachedProjectTransform = {
        authority: GenerationAuthority.INCOMPLETE,
        inputHashes: {},
        membershipPolicy: PERMISSIVE_PROJECT_MEMBERSHIP_POLICY,
        projectRoot: root,
        result: {
          type: "success",
          typescript: {},
          graph: {
            edges: { "src/main.ts": ["lib.d.ts"] },
            globals: [],
            configs: [],
            inputHashes: hashes,
            inputRealpaths: realpaths,
            ...graph,
          },
        },
        tsconfig: path.join(root, "tsconfig.json"),
      };
      assert.deepEqual(
        compilerGraphInputProofFailures(cached).entries.map((failure) => ({
          domain: failure.domain,
          kind: failure.kind,
          path: failure.path,
          detail: failure.detail,
        })),
        expected.map(({ kind, detail }) => ({
          domain: "graph",
          kind,
          path: declaration,
          detail,
        })),
      );
    });
  ledger.throwIfFailed("a graph proof was judged wrongly");
}
