import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { collectProjectInputHashSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputHashSnapshot";
import { isProjectWalkPath } from "../../../../../packages/unplugin/src/core/transform/project/isProjectWalkPath";
import type { ITtscProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/ITtscProjectMembershipPolicy";
import { mergeMembershipPolicyOverlay } from "../../../../../packages/unplugin/src/core/tsconfig/mergeMembershipPolicyOverlay";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies `include` and `files` of a config select the same sources for the
 * walk of a project as for the question whether one path belongs to it.
 *
 * A watch asks for a path before the file exists, and the walk finds it later.
 * A source that the two judge differently is watched without being compiled, or
 * compiled without being watched.
 *
 * 1. Walk one tree under nine configs, and ask for each of its files.
 * 2. Inherit an `include`, and declare one in its place.
 * 3. Read the config through a link to the project, and add a source.
 * 4. Select names with a line separator and with two forms of one letter.
 *
 * @evidence contracts/testing.md#behavioral-verification The policy is read from real configs, and the walk and the question run over real files and a link to their folder.
 * @evidence contracts/testing.md#independent-expectations Each config stands beside the literal names that TypeScript selects for it. The two forms of sigma are one letter only where case does not count.
 * @evidence contracts/testing.md#distinguishing-cases A glob, a path through the parent, a folder, `files` alone, a hidden name, no name, a trailing `**`, brackets and `configDir`, an inherited against a declared list, and both case policies on every host.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary files. No compiler runs. The links and the case policy are set by the test, so each system runs every row.
 */
export async function test_transformttsc_root_file_policy_resolves_discovery_specs(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-root-file-policy-");
  const physicalRoot = fs.realpathSync.native(root);
  const config = path.join(root, "tsconfig.json");
  const source = "export const value = 1;\n";
  const files = [
    "src/main.ts",
    "src/other.ts",
    "src/nested/deep.ts",
    "src/artifact.ts/nested.ts",
    "src/.hidden.ts",
    "test/a.ts",
    "scratch/a.ts",
    "src/a[1].ts",
  ];
  const flat = ["src/a[1].ts", "src/main.ts", "src/other.ts"];
  TestProject.writeFiles(
    root,
    Object.fromEntries(files.map((file) => [file, source])),
  );
  const declare = (specs: object): void =>
    fs.writeFileSync(config, JSON.stringify(specs));
  const walk = (
    walkRoot: string,
    policy: ITtscProjectMembershipPolicy,
  ): string[] => {
    const snapshot = collectProjectInputHashSnapshot(
      walkRoot,
      undefined,
      undefined,
      policy,
    );
    assert.equal(snapshot.complete, true);
    return Object.keys(snapshot.hashes).sort();
  };
  const belongs = (
    walkRoot: string,
    file: string,
    policy: ITtscProjectMembershipPolicy,
  ): boolean =>
    isProjectWalkPath(
      walkRoot,
      path.join(walkRoot, file),
      undefined,
      undefined,
      policy,
    );

  const ledger = new TestFailureLedger();
  const scenarios: [specs: object, expected: string[]][] = [
    [{ include: ["src/*.ts"] }, flat],
    [{ include: ["../*/src/*.ts"] }, flat],
    [
      { include: ["src"] },
      files.filter((file) => file.startsWith("src/") && !file.includes("/.")),
    ],
    [{ files: ["src/main.ts"] }, ["src/main.ts"]],
    [
      { files: ["src/.hidden.ts"], include: ["test/?.ts"] },
      ["src/.hidden.ts", "test/a.ts"],
    ],
    [{ include: [] }, []],
    [{ include: ["src/**"] }, []],
    [{ include: ["src/a[1].ts"] }, ["src/a[1].ts"]],
    [{ include: ["${configDir}\\src\\nested\\*.ts"] }, ["src/nested/deep.ts"]],
  ];
  for (const [specs, expected] of scenarios)
    for (const walkRoot of new Set([root, physicalRoot]))
      ledger.row(`${JSON.stringify(specs)} below ${walkRoot}`, () => {
        declare(specs);
        const policy = mergeMembershipPolicyOverlay(
          readProjectMembershipPolicy(config),
          { allowJs: true },
          root,
        );
        assert.deepEqual(walk(walkRoot, policy), [...expected].sort());
        assert.deepEqual(
          files.filter((file) => belongs(walkRoot, file, policy)),
          files.filter((file) => expected.includes(file)),
          "each path alone",
        );
      });

  const base = path.join(root, "config", "base.json");
  TestProject.writeFiles(root, {
    "config/base.json": JSON.stringify({ include: ["../src/*.ts"] }),
  });
  ledger.row("an inherited include", () => {
    declare({ extends: "./config/base.json" });
    const policy = readProjectMembershipPolicy(config);
    assert.ok(policy.sources.some((file) => path.resolve(file) === base));
    assert.deepEqual(walk(root, policy), flat);
  });
  ledger.row("an include in place of the inherited one", () => {
    declare({ extends: "./config/base.json", include: ["test/*.ts"] });
    assert.deepEqual(walk(root, readProjectMembershipPolicy(config)), [
      "test/a.ts",
    ]);
  });

  // The same project opened through a link must find the same sources.
  const alias = path.join(TestProject.tmpdir("ttsc-root-file-alias-"), "link");
  fs.symlinkSync(
    root,
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  for (const include of ["src/*.ts", "${configDir}/src/*.ts", "../*/src/*.ts"])
    // The spellings a policy read through the link knows: the link itself and
    // the physical directory. The temporary directory's own spelling is a
    // third one on macOS, `/var/…` against `/private/var/…`, which no policy
    // read elsewhere can name.
    for (const walkRoot of new Set([alias, physicalRoot]))
      ledger.row(`${include} through a link, below ${walkRoot}`, () => {
        declare({ include: [include] });
        const policy = readProjectMembershipPolicy(
          path.join(alias, "tsconfig.json"),
        );
        assert.deepEqual(walk(walkRoot, policy), flat);
        assert.equal(belongs(walkRoot, "src/main.ts", policy), true);
        const added = path.join(root, "src", "added.ts");
        fs.writeFileSync(added, "export const added = 1;\n");
        try {
          assert.deepEqual(
            walk(walkRoot, policy),
            [...flat, "src/added.ts"].sort(),
          );
        } finally {
          fs.unlinkSync(added);
        }
      });

  // Windows rejects LF in file names, but Unicode line separators are valid
  // there too. TypeScript wildcards consume every character except '/'.
  const special = process.platform === "win32" ? "\u2028" : "\n";
  const separated = `line${special}break/${special}.ts`;
  TestProject.writeFiles(root, { [separated]: source });
  ledger.row("a wildcard over a line separator", () => {
    declare({ include: ["line*break/?.ts"] });
    assert.deepEqual(walk(root, readProjectMembershipPolicy(config)), [
      separated,
    ]);
  });

  // Native case-insensitive glob matching uses Unicode simple folding, which
  // equates sigma/final sigma even though their lowercase forms differ.
  TestProject.writeFiles(root, {
    "unicode/\u03c3.ts": "export {};\n",
    "unicode/\u03c4.ts": "export {};\n",
  });
  for (const include of ["unicode/\u03c2.ts", "unicode/\u03c2*.ts"])
    for (const useCaseSensitiveFileNames of [true, false])
      ledger.row(
        `${include}, case ${useCaseSensitiveFileNames ? "counts" : "is folded"}`,
        () => {
          declare({ include: [include] });
          assert.deepEqual(
            walk(root, {
              ...readProjectMembershipPolicy(config),
              useCaseSensitiveFileNames,
            }),
            useCaseSensitiveFileNames ? [] : ["unicode/\u03c3.ts"],
          );
        },
      );
  ledger.throwIfFailed("the sources that a config selects");
}
