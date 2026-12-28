import assert from "node:assert/strict";
import path from "node:path";

import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies a `jsconfig.json` project is listed with its JavaScript before the
 * first compile, so that one compile answers its first request.
 *
 * The compiler allows JavaScript in each config of that name. A listing that
 * left it out was taken under another rule than the compiler reported, and the
 * whole project compiled again.
 *
 * 1. Read the option alone, declared, and through both directions of `extends`.
 * 2. Request a module of a `jsconfig.json` project whose compiler reports the
 *    JavaScript suffixes, and count its compiles.
 * 3. Request the JavaScript file and the other module without a compile.
 *
 * @evidence contracts/testing.md#behavioral-verification The policy is read from real files, and transformTtsc runs whole over a real project. The supplied compiler records each request.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go starts the options of a config by its name and merges bases into them; each answer is derived from that by hand. The reported suffixes are the ones it supports with JavaScript and JSON.
 * @evidence contracts/testing.md#distinguishing-cases A missing, false and null option stand apart, null once alone and once over a base. The name counts in a base and over one, and a longer name does not count.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. Each row owns a temporary project, and no process, watch or compiler starts.
 */
export async function test_a_jsconfig_project_compiles_once_on_a_cold_start(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const [expected, ...chain] of [
    [true, ["jsconfig.json", {}]],
    [true, ["jsconfig.json", { checkJs: false }]],
    [false, ["jsconfig.json", { allowJs: false }]],
    [true, ["jsconfig.json", { allowJs: null }]],
    [false, ["base.json", {}], ["jsconfig.json", { allowJs: null }]],
    [true, ["base.json", { allowJs: false }], ["jsconfig.json", {}]],
    [true, ["jsconfig.json", {}], ["tsconfig.json", {}]],
    [false, ["jsconfig.json", {}], ["tsconfig.json", { allowJs: false }]],
    [false, ["jsconfig.json", { allowJs: null }], ["tsconfig.json", {}]],
    [false, ["jsconfig.base.json", {}]],
    [false, ["tsconfig.json", {}]],
  ] as [boolean, ...[string, object][]][])
    ledger.row(JSON.stringify(chain), () =>
      assert.equal(allowsJavaScript(chain), expected),
    );
  await ledger.rowAsync("a cold start", assertColdStart);
  ledger.throwIfFailed("a jsconfig.json was read without its default");
}

/** Write a chain, each config extending the one before it, and read the last. */
function allowsJavaScript(chain: [string, object][]): boolean {
  const root = TestProject.tmpdir("ttsc-unplugin-jsconfig-");
  TestProject.writeFiles(
    root,
    Object.fromEntries(
      chain.map(([name, compilerOptions], index) => [
        name,
        JSON.stringify({
          compilerOptions,
          ...(index === 0 ? {} : { extends: `./${chain[index - 1]![0]}` }),
        }),
      ]),
    ),
  );
  return readProjectMembershipPolicy(
    path.join(root, chain.at(-1)![0]),
  ).inputExtensions.includes(".js");
}

async function assertColdStart(): Promise<void> {
  const project = createSuppliedCompilerProject({}, "jsconfig.json");
  project.write("c.js", "export const c = 1;\n");
  project.answer = async () => {
    const result = project.compiled();
    return {
      ...result,
      graph: {
        ...result.graph!,
        membership: {
          declarationDir: null,
          inputExtensions: [
            ".cjs",
            ".cts",
            ".js",
            ".json",
            ".jsx",
            ".mjs",
            ".mts",
            ".ts",
            ".tsx",
          ],
          outDir: null,
        },
      },
    };
  };
  try {
    assert.equal(
      await project.request("a.ts"),
      `/* compiled */ ${project.read("a.ts")}`,
    );
    assert.equal(project.asked().length, 1, "a cold start compiles once");
    for (const name of ["c.js", "b.ts"]) {
      await project.request(name);
      assert.equal(project.asked().length, 0, name);
    }
  } finally {
    project.release();
  }
}
