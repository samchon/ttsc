import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeIncrementalState } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeIncrementalState";
import { runBuild } from "../../../../../packages/ttsc/src/compiler/internal/build/runBuild";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { readEffectiveCompilerOptions } from "../../../../../packages/ttsc/src/compiler/internal/readEffectiveCompilerOptions";
import { runtimeCompilerArgs } from "../../../../../packages/ttsc/src/launcher/internal/runtimeCompilerArgs";
import type { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a runtime edit keeps the script and map the compiler left alone. A
 * preserved JSX project emits JavaScript under the runtime options (#3543).
 *
 * 1. Seed two scripts and their maps, then emit only the edited source.
 * 2. Override the root with both separators and through a nested response file.
 * 3. Change the spelling of a source directory and then of an output.
 * 4. Refuse incomplete reports. Check for unreported files and links before
 *    retrying a rejected carry (#3548).
 *
 * @evidence contracts/testing.md#behavioral-verification runBuild selects a check plugin and snapshot host or the direct compiler. The supplied hosts inspect the actual requests. The case checks the resulting files, owners and command counts.
 * @evidence contracts/testing.md#independent-expectations Lowered TSX becomes JS. The wider root retains the src directory. Literal contents distinguish old, updated and discarded writes.
 * @evidence contracts/testing.md#distinguishing-cases The config, explicit root, response, linked directory and case-only replacement separate ordering, lexical paths and file identity. A snapshot enumerates every write even without a list. An external report can omit a map, truncate a source or conceal a link beside reported outputs.
 * @evidence contracts/testing.md#execution-ownership The build unit owns temporary source and output files. Supplied plugin, host and compiler answers start no process.
 */
export function test_snapshot_emit_uses_the_runtime_layout(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-layout-"));
  const at = (file: string): string => path.join(root, file);
  TestProject.writeFiles(root, {
    "package.json": "{}",
    "tsconfig.json": JSON.stringify({
      compilerOptions: { rootDir: "src", jsx: "preserve", sourceMap: true },
      include: ["src"],
    }),
    "src/a.ts": "export const a = 2;",
    "src/view.tsx": "export const view = <div />;",
    "renamed/a.ts": "export const a = 2;",
    "renamed/View.tsx": "export const view = <div />;",
    "args/outer.rsp": "@inner.rsp",
    "args/inner.rsp": "--rootDir .. --jsx preserve",
    "node_modules/hosts/lint": "check",
    "node_modules/hosts/compiler": "emit",
  });
  fs.symlinkSync(at("src"), at("linked"), "junction");
  const project = readProjectConfig({
    cwd: root,
    tsconfig: at("tsconfig.json"),
  });
  const { binary } = new AuthoredCompiler(root);
  const lint: ITtscLoadedNativePlugin = {
    binary: at("node_modules/hosts/lint"),
    config: { transform: "lint" },
    kind: "executable",
    name: "lint",
    reportsTypeScriptDiagnostics: true,
    source: "lint",
    stage: "check",
  };
  const ledger = new TestFailureLedger();
  for (const lane of ["snapshot", "external"])
    for (const mode of [
      "jsx",
      "root",
      "backslash",
      "response",
      "link",
      "moved",
      "pending",
      "unlisted",
      ...(lane === "external" ? ["truncated", "hidden", "junction"] : []),
      "case",
    ])
      ledger.row(`${lane} ${mode}`, () => {
        const snapshot = lane === "snapshot";
        const response = mode === "response";
        const wide = response || mode === "root";
        const linked = mode === "link";
        const rename = mode === "case";
        const hidden = mode === "hidden" || mode === "junction";
        const refused =
          hidden || ["moved", "pending", "unlisted"].includes(mode);
        const previous = at(`old-${lane}-${mode}`);
        const emitDir = at(`emit-${lane}-${mode}`);
        fs.mkdirSync(emitDir);
        const name = (file: string): string => (wide ? `src/${file}` : file);
        const output = (file: string): string => path.join(emitDir, name(file));
        const state = ".ttsc.tsbuildinfo";
        const folder = rename ? "renamed" : "src";
        const a = at(`${folder}/a.ts`);
        const view = at(rename ? "renamed/View.tsx" : "src/view.tsx");
        const script = rename ? "View.js" : "view.js";
        const prior = mode === "moved" ? "view.jsx" : "view.js";
        const listed = linked
          ? [at("linked/a.ts"), at("linked/view.tsx")]
          : [a, view];
        const info = (pending: boolean): string =>
          JSON.stringify({
            version: AuthoredCompiler.VERSION,
            fileNames: [a, view],
            fileInfos: ["a2", "v1"],
            ...(pending ? { affectedFilesPendingEmit: [2] } : {}),
          });
        TestProject.writeFiles(previous, {
          [state]: info(false),
          [name("a.js")]: "old a",
          [name("a.js.map")]: "old a map",
          [name(prior)]: "old view",
          [name(prior + ".map")]: "old view map",
        });
        const aliases = rename && fs.existsSync(path.join(previous, "View.js"));
        const retry = refused || aliases;
        const override =
          mode === "backslash"
            ? "..\\src"
            : linked
              ? "../linked"
              : wide
                ? ".."
                : undefined;
        const argv = response
          ? ["@outer.rsp"]
          : override
            ? ["--rootDir", override]
            : [];
        let checks = 0;
        let attempts = 0;
        let seeds = 0;
        const compile = () =>
          answerCommands(
            (command) => {
              assert.equal(command.binary, binary);
              assert.equal(command.args.at(-1), "--showConfig");
              assert.equal(command.cwd, at("args"));
              return {
                stdout: JSON.stringify({
                  compilerOptions: {
                    rootDir: ".",
                    outDir: emitDir,
                    jsx: command.args.includes("react-jsx")
                      ? "react-jsx"
                      : "preserve",
                    sourceMap: true,
                  },
                }),
              };
            },
            () =>
              runBuild({
                binary,
                cwd: root,
                compilerArgsCwd: at("args"),
                tsconfig: project.path,
                emit: true,
                forceEmitProvenance: true,
                isolateOutputsTo: emitDir,
                outDir: emitDir,
                pinInferredRootDir: true,
                privateEmitRootDir: at(folder),
                passthrough: runtimeCompilerArgs(
                  project,
                  argv,
                  binary,
                  readEffectiveCompilerOptions(
                    project,
                    argv,
                    binary,
                    {},
                    at("args"),
                  ),
                ),
                plugins: snapshot ? [lint.config] : [],
                quiet: true,
                runtimeIncrementalEmit: true,
                runtimeIncrementalSeedEmit: () => {
                  seeds++;
                  return RuntimeIncrementalState.seedEmitDir({
                    targetEmitDir: emitDir,
                    sourceEmitDir: previous,
                    fromDirectory: previous,
                    relocatedEmittedSources: {
                      [output("a.js")]: [a],
                      [output(prior)]: [at(`${folder}/view.tsx`)],
                    },
                  });
                },
                edges: {
                  compiler: () => at("node_modules/hosts/compiler"),
                  node: () => process.execPath,
                  plugins: function* () {
                    return { nativePlugins: [lint] } as unknown as ReturnType<
                      typeof loadProjectPlugins
                    >;
                  },
                  spawn: (program, args, options) => {
                    const reply = (stdout: string) => ({
                      output: [],
                      pid: 1,
                      signal: null,
                      status: 0,
                      stderr: "",
                      stdout,
                    });
                    if (program === lint.binary) {
                      checks++;
                      return reply("");
                    }
                    attempts++;
                    assert.equal(args[0] === "api-compile", snapshot);
                    const env = options!.env!;
                    const forwarded: readonly string[] = snapshot
                      ? JSON.parse(env.TTSC_TSGO_ARGS!)
                      : args;
                    assert.equal(
                      snapshot ? env.TTSC_TSGO_ARGS_CWD : options!.cwd,
                      at("args"),
                    );
                    const flags = AuthoredCompiler.parse(forwarded);
                    assert.equal(flags.get("--jsx"), "react-jsx");
                    assert.equal(flags.get("--outDir"), emitDir);
                    if (response) assert.ok(forwarded.includes("@outer.rsp"));
                    else {
                      const root = flags.get("--rootDir");
                      assert.equal(root, override ?? at(folder));
                    }
                    const first = attempts === 1;
                    if (first) assert.ok(fs.existsSync(output(prior)));
                    else
                      assert.deepEqual(
                        fs.readdirSync(emitDir),
                        [],
                        "retry inherited the rejected attempt's writes",
                      );
                    const writes: Record<string, string> = {
                      [state]: info(first && (mode === "pending" || hidden)),
                      [name("a.js")]: "new a",
                      [name("a.js.map")]: "new a map",
                    };
                    const owners = { [output("a.js")]: [a] };
                    if (first && refused) {
                      writes["extra.js"] = "discard me";
                      writes["extra.js.map"] = "discard this map";
                    }
                    if (!first || rename) {
                      writes[name(script)] = "new view";
                      writes[name(script + ".map")] = "new view map";
                      owners[output(script)] = [view];
                    }
                    const files = first && mode === "unlisted" ? [] : listed;
                    const entries = Object.entries(writes).map(
                      ([file, text]) => [path.join(emitDir, file), text],
                    );
                    if (snapshot)
                      return reply(
                        JSON.stringify({
                          diagnostics: [],
                          output: Object.fromEntries(entries),
                          programFiles: files,
                          emittedSources: owners,
                        }),
                      );
                    TestProject.writeFiles(emitDir, writes);
                    if (first && hidden) {
                      const nested = output("nested");
                      fs.mkdirSync(nested);
                      if (mode === "junction") {
                        const link = path.join(nested, "link");
                        fs.symlinkSync(previous, link, "junction");
                      } else {
                        const map = path.join(nested, "hidden.map");
                        fs.writeFileSync(map, "keep");
                      }
                    }
                    if (first && mode === "truncated") {
                      const partial = view.slice(0, -1);
                      return reply(
                        `TSFILE: ${output("a.js")}\n${a}\n${partial}`,
                      );
                    }
                    return reply(
                      [
                        ...entries.map(([file]) => `TSFILE: ${file}`),
                        ...files,
                        "",
                      ].join("\n"),
                    );
                  },
                },
              }),
          );
        if (hidden) {
          assert.throws(
            compile,
            /Unexpected private output before retry/,
            "an unreported output reached the retry",
          );
          assert.equal(attempts, 1);
          if (mode === "junction") {
            assert.ok(fs.lstatSync(output("nested/link")).isSymbolicLink());
            const old = path.join(previous, "a.js");
            assert.equal(fs.readFileSync(old, "utf8"), "old a");
          } else {
            const map = output("nested/hidden.map");
            assert.equal(fs.readFileSync(map, "utf8"), "keep");
          }
          return;
        }
        if (!snapshot && (mode === "unlisted" || mode === "truncated")) {
          assert.throws(
            compile,
            /cannot provide source ownership/,
            "an incomplete producer report was retried",
          );
          assert.equal(attempts, 1);
          return;
        }
        const result = compile();
        assert.equal(result.status, 0, result.stderr);
        assert.equal(checks, snapshot ? 1 : 0);
        assert.equal(seeds, 1);
        assert.equal(attempts, retry ? 2 : 1);
        assert.deepEqual(
          { ...result.emittedSources },
          { [output("a.js")]: [a], [output(script)]: [view] },
          "runtime layout lost the carried script owner",
        );
        const expected = rename || retry ? "new view" : "old view";
        for (const [file, text] of [
          ["a.js", "new a"],
          ["a.js.map", "new a map"],
          [script, expected],
          [script + ".map", expected + " map"],
        ] as const)
          assert.equal(fs.readFileSync(output(file), "utf8"), text);
        assert.deepEqual(
          fs.readdirSync(path.dirname(output(script))).sort(),
          [
            ...(wide ? [] : [state]),
            "a.js",
            "a.js.map",
            script,
            script + ".map",
          ].sort(),
        );
      });
  ledger.row("private rollback", () => {
    const emit = at("rollback");
    TestProject.writeFiles(root, {
      "rollback/owned.js": "discard",
      "rollback/other.js": "untouched",
      "outside/file.js": "untouched",
    });
    RuntimeIncrementalState.clearSeededFiles(emit, [
      "owned.js",
      "../outside/file.js",
    ]);
    assert.equal(fs.existsSync(at("rollback/owned.js")), false);
    assert.equal(fs.readFileSync(at("rollback/other.js"), "utf8"), "untouched");
    fs.symlinkSync(at("outside"), at("rollback/link"), "junction");
    assert.throws(() =>
      RuntimeIncrementalState.clearSeededFiles(emit, ["link/file.js"]),
    );
    assert.equal(fs.readFileSync(at("outside/file.js"), "utf8"), "untouched");
  });
  ledger.throwIfFailed(
    "Runtime output layout or retry disagreed with the emit",
  );
}
