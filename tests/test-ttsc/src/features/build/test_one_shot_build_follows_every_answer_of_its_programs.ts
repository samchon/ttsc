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
import { signDiagnosticsReceipt } from "../../internal/signDiagnosticsReceipt";

/**
 * Verifies which programs a one-shot build runs, in which order, and what it
 * makes of every way each can end.
 *
 * A build that goes on after a failed check writes outputs of a broken project,
 * one that stops without the compiler's own errors hides them, and one that
 * checks twice doubles the time of every build.
 *
 * 1. Run each population of plugins with and without emit; every program passes.
 * 2. End each program in failure, with and without the receipt that says it
 *    reported the whole Program, by a signal, and by a refused start. Ask for
 *    the files the rules read, and run a flag that needs no project. Fail a
 *    project that the check hands on.
 * 3. Read the compiler's report: diagnostics, and the emitted files a verbose
 *    build lists but a quiet one hides.
 *
 * @evidence contracts/testing.md#behavioral-verification The production build runs whole, from project selection to the merged result; the programs and the plugin load are supplied and record each request.
 * @evidence contracts/testing.md#independent-expectations The programs of each row follow from the authored answers. Receipts are signed here as the native driver signs them.
 * @evidence contracts/testing.md#distinguishing-cases A check that reports TypeScript errors and one that does not, transforms, both, none; analysis, emit and format; passed, failed, reported, unreported, forged, killed and unstarted.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no program starts.
 */
export function test_one_shot_build_follows_every_answer_of_its_programs(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-one-shot-"));
  const at = (...parts: string[]): string => path.join(root, ...parts);
  TestProject.writeFiles(root, {
    "tsconfig.json": '{"compilerOptions":{"outDir":"dist"},"include":["src"]}',
    "src/a.ts": "export {};\n",
  });
  const executable = (name: string): string => {
    fs.writeFileSync(at(name), "");
    return at(name);
  };
  const compiler = executable("tsc");
  const plugin = (
    name: string,
    stage: ITtscLoadedNativePlugin["stage"],
    reportsTypeScriptDiagnostics = false,
  ): ITtscLoadedNativePlugin => ({
    binary: executable(name),
    config: { transform: name },
    kind: "executable",
    name,
    reportsTypeScriptDiagnostics,
    source: name,
    stage,
  });
  const lint = plugin("lint", "check", true);
  const audit = plugin("audit", "check");
  const compile = plugin("compile", "transform");
  const inside: ITtscLoadedNativePlugin = { ...lint, linkedCheck: true };
  const banner: ITtscLoadedNativePlugin = {
    ...plugin("banner", "transform"),
    kind: "linked",
  };

  type Answer = {
    error?: Error;
    /** What a check that reports its inputs writes beside its answer. */
    observations?: object;
    /** The receipt of a whole report, or one signed for another process. */
    receipt?: "own" | "foreign";
    signal?: NodeJS.Signals;
    status?: number;
    stderr?: string;
    stdout?: string;
  };
  let log: string[] = [];
  /** What the load hears about building the check's own host. */
  let spared: boolean | undefined;
  const build = (
    plugins: ITtscLoadedNativePlugin[],
    options: RunBuildOptions,
    answers: Record<string, Answer> = {},
    unloadable?: Error,
  ) => {
    log = [];
    spared = undefined;
    const edges: BuildEdges = {
      node: () => process.execPath,
      plugins: function* (request) {
        assert.equal(
          request.checksOnly,
          options.format === true,
          "only a format needs no transform host",
        );
        if (unloadable !== undefined) throw unloadable;
        const spares = request.skipStandaloneCheck;
        if (typeof spares === "function") spared = spares(plugins);
        return { nativePlugins: plugins } as unknown as ReturnType<
          typeof loadProjectPlugins
        >;
      },
      resident: () => assert.fail("a one-shot build keeps no host"),
      spawn: (binary, args, spawned) => {
        const has = (flag: string) => args.includes(flag);
        const verb =
          binary !== compiler
            ? args[0]!
            : args[args.lastIndexOf("--noEmit") + 1] === "false" ||
                !has("--noEmit")
              ? [
                  "emit",
                  ...(has("--noEmitOnError") ? ["guarded"] : []),
                  ...(has("--noCheck") ? ["unchecked"] : []),
                ].join(" ")
              : "check";
        const request = `${path.basename(binary)} ${verb}`;
        log.push(request);
        assert.equal(spawned?.cwd, root, request);
        if (binary === compiler)
          assert.deepEqual(args.slice(0, 2), ["-p", at("tsconfig.json")]);
        const answer = answers[request] ?? {};
        const env = spawned!.env!;
        const record = "--check-observations-json=";
        const file = args.find((arg) => arg.startsWith(record));
        if (file !== undefined)
          fs.writeFileSync(
            file.slice(record.length),
            JSON.stringify(answer.observations),
          );
        const receipt =
          answer.receipt === undefined
            ? ""
            : signDiagnosticsReceipt(
                args,
                env,
                answer.receipt === "own" ? 7 : 8,
              );
        const ended = answer.error === undefined && answer.signal === undefined;
        return {
          ...(answer.error === undefined ? {} : { error: answer.error }),
          output: [],
          pid: 7,
          signal: answer.signal ?? null,
          status: ended ? (answer.status ?? 0) : null,
          stderr: (answer.stderr ?? "") + receipt,
          stdout: answer.stdout ?? "",
        };
      },
    };
    return runBuild({
      binary: compiler,
      cwd: root,
      edges,
      plugins: plugins.map(({ config }) => config),
      quiet: true,
      tsconfig: at("tsconfig.json"),
      ...options,
    });
  };

  const emit: RunBuildOptions = { emit: true };
  const analyze: RunBuildOptions = { emit: false };
  const format: RunBuildOptions = { emit: false, format: true };
  const whole: Answer = { receipt: "own" };
  const typeError =
    "src/a.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.\n";
  const broken: Answer = { status: 2, stdout: typeError };
  const ledger = new TestFailureLedger();
  // A run gives these up. After any other failure it may use what was emitted.
  const rejected = [
    "a fix that leaves errors builds nothing",
    "a fix that reported every error is not checked again",
    "a whole failed check",
    "a failed check without a receipt",
    "a killed check, whatever it reported",
    "the second check fails",
    "a failed format",
    "a failed check inside the transform's host",
  ];
  for (const [name, plugins, options, answers, programs, status] of [
    // 1. Every program passes.
    ["compiler alone", [], emit, {}, ["tsc emit guarded"], 0],
    ["analysis alone", [], analyze, {}, ["tsc check"], 0],
    ["nothing to format", [], format, {}, [], 0],
    [
      "a whole check spares the emit its own",
      [lint],
      emit,
      { "lint check": whole },
      ["lint check", "tsc emit unchecked"],
      0,
    ],
    [
      "an emit after a check without a receipt checks itself",
      [lint],
      emit,
      {},
      ["lint check", "tsc emit guarded"],
      0,
    ],
    [
      "a receipt of another process counts for nothing",
      [lint],
      emit,
      { "lint check": { receipt: "foreign" } },
      ["lint check", "tsc emit guarded"],
      0,
    ],
    ["analysis by the check", [lint], analyze, {}, ["lint check"], 0],
    [
      "a check without TypeScript errors",
      [audit],
      emit,
      {},
      ["audit check", "tsc emit guarded"],
      0,
    ],
    [
      "analysis beside it",
      [audit],
      analyze,
      {},
      ["audit check", "tsc check"],
      0,
    ],
    ["a transform emits", [compile], emit, {}, ["compile build"], 0],
    ["a transform analyzes", [compile], analyze, {}, ["compile check"], 0],
    [
      "checks come before the transform",
      [lint, audit, compile],
      emit,
      {},
      ["lint check", "audit check", "compile build"],
      0,
    ],
    [
      "a check inside the transform's host",
      [inside, banner],
      analyze,
      {},
      ["banner check"],
      0,
    ],
    ["format writes and ends", [lint, compile], format, {}, ["lint format"], 0],
    [
      "fix edits, then builds",
      [lint],
      { emit: true, fix: true },
      {},
      ["lint fix", "tsc emit guarded"],
      0,
    ],
    [
      "a fix that leaves errors builds nothing",
      [lint],
      { emit: true, fix: true },
      { "lint fix": { status: 3 } },
      ["lint fix", "tsc check"],
      3,
    ],
    [
      "a fix that reported every error is not checked again",
      [lint],
      { emit: true, fix: true },
      { "lint fix": { ...whole, status: 3 } },
      ["lint fix"],
      3,
    ],
    [
      "a fix that reported none spares the emit its own check",
      [lint],
      { emit: true, fix: true },
      { "lint fix": whole },
      ["lint fix", "tsc emit unchecked"],
      0,
    ],
    [
      "a report is stale once a later fix may have written",
      [lint, audit],
      { emit: true, fix: true },
      { "lint fix": whole },
      ["lint fix", "audit fix", "tsc emit guarded"],
      0,
    ],
    [
      "an error that later fix brought in",
      [lint, audit],
      { emit: true, fix: true },
      { "lint fix": whole, "tsc emit guarded": broken },
      ["lint fix", "audit fix", "tsc emit guarded"],
      2,
    ],
    // 2. One program fails. Nothing is written after it.
    [
      "the compiler's errors",
      [],
      emit,
      { "tsc emit guarded": broken },
      ["tsc emit guarded"],
      2,
    ],
    [
      "a whole failed check",
      [lint, audit, compile],
      emit,
      { "lint check": { ...whole, status: 3 } },
      ["lint check"],
      3,
    ],
    [
      "a failed check without a receipt",
      [lint, audit, compile],
      emit,
      { "lint check": { status: 3 } },
      ["lint check", "tsc check"],
      3,
    ],
    [
      "a killed check, whatever it reported",
      [lint],
      analyze,
      { "lint check": { ...whole, signal: "SIGKILL" } },
      ["lint check", "tsc check"],
      1,
    ],
    [
      "the second check fails",
      [lint, audit],
      analyze,
      { "audit check": { ...whole, status: 4 } },
      ["lint check", "audit check"],
      4,
    ],
    [
      "the compiler finds what the check does not report",
      [audit],
      emit,
      { "tsc emit guarded": broken },
      ["audit check", "tsc emit guarded"],
      2,
    ],
    [
      "a failed check inside the transform's host",
      [inside, banner],
      analyze,
      { "banner check": { ...whole, status: 3 } },
      ["banner check"],
      3,
    ],
    [
      "a failed transform with a receipt",
      [compile],
      emit,
      { "compile build": { ...whole, status: 5 } },
      ["compile build"],
      5,
    ],
    [
      "a failed transform without one",
      [compile],
      emit,
      { "compile build": { status: 5 } },
      ["compile build", "tsc check"],
      5,
    ],
    [
      "a failed format",
      [lint],
      format,
      { "lint format": { status: 6 } },
      ["lint format"],
      6,
    ],
  ] as [
    string,
    ITtscLoadedNativePlugin[],
    RunBuildOptions,
    Record<string, Answer>,
    string[],
    number,
  ][])
    ledger.row(name, () => {
      const result = build(plugins, options, answers);
      assert.deepEqual(log, programs);
      assert.equal(result.status, status);
      assert.equal(result.checkFailed === true, rejected.includes(name));
      // Only a check inside another host needs no host of its own built.
      if (plugins.length !== 0)
        assert.equal(spared, programs.includes("banner check"));
    });

  // Plugins that do not load end the build. The compiler still checks.
  ledger.row("a load that fails", () => {
    const answers = { "tsc check": broken };
    const result = build([lint], emit, answers, new Error("no such plugin"));
    assert.deepEqual(log, ["tsc check"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /no such plugin/);
    assert.match(result.stdout + result.stderr, /TS2322/);
  });
  // Nobody knows which project an unread response file selects, so a compiler
  // that found nothing wrong with it proves nothing about this one.
  for (const [file, status, words, message] of [
    [
      "@absent.rsp",
      0,
      "",
      /^ttsc: compiler project selection unavailable: .*ENOENT/,
    ],
    ["@src", 0, "", /selection unavailable: .*is not a regular file/],
    ["@absent.rsp", 1, "error TS6050: Unable to open file.\n", /^error TS6050/],
  ] as const)
    ledger.row(`${file} unread and compiler status ${status}`, () => {
      const result = build(
        [lint],
        { ...emit, passthrough: [file] },
        { "tsc emit": { status, stderr: words } },
      );
      assert.deepEqual(log, ["tsc emit"], "no plugin is loaded for it");
      assert.equal(result.status, status === 0 ? 2 : status);
      assert.match(result.stderr, message);
    });

  // The check hands a project of the workspace on, and nothing is emitted
  // before that one passed too.
  const delegating: ITtscLoadedNativePlugin = {
    ...lint,
    capabilities: { checkObservations: true, workspaceProjectChecks: true },
  };
  const peer = at("peer", "tsconfig.json");
  for (const [status, programs] of [
    [0, ["lint check", "tsc emit guarded"]],
    [4, ["lint check"]],
  ] as const)
    ledger.row(`a project handed on ends in ${status}`, () => {
      const asked: (readonly string[])[] = [];
      const result = build(
        [delegating],
        {
          ...emit,
          checkWorkspaceProjects: (_config, configs) => {
            asked.push(configs);
            return { diagnostics: [], status, stderr: "", stdout: "" };
          },
        },
        {
          "lint check": {
            observations: {
              hostInputHashes: {},
              hostInputRealpaths: {},
              hostInputs: [],
              workspaceConfigs: [peer],
            },
          },
        },
      );
      assert.deepEqual(asked, [[peer]]);
      assert.deepEqual(log, programs);
      assert.equal(result.status, status);
      assert.equal(result.checkFailed === true, status !== 0);
    });

  // Of a failure without a receipt, both the plugin's words and the compiler's
  // own errors reach the user, and no error twice.
  const both = build([lint], analyze, {
    "lint check": { status: 3, stderr: `rule broken\n${typeError}` },
    "tsc check": {
      status: 2,
      stdout: `${typeError}src/a.ts(1,2): error TS1005: ';' expected.\n`,
    },
  });
  assert.equal(both.status, 3);
  assert.match(both.stderr, /rule broken/);
  assert.deepEqual(
    both.diagnostics.map(({ code }) => code),
    [2322, 1005],
  );

  for (const [request, plugins, message] of [
    ["tsc emit guarded", [], /ttsc\.build: failed to spawn .*tsc: ENOENT/],
    ["lint check", [lint], /ttsc\.check: failed to spawn .*lint: ENOENT/],
    [
      "compile build",
      [compile],
      /ttsc\.build: failed to spawn .*compile: ENOENT/,
    ],
  ] as [string, ITtscLoadedNativePlugin[], RegExp][])
    ledger.row(`${request} does not start`, () => {
      const refused = { [request]: { error: new Error("ENOENT") } };
      assert.throws(() => build(plugins, emit, refused), message);
      assert.deepEqual(log, [request]);
    });

  // A watching caller first learns the files the rules read.
  const reading = { ...lint, capabilities: { projectInputs: true } };
  const spec = at("docs", "spec.md");
  let reported: readonly string[] = [];
  const watched: RunBuildOptions = {
    ...emit,
    onProjectInputs: (inputs) => {
      reported = inputs.files;
    },
  };
  build([reading, audit], watched, {
    "lint project-inputs": {
      stdout: JSON.stringify({ files: [spec], globs: [], root }),
    },
  });
  assert.deepEqual(reported, [spec]);
  assert.deepEqual(log.slice(0, 2), ["lint project-inputs", "lint check"]);
  for (const [answer, message] of [
    [
      { error: new Error("ENOENT") },
      /ttsc\.project-inputs: failed to spawn .*lint: ENOENT/,
    ],
    [{ status: 1, stderr: "why" }, /ttsc\.project-inputs: lint failed: why$/],
    [{ status: 1, stdout: "why" }, /ttsc\.project-inputs: lint failed: why$/],
    [{ signal: "SIGKILL" }, /ttsc\.project-inputs: lint failed$/],
    [{ stdout: "{" }, /./],
  ] as [Answer, RegExp][])
    ledger.row(`project inputs refused by ${message}`, () => {
      assert.throws(
        () => build([reading], watched, { "lint project-inputs": answer }),
        message,
      );
      assert.deepEqual(log, ["lint project-inputs"], "nothing is built then");
    });

  // `--init` and its like need no project; every other request does.
  const outside = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-no-project-"),
  );
  let started: string[][] = [];
  const bare = (
    passthrough: string[],
    answer: Answer = {},
    tsconfig?: string,
  ) => {
    started = [];
    return runBuild({
      binary: compiler,
      cwd: outside,
      edges: {
        plugins: () => assert.fail("no project, no plugins"),
        spawn: (binary, args, spawned) => {
          started.push([binary, String(spawned?.cwd), ...args]);
          return {
            ...(answer.error === undefined ? {} : { error: answer.error }),
            output: [],
            pid: 7,
            signal: answer.signal ?? null,
            status: answer.signal === undefined ? (answer.status ?? 0) : null,
            stderr: answer.stderr ?? "",
            stdout: answer.stdout ?? "",
          };
        },
      },
      passthrough,
      quiet: true,
      tsconfig,
    });
  };
  for (const tsconfig of [undefined, "absent.json"])
    ledger.row(`--init with the config ${tsconfig}`, () => {
      const created = bare(["--init"], { stdout: "Created\n" }, tsconfig);
      assert.deepEqual([created.status, created.stdout], [0, "Created\n"]);
      assert.deepEqual(started, [[compiler, outside, "--init"]]);
    });
  assert.equal(bare(["--all"], { status: 4 }).status, 4);
  assert.equal(bare(["--all"], { signal: "SIGKILL" }).status, 1);
  assert.throws(
    () => bare(["--init"], { error: new Error("ENOENT") }),
    /failed to spawn .*tsc: ENOENT/,
  );
  assert.throws(() => bare(["--showConfig"]));
  assert.deepEqual(started, [], "a request about a project starts nothing");
  build([], { passthrough: ["--init"] });
  assert.deepEqual(log, ["tsc emit"], "in a project the compiler decides");

  // 3. The compiler's report.
  const written: Answer = { stdout: `TSFILE: ${at("dist", "a.js")}\n` };
  const verbose = build(
    [],
    { ...emit, quiet: false },
    { "tsc emit guarded": written },
  );
  assert.deepEqual(verbose.emittedFiles, [at("dist", "a.js")]);
  assert.equal(
    verbose.stdout,
    [
      `// ttsc: tsconfig=${at("tsconfig.json")} cwd=${root} sites=0 emit=true`,
      "// ttsc: emitted=1 files",
      `  + ${path.join("dist", "a.js")}`,
      "",
    ].join("\n"),
  );
  // The compiler's statistics end without a line break.
  const measured = build(
    [],
    { ...emit, quiet: false },
    { "tsc emit guarded": { stdout: `${written.stdout}Files:  1` } },
  );
  assert.equal(measured.stdout, `Files:  1\n${verbose.stdout}`);
  const failed = build([], emit, { "tsc emit guarded": broken });
  assert.deepEqual(
    failed.diagnostics.map(({ category, code, line }) => [
      category,
      code,
      line,
    ]),
    [["error", 2322, 1]],
  );
  ledger.throwIfFailed("One-shot builds ran or answered wrongly");
}
