import assert from "node:assert/strict";

import type { ITtscProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/ITtscProjectMembershipPolicy";
import { containsProjectRootFile } from "../../../../../packages/unplugin/src/core/tsconfig/containsProjectRootFile";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a project's root files are what `include` matches without what
 * `exclude` names, and every `files` entry, under the path grammar of the view
 * that asks.
 *
 * The choice of a referenced project and the judgment of a module without an
 * output share this answer. A pattern kept from another grammar would let an
 * excluded file into the project.
 *
 * 1. Ask one policy for an included, a foreign, an excluded and a listed file, by
 *    a folder and by a wildcard, under both grammars.
 * 2. Ask one policy under the Windows grammar, under the POSIX grammar and under
 *    the first one again.
 * 3. Name the files by the physical spelling of the project's root, and ask a
 *    policy whose config could not be read.
 *
 * @evidence contracts/testing.md#behavioral-verification The product function answers for literal policies and paths.
 * @evidence contracts/testing.md#independent-expectations Each verdict follows from TypeScript's rule: `exclude` filters what `include` matched and never a `files` entry.
 * @evidence contracts/testing.md#distinguishing-cases Each excluded file has a sibling that `files` lists. The same policy meets both grammars, and the foreign one differs from every host's own spelling.
 * @evidence contracts/testing.md#execution-ownership One pure in-process unit. The policies state their case rule, so no volume is probed.
 */
export function test_project_root_files_join_include_exclude_and_files(): void {
  const ledger = new TestFailureLedger();
  for (const [platform, root, separator] of [
    ["win32", "C:\\project", "\\"],
    ["linux", "/project", "/"],
  ] as const) {
    const at = (file: string): string =>
      [root, ...file.split("/")].join(separator);
    const policy = createPolicy(at);
    for (const [file, expected] of [
      ["src/a.ts", true],
      ["other/a.ts", false],
      ["src/gen/a.ts", false],
      ["src/gen/kept.ts", true],
      ["src/a.spec.ts", false],
      ["src/deep/a.spec.ts", false],
      ["src/kept.spec.ts", true],
    ] as const)
      ledger.row(`${platform}: ${file}`, () =>
        assert.equal(
          containsProjectRootFile(at(file), policy, platform),
          expected,
        ),
      );
  }

  const windows = (root: string) => (file: string) =>
    [root, ...file.split("/")].join("\\");
  const wildcards = [
    ["src/a.ts", true],
    ["src/a.spec.ts", false],
    ["src/kept.spec.ts", true],
  ] as const;
  const shared = createPolicy(windows("C:\\project"));
  for (const platform of ["win32", "linux", "win32"] as const)
    for (const [file, expected] of wildcards)
      ledger.row(`one policy under ${platform}: ${file}`, () =>
        assert.equal(
          containsProjectRootFile(
            windows("C:\\project")(file),
            shared,
            platform,
          ),
          expected,
        ),
      );

  const linked = createPolicy(windows("C:\\link"), {
    path: "C:\\link",
    realpath: "C:\\project",
  });
  for (const [file, expected] of wildcards)
    ledger.row(`by the physical root: ${file}`, () =>
      assert.equal(
        containsProjectRootFile(windows("C:\\project")(file), linked, "win32"),
        expected,
      ),
    );

  ledger.row("a config that could not be read admits every file", () =>
    assert.equal(
      containsProjectRootFile(
        "/project/src/a.spec.ts",
        {
          excludedDirectories: [],
          inputExtensions: [".ts"],
          sources: [],
          useCaseSensitiveFileNames: true,
        },
        "linux",
      ),
      true,
    ),
  );
  ledger.throwIfFailed("a root file was judged by a part of the config");
}

/** `src` without `gen` and the specs, except the two files listed by name. */
function createPolicy(
  at: (file: string) => string,
  root?: { path: string; realpath: string },
): ITtscProjectMembershipPolicy {
  return {
    excludedDirectories: [at("src/gen")],
    inputExtensions: [".ts"],
    rootFileSpecs: {
      exclude: [at("src/**/*.spec.ts")],
      files: [at("src/gen/kept.ts"), at("src/kept.spec.ts")],
      include: [at("src")],
      ...(root === undefined ? {} : { root }),
    },
    sources: [],
    useCaseSensitiveFileNames: true,
  };
}
