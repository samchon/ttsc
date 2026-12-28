import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { isProjectWalkPath } from "../../../../../packages/unplugin/src/core/transform/project/isProjectWalkPath";
import { mergeMembershipPolicyOverlay } from "../../../../../packages/unplugin/src/core/tsconfig/mergeMembershipPolicyOverlay";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the walk and `isProjectWalkPath` give the same answer.
 *
 * `selectExternalInputPaths` uses that predicate as the only test for "the walk
 * already covers this", and records everything else as an out-of-walk input. If
 * the walk became configuration-aware while the predicate stayed permissive, a
 * graph input the compiler read would land in neither snapshot, which is silent
 * staleness on a pass-based host and a whole-project recompile per delivery on
 * a persistent one. The check targets the predicate directly, because the
 * disagreement is between two functions.
 *
 * 1. Plant a file in an inherited output directory, in a replacing one, in
 *    `node_modules` and beside the sources, and one the program cannot admit.
 * 2. Ask the predicate and the walk about each under the inherited policy, under
 *    an overlay that replaces the output directories, beside an explicit
 *    `exclude`, and with scripts refused and admitted.
 * 3. Assert both give the literal answer, and the hash of every walked file.
 *
 * @evidence contracts/testing.md#behavioral-verification The policy reader, its overlay, the predicate and the snapshot run over one real project.
 * @evidence contracts/testing.md#independent-expectations A literal set of files states each answer, so two functions that err alike still fail. Node hashes the bytes apart from the product.
 * @evidence contracts/testing.md#distinguishing-cases Inherited against replaced output directories, scripts refused against admitted, and a dependency against a source. Every asked file exists, since the predicate refuses an absent one before it reads the policy.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler runs.
 */
export async function test_transformttsc_the_walk_predicate_matches_the_walk(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-walk-agree-"));
  const text = "export const planted = 1;\n";
  const planted = [
    "adapter/build/helper.ts",
    "adapter/types/helper.ts",
    "node_modules/dep/index.ts",
    "src/bundle.js",
    "src/inherited-declarations/helper.ts",
    "src/inherited-output/helper.ts",
    "src/main.ts",
  ];
  TestProject.writeFiles(root, {
    ...Object.fromEntries(planted.map((file) => [file, text])),
    "config/tsconfig.base.json": JSON.stringify({
      compilerOptions: {
        declarationDir: "..\\src\\inherited-declarations",
        outDir: "..\\src\\inherited-output",
      },
    }),
    "tsconfig.json": JSON.stringify({
      extends: ".\\config\\tsconfig.base.json",
    }),
    "tsconfig.explicit.json": JSON.stringify({
      compilerOptions: { outDir: "src\\inherited-output" },
      exclude: ["src\\inherited-output\\**"],
    }),
    "tsconfig.sources.json": JSON.stringify({
      compilerOptions: { allowJs: false },
      include: ["src"],
    }),
    "tsconfig.scripts.json": JSON.stringify({
      compilerOptions: { allowJs: true },
      include: ["src"],
    }),
  });
  const inherited = readProjectMembershipPolicy(
    path.join(root, "tsconfig.json"),
  );
  const ledger = new TestFailureLedger();
  for (const [name, policy, expected] of [
    [
      "the inherited output directories",
      inherited,
      ["adapter/build/helper.ts", "adapter/types/helper.ts", "src/main.ts"],
    ],
    [
      "replaced output directories",
      mergeMembershipPolicyOverlay(
        inherited,
        { declarationDir: "types", outDir: "build" },
        path.join(root, "adapter"),
      ),
      [
        "src/inherited-declarations/helper.ts",
        "src/inherited-output/helper.ts",
        "src/main.ts",
      ],
    ],
    [
      "an explicit list beside a replaced output directory",
      mergeMembershipPolicyOverlay(
        readProjectMembershipPolicy(path.join(root, "tsconfig.explicit.json")),
        { outDir: "build" },
        path.join(root, "adapter"),
      ),
      [
        "adapter/build/helper.ts",
        "adapter/types/helper.ts",
        "src/inherited-declarations/helper.ts",
        "src/main.ts",
      ],
    ],
    [
      "refused scripts",
      readProjectMembershipPolicy(path.join(root, "tsconfig.sources.json")),
      [
        "src/inherited-declarations/helper.ts",
        "src/inherited-output/helper.ts",
        "src/main.ts",
      ],
    ],
    [
      "admitted scripts",
      readProjectMembershipPolicy(path.join(root, "tsconfig.scripts.json")),
      [
        "src/bundle.js",
        "src/inherited-declarations/helper.ts",
        "src/inherited-output/helper.ts",
        "src/main.ts",
      ],
    ],
  ] as const) {
    ledger.row(`${name}: the predicate`, () =>
      assert.deepEqual(
        planted.filter((file) =>
          isProjectWalkPath(
            root,
            path.join(root, ...file.split("/")),
            undefined,
            undefined,
            policy,
          ),
        ),
        expected,
      ),
    );
    ledger.row(`${name}: the walk`, () => {
      const { hashes } = collectProjectInputSnapshot(
        root,
        createHostPathIdentityContext(),
        DEFAULT_FILESYSTEM_OPERATIONS,
        undefined,
        { policy },
      );
      const digest = createHash("sha256")
        .update(fs.readFileSync(path.join(root, "src", "main.ts")))
        .digest("hex");
      assert.deepEqual(
        planted.flatMap((file) =>
          file in hashes ? [[file, hashes[file]]] : [],
        ),
        expected.map((file) => [file, digest]),
      );
    });
  }
  ledger.throwIfFailed("the walk and its predicate");
}
