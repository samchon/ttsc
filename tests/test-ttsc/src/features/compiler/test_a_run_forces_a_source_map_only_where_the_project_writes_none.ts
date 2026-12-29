import assert from "node:assert/strict";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { readEffectiveCompilerOptions } from "../../../../../packages/ttsc/src/compiler/internal/readEffectiveCompilerOptions";
import { readCompilerOptionValues } from "../../../../../packages/ttsc/src/flags/readCompilerOptionValues";
import { runtimeEmitProfile } from "../../../../../packages/ttsc/src/launcher/internal/runtimeEmitProfile";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

type Forced = "inline" | "external" | undefined;

/**
 * Verifies that a run asks for a source map only where the project writes none,
 * in the kind that the other options allow. Without one, a stack names the
 * lines of the emitted file.
 *
 * 1. Give no map, a configured one, forwarded ones, resets and a map root. Read
 *    the options in the profile itself and supply a reader.
 * 2. Supply no reader, as for a response file that could not be read, and require
 *    the kind that rests on the config alone.
 * 3. Name a response file that may hold `inlineSourceMap`, which would follow a
 *    forced one.
 *
 * @evidence contracts/testing.md#behavioral-verification The production profile decides over real config files, once with its own reader and once with a supplied one.
 * @evidence contracts/testing.md#independent-expectations The kinds follow from the options of the compiler: an inline map excludes an external one and a map root, and a null resets an option.
 * @evidence contracts/testing.md#distinguishing-cases A forwarded false and a null each take away a configured map. An emptied map root allows the inline kind that a map root forbids.
 * @evidence contracts/testing.md#execution-ownership In-process reads of temporary config files; no compiler starts.
 */
export function test_a_run_forces_a_source_map_only_where_the_project_writes_none(): void {
  const root = TestProject.createProject({
    "index.ts": "export const value = 1;\n",
  });
  const off = { sourceMap: false, inlineSourceMap: false };
  const rows: readonly {
    name: string;
    options: Record<string, unknown>;
    args: readonly string[];
    expected: Forced;
    /** The answer without a reader, where the arguments change it. */
    unread?: { expected: Forced };
  }[] = [
    { name: "nothing stated", options: {}, args: [], expected: "inline" },
    { name: "both off", options: off, args: [], expected: "inline" },
    {
      name: "a configured external map",
      options: { sourceMap: true },
      args: [],
      expected: undefined,
    },
    {
      name: "a configured inline map",
      options: { inlineSourceMap: true },
      args: [],
      expected: undefined,
    },
    {
      name: "a forwarded inline map before a false",
      options: off,
      args: ["--inlineSourceMap", "--sourceMap", "false"],
      expected: undefined,
      unread: { expected: "external" },
    },
    {
      name: "a forwarded inline map behind a false",
      options: {},
      args: ["--sourceMap", "false", "--inlineSourceMap"],
      expected: undefined,
    },
    {
      name: "a forwarded inline map",
      options: off,
      args: ["--inlineSourceMap"],
      expected: undefined,
      unread: { expected: "external" },
    },
    {
      name: "a configured inline map turned off",
      options: { inlineSourceMap: true },
      args: ["--inlineSourceMap", "false"],
      expected: "external",
      unread: { expected: undefined },
    },
    {
      name: "a configured inline map reset",
      options: { inlineSourceMap: true },
      args: ["--inlineSourceMap", "null"],
      expected: "external",
    },
    {
      name: "a configured map root",
      options: { mapRoot: "maps" },
      args: [],
      expected: "external",
    },
    {
      name: "a configured map root emptied",
      options: { mapRoot: "maps" },
      args: ["--mapRoot", ""],
      expected: "inline",
    },
  ];
  const ledger = new TestFailureLedger();
  for (const [index, { name, options, args, expected, unread }] of [
    ...rows.entries(),
  ]) {
    const tsconfig = path.join(root, `tsconfig.${index}.json`);
    TestProject.writeFiles(root, {
      [path.basename(tsconfig)]: JSON.stringify({
        compilerOptions: options,
        files: ["index.ts"],
      }),
    });
    const project = readProjectConfig({ cwd: root, tsconfig });

    // 1. The profile reads the options itself, and takes a supplied reader.
    ledger.row(`${name}, read by the profile`, () =>
      assert.equal(
        runtimeEmitProfile(project, args).forceRuntimeSourceMap,
        expected,
      ),
    );
    ledger.row(`${name}, with a supplied reader`, () => {
      const effective = readEffectiveCompilerOptions(project, args);
      assert.ok(effective !== null);
      assert.equal(
        runtimeEmitProfile(project, args, undefined, effective)
          .forceRuntimeSourceMap,
        expected,
      );
      if (args[1] !== "null") return;
      assert.equal(effective("inlineSourceMap"), null);
      assert.ok(readCompilerOptionValues(args).values.has("inlineSourceMap"));
    });

    // 2. Without a reader the config alone decides.
    if (unread !== undefined)
      ledger.row(`${name}, without a reader`, () =>
        assert.equal(
          runtimeEmitProfile(project, args, undefined, null)
            .forceRuntimeSourceMap,
          unread.expected,
        ),
      );
  }

  // 3. What a response file holds is not known.
  ledger.row("a response file", () => {
    const project = readProjectConfig({
      cwd: root,
      tsconfig: path.join(root, "tsconfig.0.json"),
    });
    assert.equal(
      runtimeEmitProfile(
        { ...project, compilerOptions: { plugins: [] } },
        ["@flags.rsp"],
        undefined,
        null,
      ).forceRuntimeSourceMap,
      "external",
    );
  });
  ledger.throwIfFailed("A run forced a wrong source map");
}
