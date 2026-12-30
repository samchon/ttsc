import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { envelopeGraphIndexes } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeGraphIndexes";
import { compilerGraphInputProofFailures } from "../../../../../packages/unplugin/src/core/transform/validation/compilerGraphInputProofFailures";
import { evidencedWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/evidencedWatchInput";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies each name of one file keeps its own proof, although both lead to the
 * same bytes.
 *
 * A link can be pointed elsewhere. If the compiler could not prove what it read
 * through the link, the proof of the target says nothing about that name.
 *
 * 1. Record a file by its own name and through a linked folder, both proven.
 * 2. Record the same with a failed proof for the linked name.
 *
 * @evidence contracts/testing.md#behavioral-verification The index, the validator and the evidence for a host are asked for both names of one real file.
 * @evidence contracts/testing.md#independent-expectations Node shows that both names have one address and one content, so only the recorded failure can tell them apart.
 * @evidence contracts/testing.md#distinguishing-cases A proven against an unproven alias, beside a target that is proven in both.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project with a directory link, which every system lets a user make.
 */
export function test_an_alias_borrows_no_proof_from_its_target(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "src/main.ts": "export {};\n",
      "node_modules/dep0/index.ts": "export const candidate = 1;\n",
      "tsconfig.json": "{}\n",
    }),
  );
  const main = path.join(root, "src", "main.ts");
  const target = path.join(root, "node_modules", "dep0", "index.ts");
  const folder = path.join(root, "linked");
  const alias = path.join(folder, "index.ts");
  fs.symlinkSync(
    path.dirname(target),
    folder,
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.equal(fs.realpathSync.native(alias), target);
  const digest = (file: string): string =>
    createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  assert.equal(digest(alias), digest(target));

  const ledger = new TestFailureLedger();
  for (const [name, proven, expected] of [
    ["a proven alias", true, []],
    [
      "an alias without a proof",
      false,
      [
        {
          domain: "graph",
          kind: "proof-missing",
          detail: "content-unavailable",
          path: alias,
        },
      ],
    ],
  ] as const)
    ledger.row(name, () => {
      const result: ITtscCompilerTransformation.ISuccess = {
        type: "success",
        typescript: { "src/main.ts": "export {};\n" },
        graph: {
          edges: { "src/main.ts": [] },
          globals: [],
          configs: [],
          candidates: { "src/main.ts": [target, alias] },
          inputHashes: {
            "src/main.ts": digest(main),
            [target]: digest(target),
            ...(proven ? { [alias]: digest(target) } : {}),
          },
          inputRealpaths: {
            "src/main.ts": main,
            [target]: target,
            ...(proven ? { [alias]: target } : {}),
          },
          ...(proven
            ? {}
            : { inputProofFailures: { [alias]: "content-unavailable" } }),
        },
      };
      const tsconfig = path.join(root, "tsconfig.json");
      const cached: TtscCachedProjectTransform = {
        authority: GenerationAuthority.INCOMPLETE,
        inputHashes: {},
        membershipPolicy: readProjectMembershipPolicy(tsconfig),
        projectRoot: root,
        result,
        tsconfig,
      };
      const state = envelopeDerivation(cached);
      const { inputProofs } = envelopeGraphIndexes(state, cached);
      assert.equal(inputProofs.has(target), true, "the target keeps its own");
      assert.equal(inputProofs.has(alias), proven);
      const failures = compilerGraphInputProofFailures(cached);
      assert.deepEqual(failures.entries, expected);
      assert.equal(failures.omitted, 0);
      for (const file of [target, alias])
        assert.equal(
          evidencedWatchInput(cached, state, file, (input) => input).file,
          file,
          "a host is told the name that was read",
        );
    });
  ledger.throwIfFailed("the proofs of two names of one file");
}
