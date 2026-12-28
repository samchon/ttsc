import assert from "node:assert/strict";
import path from "node:path";

import { mergeMembershipPolicyOverlay } from "../../../../../packages/unplugin/src/core/tsconfig/mergeMembershipPolicyOverlay";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a policy excludes the output directories that finally apply, whether
 * a base config, the config itself or an inline option names them.
 *
 * An old directory that stays excluded hides sources from the cache. A new one
 * that is missed makes each build's own output an edit.
 *
 * 1. Inherit both directories, and replace them by names, empty texts, `null` and
 *    `${configDir}` paths, in a child config and inline.
 * 2. Write an explicit `exclude`, with entries and empty, beside an output
 *    directory.
 * 3. Overlay a policy that does not say where its exclusions came from.
 *
 * @evidence contracts/testing.md#behavioral-verification readProjectMembershipPolicy and mergeMembershipPolicyOverlay run over real configs, and complete lists are compared.
 * @evidence contracts/testing.md#independent-expectations TypeScript anchors a path at the config that holds it, reads `${configDir}` as the directory of the leaf, lets `null` clear an option, and drops its implicit exclusions beside an explicit list.
 * @evidence contracts/testing.md#distinguishing-cases A child config against an inline option for each kind of value, an explicit list against an implicit one, and an exclusion equal to the old output directory.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over configs in a temporary folder. No compiler runs.
 */
export function test_a_policy_excludes_the_effective_output_directories(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-policy-"));
  const owner = path.join(root, "adapter");
  const at = (...names: string[]): string => path.join(root, ...names);
  const base = "./config/base.json";
  TestProject.writeFiles(root, {
    "config/base.json": JSON.stringify({
      compilerOptions: {
        declarationDir: "..\\src\\old-types",
        outDir: "..\\src\\old-output",
      },
    }),
    "config/template.json": JSON.stringify({
      compilerOptions: {
        declarationDir: "${configDir}\\types",
        outDir: "${configDir}\\output",
      },
      exclude: ["${configDir}\\excluded"],
    }),
    "inherited.json": JSON.stringify({ extends: base }),
    "empty.json": JSON.stringify({
      compilerOptions: { declarationDir: "", outDir: "" },
      extends: base,
    }),
    "null.json": JSON.stringify({
      compilerOptions: { declarationDir: null, outDir: null },
      extends: base,
    }),
    "template.json": JSON.stringify({ extends: "./config/template.json" }),
    "explicit.json": JSON.stringify({
      compilerOptions: { outDir: "src\\kept" },
      exclude: ["src\\kept\\**"],
    }),
    "empty-exclude.json": JSON.stringify({
      compilerOptions: { outDir: "src\\output" },
      exclude: [],
    }),
  });
  const read = (name: string) => readProjectMembershipPolicy(at(name));
  const overlay = (options: Record<string, unknown>) =>
    mergeMembershipPolicyOverlay(read("inherited.json"), options, owner);
  const ledger = new TestFailureLedger();
  for (const [name, policy, declarationDir, outDir] of [
    [
      "inherited",
      () => read("inherited.json"),
      at("src", "old-types"),
      at("src", "old-output"),
    ],
    [
      "no inline option",
      () => overlay({}),
      at("src", "old-types"),
      at("src", "old-output"),
    ],
    [
      "inline names",
      () => overlay({ declarationDir: "types", outDir: "build" }),
      path.join(owner, "types"),
      path.join(owner, "build"),
    ],
    ["empty texts in a child", () => read("empty.json"), root, root],
    [
      "inline empty texts",
      () => overlay({ declarationDir: "", outDir: "" }),
      owner,
      owner,
    ],
    [
      "inline ${configDir}",
      () =>
        overlay({
          declarationDir: "${configDir}\\types",
          outDir: "${configDir}\\output",
        }),
      path.join(owner, "types"),
      path.join(owner, "output"),
    ],
    ["null in a child", () => read("null.json"), undefined, undefined],
    [
      "inline null",
      () => overlay({ declarationDir: null, outDir: null }),
      undefined,
      undefined,
    ],
  ] as [
    string,
    () => ReturnType<typeof read>,
    string | undefined,
    string | undefined,
  ][])
    ledger.row(name, () => {
      const { directoryExclusionOrigins, excludedDirectories } = policy();
      assert.deepEqual(
        [
          directoryExclusionOrigins?.declarationDir,
          directoryExclusionOrigins?.outDir,
        ],
        [declarationDir, outDir],
      );
      assert.deepEqual(
        [...new Set(excludedDirectories)].sort(),
        [
          ...new Set(
            [declarationDir, outDir].filter((entry) => entry !== undefined),
          ),
        ].sort(),
      );
    });
  ledger.row("${configDir} in a base", () => {
    const { directoryExclusionOrigins, excludedDirectories } =
      read("template.json");
    assert.equal(directoryExclusionOrigins?.outDir, at("output"));
    assert.equal(directoryExclusionOrigins?.declarationDir, at("types"));
    assert.deepEqual(excludedDirectories, [at("excluded")]);
  });
  ledger.row("an explicit list beside a replaced directory", () => {
    const policy = mergeMembershipPolicyOverlay(
      read("explicit.json"),
      { outDir: "build" },
      owner,
    );
    assert.deepEqual(policy.excludedDirectories, [at("src", "kept")]);
  });
  ledger.row("an empty explicit list", () =>
    assert.deepEqual(read("empty-exclude.json").excludedDirectories, []),
  );
  ledger.row("admitted extensions", () =>
    assert.deepEqual(
      overlay({ declarationDir: "types", outDir: "build" }).inputExtensions,
      read("inherited.json").inputExtensions,
      "an output directory admits no other kind of file",
    ),
  );
  ledger.row("a policy without origins", () => {
    const { inputExtensions, sources } = read("inherited.json");
    const kept = at("kept-exclusion");
    const policy = mergeMembershipPolicyOverlay(
      { excludedDirectories: [kept], inputExtensions, sources },
      { outDir: "build" },
      owner,
    );
    assert.ok(policy.excludedDirectories.includes(kept));
  });
  ledger.throwIfFailed("the excluded output directories");
}
