import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { BuildEdges } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildEdges";
import { runBuild } from "../../../../../packages/ttsc/src/compiler/internal/build/runBuild";
import type { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import type { answerCommands } from "../../internal/answerCommands";
import { signDiagnosticsReceipt } from "../../internal/signDiagnosticsReceipt";

/**
 * Verifies which statement of a transform host about its outputs a build takes.
 *
 * The host writes, beside its outputs, which source each came from. ttsx serves
 * a module by that statement, so a broken one that is believed serves the wrong
 * file, and one that is dropped in silence hides a broken host.
 *
 * 1. Give each kind of statement after a passed run, and one of each kind the
 *    build tells apart after a failed and a killed one.
 * 2. Disturb the private folder of the statement during the run.
 * 3. Run a host published before the statement existed: it is never asked, and its
 *    outputs are found from outside.
 *
 * @evidence contracts/testing.md#behavioral-verification The production build runs whole over real files; the plugin load and the two programs alone are answered.
 * @evidence contracts/testing.md#independent-expectations Each row states what a host wrote and whether a caller may believe it, apart from the reader's own checks.
 * @evidence contracts/testing.md#distinguishing-cases Valid, empty, shared, missing, cut-off, relative and misshapen statements against three ends of the host; a folder with a stranger's file and a replaced one; a host with and without the capability.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no program starts.
 */
export function test_native_emit_proof_counts_only_as_the_host_wrote_it(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-emit-proof-"));
  const at = (name: string): string => path.join(root, ...name.split("/"));
  TestProject.writeFiles(root, {
    "package.json": '{"name":"app"}',
    "tsconfig.json":
      '{"compilerOptions":{"rootDir":"src","outDir":"dist"},"include":["src"]}',
    "src/main.ts": "export const main = 1;\n",
    "node_modules/hosts/compile": "a transform host",
  });
  const compiler = new AuthoredCompiler(root);
  const plugin: ITtscLoadedNativePlugin = {
    binary: at("node_modules/hosts/compile"),
    capabilities: { emitProvenance: true },
    config: { transform: "compile" },
    kind: "executable",
    name: "compile",
    source: "compile",
    stage: "transform",
  };
  const output = at("dist/main.js");
  const source = at("src/main.ts");
  const FLAG = "--emit-provenance-json=";
  let folder: string | undefined;
  const build = (
    act: (file: string | undefined) => void,
    end: answerCommands.IReply = {},
    host: ITtscLoadedNativePlugin = plugin,
  ) => {
    folder = undefined;
    const edges: BuildEdges = {
      node: () => process.execPath,
      plugins: function* () {
        return { nativePlugins: [host] } as unknown as ReturnType<
          typeof loadProjectPlugins
        >;
      },
    };
    let runs = 0;
    const result = compiler.run(
      () =>
        runBuild({
          binary: compiler.binary,
          cwd: root,
          edges,
          emit: true,
          forceEmitProvenance: true,
          plugins: [host.config],
          quiet: true,
          tsconfig: at("tsconfig.json"),
        }),
      (command) => {
        assert.equal(command.binary, host.binary);
        assert.equal(command.args[0], "build");
        assert.equal(++runs, 1, "a host emits once");
        const file = command.args
          .find((arg) => arg.startsWith(FLAG))
          ?.slice(FLAG.length);
        folder = file === undefined ? undefined : path.dirname(file);
        act(file);
        return {
          ...end,
          stderr: signDiagnosticsReceipt(command.args, command.env, 1),
        };
      },
    );
    return result;
  };

  const ledger = new TestFailureLedger();

  // 1. Each statement after a passed run. A killed host is not read at all, and
  // a failed one tells a whole, a missing, a cut-off and a misshapen statement
  // apart, so one statement of each kind meets those ends.
  type Verdict = "believed" | "dropped" | RegExp;
  const unread = /^Error: ttsc: native emit provenance could not be read$/;
  const invalid =
    /^Error: ttsc: native compiler returned invalid emit provenance$/;
  const killed = { signal: "SIGKILL" } as const;
  for (const [name, statement, ...ends] of [
    [
      "one owner",
      { [output]: [source] },
      [{}, 0, "believed"],
      [{ status: 2 }, 2, "believed"],
      [killed, 1, "dropped"],
    ],
    ["no owner", { [output]: [] }, [{}, 0, "believed"]],
    [
      "two owners",
      { [output]: [source, at("src/other.ts")] },
      [{}, 0, "believed"],
    ],
    ["no output", {}, [{}, 0, "believed"]],
    [
      "nothing written",
      undefined,
      [{}, 0, unread],
      [{ status: 2 }, 2, "dropped"],
    ],
    ["a cut-off text", '{"', [{}, 0, unread], [{ status: 2 }, 2, "dropped"]],
    ["no object", [], [{}, 0, invalid], [{ status: 2 }, 2, "dropped"]],
    ["null", null, [{}, 0, invalid]],
    ["a relative output", { "dist/main.js": [source] }, [{}, 0, invalid]],
    ["a relative source", { [output]: ["main.ts"] }, [{}, 0, invalid]],
    ["an owner outside a list", { [output]: source }, [{}, 0, invalid]],
    ["an owner that is no name", { [output]: [1] }, [{}, 0, invalid]],
  ] as [string, unknown, ...[answerCommands.IReply, number, Verdict][]][]) {
    const act = (file: string | undefined): void => {
      if (statement !== undefined)
        fs.writeFileSync(
          file!,
          typeof statement === "string" ? statement : JSON.stringify(statement),
        );
    };
    for (const [end, status, verdict] of ends)
      ledger.row(`${name}, status ${status}`, () => {
        if (verdict instanceof RegExp)
          assert.throws(() => build(act, end), verdict);
        else {
          const result = build(act, end);
          assert.equal(result.status, status);
          assert.deepEqual(
            result.emittedSources,
            verdict === "believed" ? statement : undefined,
          );
        }
        assert.equal(fs.existsSync(folder!), false, "the folder leaves");
      });
  }

  // A folder in place of the statement is no report of a failed run either.
  for (const end of [{}, { status: 2 }])
    ledger.row(`a folder in its place, ${JSON.stringify(end)}`, () => {
      assert.throws(
        () => build((file) => fs.mkdirSync(file!), end),
        /provenance (could not be read|failed)/,
      );
      fs.rmSync(folder!, { force: true, recursive: true });
    });

  // 2. A folder that is no longer this build's own is left as it is.
  const state = (file: string): void =>
    fs.writeFileSync(file, JSON.stringify({ [output]: [source] }));
  const stranger = (file: string | undefined): void => {
    state(file!);
    fs.writeFileSync(path.join(path.dirname(file!), "stranger"), "kept");
  };
  const replaced = (file: string | undefined): void => {
    const directory = path.dirname(file!);
    fs.renameSync(directory, `${directory}-moved`);
    fs.mkdirSync(directory);
    state(file!);
  };
  for (const [name, act, end, message] of [
    ["a stranger's file", stranger, {}, /ENOTEMPTY|EEXIST/],
    [
      "a stranger's file after a failed run",
      stranger,
      { status: 2 },
      /exited with status 2 and its private emit provenance artifact/,
    ],
    [
      "a replaced folder",
      replaced,
      {},
      /provenance failed and its private artifact could not be released/,
    ],
  ] as [
    string,
    (file: string | undefined) => void,
    answerCommands.IReply,
    RegExp,
  ][])
    ledger.row(name, () => {
      assert.throws(() => build(act, end), message);
      assert.deepEqual(fs.readdirSync(folder!), [
        act === stranger ? "stranger" : "emitted-sources.json",
      ]);
      fs.rmSync(folder!, { force: true, recursive: true });
      fs.rmSync(`${folder!}-moved`, { force: true, recursive: true });
    });

  // 3. An older host gets no flag it does not know.
  const older = { ...plugin, capabilities: undefined };
  fs.rmSync(at("dist"), { force: true, recursive: true });
  const observed = build(
    (file) => {
      assert.equal(file, undefined);
      fs.mkdirSync(at("dist"));
      fs.writeFileSync(output, "written by the older host");
    },
    {},
    older,
  );
  assert.equal(observed.status, 0);
  assert.deepEqual(
    Object.entries(observed.emittedSources ?? {}),
    [[output, [source]]],
  );
  ledger.throwIfFailed("Emit statements were believed or refused wrongly");
}
