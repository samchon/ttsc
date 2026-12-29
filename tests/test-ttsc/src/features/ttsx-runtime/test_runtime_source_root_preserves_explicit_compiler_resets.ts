import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { prepareExecution } from "../../../../../packages/ttsc/src/launcher/internal/prepareExecution";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a run builds against the source root that the forwarded options
 * leave in force, because `ttsx` finds each output by its path below that
 * root.
 *
 * A forwarded reset must not bring back the root of the config. Only options
 * that the compiler refuses to show keep it, until the build itself fails.
 *
 * 1. Prepare a run for configs and flags that select, reset, replace or omit the
 *    root, and read the first root its build hands to the compiler.
 * 2. Name the flags in a response file, and let the compiler show options without
 *    a root or refuse to show any.
 * 3. Require the bytes of the config to be the authored ones.
 *
 * @evidence contracts/testing.md#behavioral-verification The production preparation reads the config, asks for the options and starts its build. The case records the arguments of that build, whose first root is the selected one, and ends it there.
 * @evidence contracts/testing.md#independent-expectations Each root is a directory that the case wrote or the volume it lies on. The compiler resolves a root against the project, a reset leaves no declared root, and a composite project keeps its own directory.
 * @evidence contracts/testing.md#distinguishing-cases A declared root alone, under a reset, under another root and under a second spelling of itself; none declared, with and without composite; and one response file whose options the compiler shows without a root or refuses to show.
 * @evidence contracts/testing.md#execution-ownership In-process over one temporary project. The case answers every command, and no compiler starts.
 */
export function test_runtime_source_root_preserves_explicit_compiler_resets(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-runtime-root-reset-"),
  );
  const at = (name: string): string => path.join(root, name);
  const config = (compilerOptions: object): string =>
    JSON.stringify({ compilerOptions, files: ["src/main.ts"] });
  const configs = {
    "declared.json": config({ rootDir: "src" }),
    "absent.json": config({}),
    "composite.json": config({ composite: true }),
  };
  TestProject.writeFiles(root, {
    ...configs,
    compiler: "",
    "other/keep.txt": "",
    "reset.rsp": "--rootDir null",
    "src/main.ts": "export const value = 1;\n",
  });
  const volume = path.parse(root).root;

  /** The root of the build, whose compiler shows `shown` for a response file. */
  const rootOf = (
    project: keyof typeof configs,
    passthrough: string[],
    shown?: answerCommands.IReply,
  ): string => {
    const builds: string[] = [];
    answerCommands(
      ({ args }) => {
        const pinned = args.indexOf("--rootDir");
        if (args.includes("--showConfig")) {
          // The build asks again with its own arguments, after the preparation.
          if (pinned !== -1) return { status: 1 };
          assert.ok(shown, "only a response file needs the compiler");
          return shown;
        }
        assert.notEqual(pinned, -1, args.join(" "));
        builds.push(args[pinned + 1]!);
        return { status: 1, stderr: "stopped by the case\n" };
      },
      () =>
        assert.throws(
          () =>
            prepareExecution("src/main.ts", {
              binary: at("compiler"),
              cacheDir: at(".cache"),
              cwd: root,
              env: { TTSC_TSGO_BINARY: undefined },
              passthrough,
              project,
              runtimeCache: false,
              runtimeCacheKey: "run",
            }),
          /ttsx: project check failed for .+\n[^]*stopped by the case/,
        ),
    );
    assert.equal(new Set(builds).size, 1, builds.join());
    return builds[0]!;
  };

  const ledger = new TestFailureLedger();
  for (const [project, flags, expected] of [
    ["declared.json", [], at("src")],
    ["declared.json", ["--rootDir", "null"], volume],
    ["declared.json", ["--rootDir", "other"], at("other")],
    ["declared.json", ["--rootDir", "other/../src"], at("src")],
    ["absent.json", [], volume],
    ["composite.json", [], root],
    ["composite.json", ["--rootDir", "other"], at("other")],
  ] as [keyof typeof configs, string[], string][])
    ledger.row([project, ...flags].join(" "), () =>
      assert.equal(rootOf(project, flags), expected),
    );
  ledger.row("options shown without a root", () =>
    assert.equal(
      rootOf("declared.json", ["@reset.rsp"], {
        stdout: '{"compilerOptions":{}}',
      }),
      volume,
    ),
  );
  ledger.row("options that the compiler refuses to show", () =>
    assert.equal(
      rootOf("declared.json", ["@reset.rsp"], { status: 1 }),
      at("src"),
    ),
  );
  for (const [name, text] of Object.entries(configs))
    ledger.row(`the bytes of ${name}`, () =>
      assert.equal(fs.readFileSync(at(name), "utf8"), text),
    );
  ledger.throwIfFailed("A run was built against the wrong source root");
}
