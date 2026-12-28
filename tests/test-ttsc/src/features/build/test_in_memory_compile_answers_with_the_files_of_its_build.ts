import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { BuildEdges } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildEdges";
import { compileProjectInMemory } from "../../../../../packages/ttsc/src/compiler/internal/compileProjectInMemory";
import type { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an in-memory compile returns what its programs wrote or answered,
 * and leaves no file behind, however the build ends.
 *
 * Plugins write their outputs themselves, so the compile hands them a private
 * directory. An output that lands in the project overwrites the user's own
 * build, a wrong key gives it to another file, and a lost failure reads as an
 * empty project.
 *
 * 1. Build through a plugin with an output directory and beside the sources; fail
 *    the plugin, its load, its discovery and its start.
 * 2. Fail the removal of the private directory after each kind of end.
 * 3. Compile without plugins through ttsc's own host, and end the host in each
 *    way. Let it answer with malformed owners of its outputs.
 *
 * @evidence contracts/testing.md#behavioral-verification The production compile runs whole; the supplied programs write real files where they were told to.
 * @evidence contracts/testing.md#independent-expectations Output keys and texts are authored; the private directory is known only from what the programs received.
 * @evidence contracts/testing.md#distinguishing-cases Plugins present, absent, undiscoverable and unloadable; passed, failed, killed and unstarted programs; removal that works and fails after success, errors and an exception.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no program starts.
 */
export function test_in_memory_compile_answers_with_the_files_of_its_build(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-in-memory-"));
  const at = (name: string): string => path.join(root, ...name.split("/"));
  TestProject.writeFiles(root, {
    "adjacent.json": '{"files":["src/a.ts"]}',
    "broken/package.json": "{",
    "broken/tsconfig.json": '{"files":["../src/a.ts"]}',
    "node_modules/hosts/compile": "a transform host",
    "node_modules/hosts/tsc": "the compiler",
    "node_modules/hosts/ttsc": "the compiler host",
    "src/a.ts": "export const a = 1;\n",
    "tsconfig.json":
      '{"compilerOptions":{"incremental":true,"outDir":"dist","rootDir":"src"},"files":["src/a.ts"]}',
  });
  const compiler = at("node_modules/hosts/tsc");
  const plugin: ITtscLoadedNativePlugin = {
    binary: at("node_modules/hosts/compile"),
    config: { transform: "compile" },
    kind: "executable",
    name: "compile",
    reportsTypeScriptDiagnostics: false,
    source: "compile",
    stage: "transform",
  };
  const typeError =
    "src/a.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\n";

  interface IAnswer {
    error?: Error;
    signal?: NodeJS.Signals;
    status?: number;
    stderr?: string;
    stdout?: string;
  }
  const reply = (answer: IAnswer) => ({
    ...(answer.error === undefined ? {} : { error: answer.error }),
    output: [],
    pid: 7,
    signal: answer.signal ?? null,
    status:
      answer.error === undefined && answer.signal === undefined
        ? (answer.status ?? 0)
        : null,
    stderr: answer.stderr ?? "",
    stdout: answer.stdout ?? "",
  });
  const write = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };

  // 1. Plugins write into a private directory.
  let privates: string[] = [];
  let programs: string[] = [];
  const build = (
    config: string,
    answer: IAnswer = {},
    edges: BuildEdges = {},
    discovered = false,
  ) => {
    privates = [];
    programs = [];
    return compileProjectInMemory({
      binary: compiler,
      cwd: root,
      edges: {
        compiler: () => assert.fail("a plugin's build needs no other host"),
        node: () => process.execPath,
        plugins: function* () {
          return { nativePlugins: [plugin] } as unknown as ReturnType<
            typeof loadProjectPlugins
          >;
        },
        spawn: (program, args, spawned) => {
          const checks = program === compiler;
          programs.push(checks ? "tsc" : `compile ${args[0]}`);
          assert.equal(checks, args.includes("--noEmit"));
          const words = checks
            ? args
            : (JSON.parse(spawned!.env!.TTSC_TSGO_ARGS!) as string[]);
          const option = (name: string): string | undefined =>
            words.includes(name)
              ? words[words.lastIndexOf(name) + 1]
              : undefined;
          const outDir = option("--outDir")!;
          privates.push(path.dirname(outDir));
          const state = option("--tsBuildInfoFile");
          if (checks) {
            if (state !== undefined) write(state, "the state of a check");
            return reply({ status: 2, stdout: typeError });
          }
          if (answer.error === undefined) {
            const source = path.relative(
              option("--rootDir") ?? at("src"),
              at("src/a.ts"),
            );
            write(
              path.join(outDir, source.replace(/\.ts$/, ".js")),
              "built by the plugin",
            );
            if (state !== undefined) write(state, '{"version":"7"}');
          }
          return reply(answer);
        },
        ...edges,
      },
      plugins: discovered ? undefined : [plugin.config],
      tsconfig: config,
    });
  };
  /** The user's project is as it was, and the private directory is gone. */
  const untouched = (): void => {
    for (const file of ["dist", "src/a.js", "tsconfig.tsbuildinfo"])
      assert.equal(fs.existsSync(at(file)), false, file);
    for (const directory of privates) {
      assert.equal(directory, privates[0]);
      assert.equal(fs.existsSync(directory), false, directory);
    }
  };
  const unreadable = (): never => {
    throw new Error("the plugin does not build");
  };
  const whole = {
    "dist/a.js": "built by the plugin",
    "tsconfig.tsbuildinfo": '{"version":"7"}',
  };
  const ledger = new TestFailureLedger();
  for (const [name, run, ran, status, output, message] of [
    [
      "an output directory",
      () => build("tsconfig.json"),
      ["compile build"],
      0,
      whole,
      /^$/,
    ],
    [
      "outputs beside the sources",
      () => build("adjacent.json"),
      ["compile build"],
      0,
      { "src/a.js": "built by the plugin" },
      /^$/,
    ],
    [
      "a failure keeps what was emitted, and no state of its check",
      () => build("tsconfig.json", { status: 3, stderr: "rule broken\n" }),
      ["compile build", "tsc"],
      3,
      whole,
      /rule broken/,
    ],
    [
      "a killed host",
      () => build("tsconfig.json", { signal: "SIGKILL" }),
      ["compile build", "tsc"],
      1,
      whole,
      /TS2322/,
    ],
    [
      "a plugin that does not load",
      () => build("tsconfig.json", {}, { plugins: unreadable }),
      ["tsc"],
      2,
      {},
      /the plugin does not build/,
    ],
    [
      "a manifest that does not parse",
      () => build("broken/tsconfig.json", {}, { plugins: unreadable }, true),
      ["tsc"],
      2,
      {},
      /package\.json/,
    ],
  ] as [
    string,
    () => ReturnType<typeof compileProjectInMemory>,
    string[],
    number,
    Record<string, string>,
    RegExp,
  ][])
    ledger.row(name, () => {
      const { output: files, result } = run();
      assert.deepEqual(programs, ran);
      assert.equal(result.status, status);
      assert.deepEqual(files, output);
      assert.match(result.stderr, message);
      // The project's own error stands beside the plugin's.
      assert.equal(
        result.diagnostics.some(({ code }) => code === 2322),
        ran.includes("tsc"),
      );
      untouched();
    });
  ledger.row("a host that does not start", () => {
    assert.throws(
      () => build("tsconfig.json", { error: new Error("ENOENT") }),
      /failed to spawn .*compile: ENOENT/,
    );
    assert.equal(privates.length, 1);
    untouched();
  });
  ledger.throwIfFailed("a compile through a plugin ended wrong");

  // 2. The private directory cannot be removed.
  const refused = new Error("the directory is in use");
  const refusing: BuildEdges = {
    remove: (directory) => {
      fs.rmSync(directory, { force: true, recursive: true });
      throw refused;
    },
  };
  assert.throws(
    () => build("tsconfig.json", {}, refusing),
    (error) => error === refused,
  );
  for (const [name, answer, held] of [
    [
      "a failed status",
      { status: 3 },
      (cause: any) => {
        assert.equal(cause.result.status, 3);
        assert.deepEqual(cause.output, whole);
      },
    ],
    [
      "an error beside a passed status",
      { stdout: typeError },
      (cause: any) => {
        assert.equal(cause.result.status, 0);
        assert.equal(cause.result.diagnostics[0].code, 2322);
      },
    ],
    [
      "an exception",
      { error: new Error("ENOENT") },
      (cause: any) => assert.match(cause.message, /ENOENT/),
    ],
  ] as [string, IAnswer, (cause: unknown) => void][])
    ledger.row(`${name}, then a refused removal`, () =>
      assert.throws(
        () => build("tsconfig.json", answer, refusing),
        (error) => {
          assert.ok(error instanceof AggregateError);
          assert.deepEqual(error.errors, [error.cause, refused]);
          held(error.cause);
          return true;
        },
      ),
    );
  ledger.throwIfFailed("a refused removal hid how the build ended");

  // 3. Without plugins ttsc's own host answers with the outputs.
  const envelope = {
    checkedFiles: 1,
    diagnostics: [],
    output: { "dist/a.js": "built by the host" },
    programFiles: [at("src/a.ts")],
  };
  const compile = (
    answer: IAnswer = {},
    options: Partial<Parameters<typeof compileProjectInMemory>[0]> = {},
  ) => {
    const caches: (string | undefined)[] = [];
    const requests: (readonly string[])[] = [];
    const { output, result } = compileProjectInMemory({
      cwd: at("src"),
      edges: {
        compiler: (request) => {
          assert.equal(request.cacheBaseDir, root);
          caches.push(request.cacheDir);
          return at("node_modules/hosts/ttsc");
        },
        plugins: () => assert.fail("no plugin is loaded"),
        remove: () => assert.fail("no directory is made"),
        spawn: (program, args, spawned) => {
          assert.equal(program, at("node_modules/hosts/ttsc"));
          assert.equal(spawned!.cwd, root);
          assert.equal(spawned!.env!.TTSC_BATCH, "1");
          requests.push(args);
          return reply({ stdout: JSON.stringify(envelope), ...answer });
        },
      },
      plugins: false,
      tsconfig: at("tsconfig.json"),
      ...options,
    });
    assert.equal(caches.length, 1);
    assert.equal(requests.length, 1);
    return { cache: caches[0], output, request: requests[0], result };
  };
  const request = [
    "api-compile",
    "--cwd",
    root,
    "--tsconfig",
    at("tsconfig.json"),
  ];
  const passed = compile();
  assert.deepEqual(passed.request, request);
  assert.deepEqual(passed.output, envelope.output);
  assert.deepEqual(
    [
      passed.result.status,
      passed.result.processCompletedNormally,
      passed.result.checkedFiles,
      passed.result.programFiles,
    ],
    [0, true, 1, envelope.programFiles],
  );
  assert.deepEqual(compile({}, { incrementalEmit: true }).request, [
    ...request,
    "--incremental-emit",
  ]);
  const env = { TTSC_CACHE_DIR: at("from-env") };
  assert.equal(compile({}, { env }).cache, at("from-env"));
  assert.equal(
    compile({}, { cacheDir: at("asked"), env }).cache,
    at("asked"),
    "a request wins over the environment",
  );
  for (const [answer, status, completed] of [
    [{ status: 2, stderr: "why" }, 2, true],
    [{ signal: "SIGKILL" }, 1, false],
  ] as [IAnswer, number, boolean][])
    ledger.row(`a host that ends with ${JSON.stringify(answer)}`, () => {
      const { output, result } = compile(answer);
      assert.deepEqual(output, envelope.output);
      assert.equal(result.status, status);
      assert.equal(result.processCompletedNormally, completed);
      assert.equal(result.stderr, answer.stderr ?? "");
    });
  const emitted = at("dist/a.js");
  const owned = (emittedSources: unknown) =>
    compile({ stdout: JSON.stringify({ ...envelope, emittedSources }) });
  assert.equal(owned({ [emitted]: [at("src/a.ts")] }).result.status, 0);
  for (const sources of [
    null,
    [],
    { "dist/a.js": [at("src/a.ts")] },
    { [emitted]: at("src/a.ts") },
    { [emitted]: ["src/a.ts"] },
    { [emitted]: [1] },
  ])
    ledger.row(`emitted sources ${JSON.stringify(sources)}`, () =>
      assert.throws(() => owned(sources), /returned invalid emit provenance/),
    );
  ledger.throwIfFailed("an answer of ttsc's own host was read wrong");
  assert.throws(
    () => compile({ error: new Error("ENOENT") }),
    /failed to spawn native compiler host .*ttsc: ENOENT/,
  );
}
