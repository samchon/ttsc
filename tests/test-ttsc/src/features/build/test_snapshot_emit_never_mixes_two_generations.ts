import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { BuildEdges } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildEdges";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { runBuild } from "../../../../../packages/ttsc/src/compiler/internal/build/runBuild";
import type { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { signDiagnosticsReceipt } from "../../internal/signDiagnosticsReceipt";

/**
 * Verifies what a runtime build asks of ttsc's own compiler host after its
 * checks, and which outputs it takes from the host and from an earlier build.
 *
 * The host returns its outputs instead of writing them, and with incremental
 * state it returns only the changed ones. A build that trusts an older output
 * without proof runs a program made of two versions of its sources.
 *
 * 1. Send the request after a whole check, after an unproved one, and without
 *    plugins under a private configuration. Send none after a failed check.
 * 2. Fail the host in each way: errors in the project, no start, no answer.
 * 3. Seed an earlier build, and let the host prove, leave unproved, drop or refuse
 *    what it did not write again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production build runs whole and writes real files; only the plugin load, the host's build and the programs are answered.
 * @evidence contracts/testing.md#independent-expectations Old and new outputs carry different authored texts, so each remaining file names the build it came from.
 * @evidence contracts/testing.md#distinguishing-cases Proved, pending, unlisted and removed sources; a failed project with and without a gate; one and two host runs; both kinds of seed and none.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no program starts.
 */
export function test_snapshot_emit_never_mixes_two_generations(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-snapshot-"));
  const at = (name: string): string => path.join(root, ...name.split("/"));
  TestProject.writeFiles(root, {
    "package.json": '{"name":"app"}',
    "tsconfig.json": '{"compilerOptions":{"rootDir":"src"},"include":["src"]}',
    "src/a.ts": "export const a = 1;\n",
    "src/b.ts": "export const b = 1;\n",
    "node_modules/hosts/lint": "a check host",
    "node_modules/hosts/ttsc": "the compiler host",
  });
  const { binary } = new AuthoredCompiler(root);
  const emitDir = at("node_modules/run/emit");
  const output = (name: string): string => path.join(emitDir, name);
  const STATE = ".ttsc.tsbuildinfo";
  const lint: ITtscLoadedNativePlugin = {
    binary: at("node_modules/hosts/lint"),
    config: { transform: "lint" },
    kind: "executable",
    name: "lint",
    reportsTypeScriptDiagnostics: true,
    source: "lint",
    stage: "check",
  };

  /** What the host returns, with outputs by their name in the emit folder. */
  interface IAnswer {
    diagnostics?: object[];
    error?: Error;
    outputs?: Record<string, string>;
    program?: string[] | null;
    raw?: string;
    signal?: NodeJS.Signals;
    status?: number;
    stderr?: string;
  }
  interface IRequest {
    args: readonly string[];
    env: NodeJS.ProcessEnv;
    files: string[];
  }
  let requests: IRequest[] = [];
  let checks: IRequest[] = [];
  const build = (
    options: RunBuildOptions,
    host: (attempt: number) => IAnswer = () => ({
      outputs: { "a.js": "new a", "b.js": "new b" },
    }),
    plugins: ITtscLoadedNativePlugin[] = [lint],
    receipt = false,
    check: IAnswer = {},
  ) => {
    requests = [];
    checks = [];
    fs.rmSync(emitDir, { force: true, recursive: true });
    fs.mkdirSync(emitDir, { recursive: true });
    const edges: BuildEdges = {
      compiler: (request) => {
        assert.equal(request.cacheBaseDir, root);
        return at("node_modules/hosts/ttsc");
      },
      node: () => process.execPath,
      plugins: function* () {
        return { nativePlugins: plugins } as unknown as ReturnType<
          typeof loadProjectPlugins
        >;
      },
      spawn: (program, args, spawned) => {
        const env = spawned!.env!;
        const request = { args, env, files: fs.readdirSync(emitDir).sort() };
        assert.equal(spawned!.cwd, root);
        const checking = program === lint.binary;
        if (checking) checks.push(request);
        else {
          assert.equal(program, at("node_modules/hosts/ttsc"));
          requests.push(request);
        }
        const answer = checking ? check : host(requests.length);
        const { outputs = {}, program: listed = ["a", "b"] } =
          answer as IAnswer;
        const {
          error,
          diagnostics = [],
          raw,
          signal,
          status = 0,
          stderr = "",
        } = answer as IAnswer;
        const stdout = checking
          ? ""
          : (raw ??
            JSON.stringify({
              diagnostics,
              emittedSources: Object.fromEntries(
                Object.keys(outputs)
                  .filter((name) => name.endsWith(".js"))
                  .map((name) => [
                    output(name),
                    [at(`src/${name.slice(0, -3)}.ts`)],
                  ]),
              ),
              output: Object.fromEntries(
                Object.entries(outputs).map(([name, text]) => [
                  path.relative(root, output(name)).replace(/\\/g, "/"),
                  text,
                ]),
              ),
              ...(listed === null
                ? {}
                : { programFiles: listed.map((name) => at(`src/${name}.ts`)) }),
            }));
        return {
          ...(error === undefined ? {} : { error }),
          output: [],
          pid: 7,
          signal: signal ?? null,
          status: error === undefined && signal === undefined ? status : null,
          stderr:
            stderr +
            (checking && receipt ? signDiagnosticsReceipt(args, env, 7) : ""),
          stdout,
        };
      },
    };
    return runBuild({
      binary,
      cwd: root,
      edges,
      emit: true,
      forceEmitProvenance: true,
      isolateOutputsTo: emitDir,
      outDir: emitDir,
      plugins: plugins.map(({ config }) => config),
      quiet: true,
      tsconfig: at("tsconfig.json"),
      ...options,
    });
  };
  const files = (): Record<string, string> =>
    Object.fromEntries(
      fs
        .readdirSync(emitDir)
        .sort()
        .map((name) => [name, fs.readFileSync(output(name), "utf8")]),
    );
  const isolated = [
    ...["--outFile", "null"],
    ...["--declarationDir", "null"],
    ...["--tsBuildInfoFile", output(STATE)],
    ...["--outDir", emitDir],
  ];
  const overlay = { env: { TTSC_PRIVATE_CONFIG_OVERLAY: "[]" } };
  const ledger = new TestFailureLedger();

  // 1. The request.
  for (const [name, options, plugins, receipt, forwarded] of [
    ["a whole check", {}, [lint], true, ["--noCheck", ...isolated]],
    ["an unproved check", {}, [lint], false, isolated],
    ["a private configuration", overlay, [], false, isolated],
    [
      "the user's own flags",
      { passthrough: ["--strict"] },
      [lint],
      false,
      ["--strict", ...isolated],
    ],
  ] as [
    string,
    RunBuildOptions,
    ITtscLoadedNativePlugin[],
    boolean,
    string[],
  ][])
    ledger.row(name, () => {
      const result = build(options, undefined, plugins, receipt);
      assert.equal(result.status, 0);
      assert.deepEqual(files(), { "a.js": "new a", "b.js": "new b" });
      assert.deepEqual(result.emittedFiles, [output("a.js"), output("b.js")]);
      assert.deepEqual(result.emittedSources, {
        [output("a.js")]: [at("src/a.ts")],
        [output("b.js")]: [at("src/b.ts")],
      });
      assert.equal(checks.length, plugins.length);
      assert.equal(requests.length, 1);
      const [{ args, env }] = requests as [IRequest];
      assert.deepEqual(args, [
        "api-compile",
        "--cwd",
        root,
        "--tsconfig",
        at("tsconfig.json"),
      ]);
      assert.deepEqual(JSON.parse(env.TTSC_TSGO_ARGS!), forwarded);
      assert.equal(env.TTSC_TSGO_ARGS_CWD, root);
      // Both stages read one view of the sources, and the last one keeps it.
      const view = env.TTSC_COMPILATION_SNAPSHOT;
      assert.equal(view, checks[0]?.env.TTSC_COMPILATION_SNAPSHOT);
      assert.equal(view === undefined, plugins.length === 0);
      if (view === undefined) return;
      assert.equal(env.TTSC_COMPILATION_SNAPSHOT_PUBLISH, "0");
      assert.equal(checks[0]!.env.TTSC_COMPILATION_SNAPSHOT_PUBLISH, undefined);
      assert.equal(fs.existsSync(path.dirname(view)), false);
    });

  // A rule that rejects the project ends the build, also of a dependency whose
  // type errors nobody asks for.
  for (const receipt of [true, false])
    ledger.row(`a rejecting check, whole: ${receipt}`, () => {
      const result = build(
        { skipDiagnosticsCheck: true },
        undefined,
        [lint],
        receipt,
        { status: 1, stderr: "dependency rejected\n" },
      );
      assert.equal(result.status, 1);
      assert.equal(result.checkFailed, true);
      assert.match(result.stderr, /^dependency rejected$/m);
      assert.equal(checks.length, 1);
      assert.equal(requests.length, 0);
      assert.deepEqual(files(), {});
    });

  // 2. Every way the host fails.
  const error = {
    category: "error",
    character: 14,
    code: 2322,
    file: at("src/a.ts"),
    line: 1,
    messageText: "Type 'string' is not assignable to type 'number'.",
  };
  const broken = (): IAnswer => ({
    diagnostics: [error],
    outputs: { "a.js": "new a" },
    status: 2,
  });
  for (const [name, options, plugins, written] of [
    ["a dependency keeps what was emitted", {}, [lint], { "a.js": "new a" }],
    ["a private entry writes nothing", overlay, [], {}],
    [
      "unless its errors are not asked for",
      { ...overlay, skipDiagnosticsCheck: true },
      [],
      { "a.js": "new a" },
    ],
  ] as [
    string,
    RunBuildOptions,
    ITtscLoadedNativePlugin[],
    Record<string, string>,
  ][])
    ledger.row(name, () => {
      const result = build(options, broken, plugins);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /TS2322/);
      assert.deepEqual(files(), written);
      assert.deepEqual(result.emittedFiles, Object.keys(written).map(output));
    });
  for (const [answer, message] of [
    [
      { error: new Error("ENOENT") },
      /failed to spawn native compiler host .*ttsc: ENOENT/,
    ],
    [{ raw: "", status: 3, stderr: "host panicked" }, /^Error: host panicked$/],
    [{ raw: '{"output":', signal: "SIGKILL" }, /\{"output":/],
    [{ raw: "" }, /native compiler host returned no output/],
    [{ raw: '{"output":{"a.js":1}}' }, /returned an invalid output map/],
  ] as [IAnswer, RegExp][])
    ledger.row(`a host that ends in ${message}`, () => {
      assert.throws(() => build({}, () => answer), message);
      assert.deepEqual(files(), {});
      const view = checks[0]!.env.TTSC_COMPILATION_SNAPSHOT!;
      assert.equal(fs.existsSync(path.dirname(view)), false);
    });

  // 3. An earlier build lies in the emit folder.
  const state = (pending: number[] = []): string =>
    JSON.stringify({
      affectedFilesPendingEmit: pending,
      fileInfos: ["version a", "version b"],
      fileNames: ["a", "b"].map((name) =>
        path.relative(emitDir, at(`src/${name}.ts`)).replace(/\\/g, "/"),
      ),
      version: "7.1.0",
    });
  const seed = () => {
    for (const [name, text] of [
      ["a.js", "old a"],
      ["b.js", "old b"],
      [STATE, "old state"],
    ] as const)
      fs.writeFileSync(output(name), text);
    return {
      buildInfoFile: output(STATE),
      emittedSources: {
        [output("a.js")]: [at("src/a.ts")],
        [output("b.js")]: [at("src/b.ts")],
      },
      previousEmitDir: at("node_modules/earlier/emit"),
      seededFiles: ["a.js", "b.js", STATE],
    };
  };
  const fresh = { "a.js": "new a", "b.js": "new b", [STATE]: state() };
  const carried = { "a.js": "new a", "b.js": "old b", [STATE]: state() };
  for (const [name, options, first, attempts, left] of [
    ["the other output is proved", {}, {}, 1, carried],
    [
      "the other output is still to be emitted",
      {},
      { outputs: { "a.js": "new a", [STATE]: state([2]) } },
      2,
      fresh,
    ],
    ["no list of the program", {}, { program: null }, 2, fresh],
    [
      "the state was not written",
      {},
      { outputs: { "a.js": "new a" } },
      2,
      fresh,
    ],
    [
      "the other source left the project",
      {},
      { program: ["a"] },
      1,
      { "a.js": "new a", [STATE]: state() },
    ],
    [
      "a failed check carries nothing",
      {},
      { diagnostics: [error], outputs: { [STATE]: state() }, status: 2 },
      1,
      { [STATE]: state() },
    ],
    [
      "nor under a private configuration",
      overlay,
      { diagnostics: [error], outputs: { [STATE]: state() }, status: 2 },
      1,
      { [STATE]: "old state" },
    ],
    [
      "a failure nobody asked about carries",
      { skipDiagnosticsCheck: true },
      { diagnostics: [error], status: 2 },
      1,
      carried,
    ],
  ] as [
    string,
    RunBuildOptions,
    IAnswer,
    number,
    Record<string, string>,
  ][])
    ledger.row(name, () => {
      const result = build(
        {
          runtimeIncrementalEmit: true,
          runtimeIncrementalSeedCheckOnly: () =>
            assert.fail("an earlier build was seeded"),
          runtimeIncrementalSeedEmit: seed,
          ...options,
        },
        (attempt) =>
          attempt === 1
            ? { outputs: { "a.js": "new a", [STATE]: state() }, ...first }
            : { outputs: fresh },
        options === overlay ? [] : [lint],
      );
      assert.equal(result.status, first.status ?? 0);
      assert.deepEqual(files(), left);
      assert.equal(requests.length, attempts);
      // The second run starts from nothing of the first or the earlier build.
      assert.deepEqual(
        requests.map((request) => request.files),
        [["a.js", "b.js", STATE].sort(), []].slice(0, attempts),
      );
      for (const { args, env } of requests) {
        assert.equal(args.at(-1), "--incremental-emit");
        const forwarded = JSON.parse(env.TTSC_TSGO_ARGS!) as string[];
        assert.equal(forwarded[forwarded.indexOf("--incremental") + 1], "true");
      }
      // The state is private, and an owner is named for every output that stays.
      const emitted = result.emittedFiles ?? [];
      assert.equal(emitted.includes(output(STATE)), false);
      const outputs = Object.keys(left).filter((entry) => entry !== STATE);
      assert.deepEqual(
        Object.keys(result.emittedSources ?? {}).sort(),
        outputs.map(output),
      );
    });

  // Without outputs of an earlier build, its checks alone are offered, once.
  let offered = 0;
  build(
    {
      runtimeIncrementalEmit: true,
      runtimeIncrementalSeedCheckOnly: () => ++offered > 0,
      runtimeIncrementalSeedEmit: () => undefined,
    },
    () => ({ outputs: fresh }),
  );
  assert.equal(offered, 1);
  assert.equal(requests.length, 1);
  assert.deepEqual(files(), fresh);
  ledger.throwIfFailed("Snapshot emits asked or kept the wrong outputs");
}
