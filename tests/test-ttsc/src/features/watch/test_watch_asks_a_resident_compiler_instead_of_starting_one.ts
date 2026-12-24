import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ResidentCheckProcessOptions } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessOptions";
import type { ResidentCheckRequest } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckRequest";
import type { ResidentCheckResult } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckResult";
import type { BuildEdges } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildEdges";
import { CompilerInputs } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerInputs";
import type { ResidentCheckWatchChange } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import { ResidentCheckWatchSession } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchSession";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestProject } from "../../../../utils/src/TestProject";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";

/**
 * Verifies that a watch asks one resident host for every run of the installed
 * compiler, and starts the compiler only where no host can stand for it.
 *
 * Such a project loaded its whole Program again for an edit of one line, while
 * `tsc --watch` answers from the Program it holds (samchon/ttsc#2601). The host
 * writes outputs from what it was told, so a change it never heard of, or a
 * second writer it does not know, leaves a stale output.
 *
 * 1. Emit and check without a plugin: one host, started with the compiler's own
 *    arguments, hears every edit. Its errors, files and emitted files are
 *    reported as the compiler's, and a delegated change asks nothing. Emit
 *    behind a check plugin: the host also hears the edits of a cycle whose
 *    check failed, and tells whether it holds another text of a file it heard
 *    of.
 * 2. Emit a workspace project without transforms: the host answers until a source
 *    of a package with a transform joins. That package's host writes then, so
 *    the compiler's ends, and a new one starts after the source left. Select
 *    other arguments: the former host ends before the next one starts.
 * 3. Let the host decline, or end before its first answer: the compiler runs in
 *    that cycle and the next ones, until a reload. A host that ends later is
 *    replaced in the next cycle, and the compiler's own state is dropped once a
 *    host was asked, whatever it answers (samchon/ttsc#2765). Select a compiler
 *    without a package or a declared commit, select a helper without a compile
 *    host beside it (samchon/ttsc#2902), or list emitted files: no host
 *    starts.
 * 4. Install another compiler during the watch (samchon/ttsc#2729): the next edit
 *    ends the former host and starts one for the new compiler, or fails while
 *    none is installed. While no file that decided the compiler seems moved,
 *    none is looked for. Count what an edit asks the filesystem to prove its
 *    compiler: one stat for each place that decided it, at three depths of the
 *    project.
 * 5. Let five minutes pass after a cycle (samchon/ttsc#2893): a host that can
 *    leave its state does and ends, and the next cycle's host starts from it,
 *    however many edits came between. A cycle that arrives meanwhile waits. A
 *    host that stays, or that fails, leaves nothing. Other arguments, a reload
 *    and another compiler drop the state, a question starts no host, and a
 *    closed watch waits for nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session, plan and build policy run whole cycles over an installed package; processes, the plugin load and their answers are supplied and recorded.
 * @evidence contracts/testing.md#independent-expectations Each start, request and compiler run follows from the authored edits and answers, and the arguments are the compiler's command line.
 * @evidence contracts/testing.md#distinguishing-cases Emit and check, no plugin, a check plugin and a workspace, a failed check, a joined source, four ways a host cannot serve, four selections it must not, four replacements of the compiler beside unchanged ones, and a rest that ends in each answer, use and loss of the state.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over test-owned projects; no compiler, host or plugin build starts.
 */
export async function test_watch_asks_a_resident_compiler_instead_of_starting_one(): Promise<void> {
  type Answer = Partial<ResidentCheckResult> | Error;
  type Reply = Answer | Promise<Answer>;
  const broken =
    "src/index.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\n";
  const platform = `typescript-${process.platform}-${process.arch}`;
  const executable = process.platform === "win32" ? "tsc.exe" : "tsc";
  const hostName =
    process.platform === "win32" ? "ttsc-compile.exe" : "ttsc-compile";
  const edited = 'tsc {"changed":["index.ts"]}';

  const open = (
    props: {
      clock?: "own";
      compilerOptions?: Record<string, unknown>;
      host?: "none";
      manifest?: Record<string, unknown>;
      plugins?: "lint";
      workspace?: true;
    } = {},
  ) => {
    const root = TestProject.physicalPath(
      TestProject.createProject({
        "package.json": "{}",
        "tsconfig.json": JSON.stringify({
          compilerOptions: {
            outDir: "dist",
            rootDir: ".",
            ...props.compilerOptions,
          },
          include: ["src"],
        }),
        "src/index.ts": "export {};",
        "src/helper.ts": "export {};",
        "bin/custom": "",
        "bin/lint": "",
        "bin/engine": "",
        "node_modules/typescript/package.json": JSON.stringify({
          name: "typescript",
          version: "7.1.2",
          gitHead: "0123456789abcdef",
          ...props.manifest,
        }),
        [`node_modules/@typescript/${platform}/package.json`]: "{}",
        [`node_modules/@typescript/${platform}/lib/${executable}`]: "",
        ...(props.workspace === true
          ? {
              "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
              "packages/engine/package.json": "{}",
              "packages/engine/tsconfig.json": "{}",
              "packages/engine/index.ts": "export {};",
            }
          : {}),
      }),
    );
    const at = (...parts: string[]): string => path.join(root, ...parts);
    const compiler = path.join(
      at("node_modules", "@typescript", platform, "lib"),
      executable,
    );
    const helper = at("bin", "ttsc");
    const host = at("bin", hostName);
    if (props.host !== "none") fs.writeFileSync(host, "");
    const [index, other] = [at("src", "index.ts"), at("src", "helper.ts")];
    const plugin = (
      name: string,
      stage: ITtscLoadedNativePlugin["stage"],
      capabilities: ITtscLoadedNativePlugin["capabilities"],
    ): ITtscLoadedNativePlugin => ({
      binary: at("bin", name),
      capabilities,
      config: { transform: name },
      kind: "linked",
      name,
      reportsTypeScriptDiagnostics: stage === "check",
      source: name,
      stage,
    });
    const own =
      props.plugins === "lint"
        ? [plugin("lint", "check", { residentCheck: true })]
        : [];
    const engine = plugin("engine", "transform", {
      fileTransformProjects: true,
      residentBuild: true,
    });

    const log: string[] = [];
    const replies = new Map<string, Reply[]>();
    const stamped: string[] = [];
    const stamps = new Map<string, string>();
    let still = false;
    const starts: ResidentCheckProcessOptions[] = [];
    let program: readonly string[] = [index, other];
    let state: string | undefined;
    let resumed = false;
    let status = 0;
    const waits: { end: () => void; milliseconds: number }[] = [];
    const text = (request: ResidentCheckRequest): string =>
      JSON.stringify(request, (_key, value: unknown) =>
        typeof value === "string" ? path.basename(value) : value,
      );
    const edges: BuildEdges = {
      node: () => process.execPath,
      plugins: function* ({ tsconfig, workspaceOwner }) {
        if (workspaceOwner !== true)
          return { nativePlugins: own } as unknown as ReturnType<
            typeof loadProjectPlugins
          >;
        return {
          descriptorReadsDeclared: true,
          discoveryInputsComplete: true,
          hostInputHashes: {},
          hostInputRealpaths: {},
          hostInputs: [],
          project: { root: path.dirname(tsconfig!) },
          workspace: {
            environment: () => undefined,
            link: () => engine.binary,
            plugins: [engine],
          },
        } as unknown as ReturnType<typeof loadProjectPlugins>;
      },
      resident: (options) => {
        const compiles = options.binary === host;
        const name = compiles ? "tsc" : path.basename(options.binary);
        if (compiles) starts.push(options);
        log.push(`${name} starts`);
        let ended = false;
        const end = (): void => {
          if (!ended) log.push(`${name} ends`);
          ended = true;
        };
        return {
          close: async () => end(),
          dispose: end,
          request: async (request) => {
            log.push(`${name} ${text(request)}`);
            const reply = (await replies.get(name)?.shift()) ?? {};
            if (reply instanceof Error) throw reply;
            return {
              diagnostics: [],
              programFiles: [...program],
              status: 0,
              stderr: "",
              stdout: "",
              telemetry: {
                pid: 1,
                programLoads: 1,
                programUpdates: 0,
                reused: true,
              },
              ...(name === "lint"
                ? { typeScriptDiagnosticsReported: true as const }
                : {}),
              ...reply,
            };
          },
          waitForExit: async () => {},
        };
      },
      stamp: (file) => {
        stamped.push(file);
        if (!still) stamps.set(file, CompilerInputs.stamp(file));
        return stamps.get(file)!;
      },
      spawn: (_binary, args) => {
        log.push(args.includes("--listFilesOnly") ? "list" : "compile");
        const position = args.indexOf("--tsBuildInfoFile");
        if (position !== -1) {
          state = args[position + 1]!;
          resumed = fs.existsSync(state);
          fs.writeFileSync(state, "{}");
        }
        return {
          output: [],
          pid: 1,
          signal: null,
          status,
          stderr: "",
          stdout: program.map((file) => `${file}\n`).join(""),
        };
      },
    };
    const session =
      props.clock === "own"
        ? new ResidentCheckWatchSession(undefined, edges)
        : new ResidentCheckWatchSession(
            undefined,
            edges,
            (end, milliseconds) => {
              const wait = { end, milliseconds };
              waits.push(wait);
              return () => {
                if (waits.includes(wait)) waits.splice(waits.indexOf(wait), 1);
              };
            },
          );
    const run = async (
      change: ResidentCheckWatchChange,
      options: RunBuildOptions = {},
    ) => {
      log.length = stamped.length = 0;
      return session.run(
        {
          binary: compiler,
          cwd: root,
          emit: true,
          env: { TTSC_BINARY: helper },
          ...(own.length === 0
            ? {}
            : { plugins: own.map(({ config }) => config) }),
          quiet: true,
          tsconfig: at("tsconfig.json"),
          ...options,
        },
        change,
      );
    };
    return {
      answer: (name: string, ...next: Reply[]) => replies.set(name, next),
      at,
      close: () => session.close(),
      compiler,
      index,
      judgeRewrite: (file: string) => session.judgeRewrite(file),
      log,
      /** Where the last cycle's unresolved imports are looked for. */
      lookups: () => session.unresolvedLookups(),
      other,
      /** Whether the last compiler run found a state of an earlier one. */
      resumed: () => resumed,
      run,
      setProgram: (files: readonly string[]) => (program = files),
      setStatus: (next: number) => (status = next),
      /** Whether every file seems to stay as it was last seen. */
      setStill: (next: boolean) => (still = next),
      /** The files one cycle asked about to prove its compiler. */
      stamped,
      starts,
      state: () => state,
      /** What one cycle asked and started, in order. */
      steps: async (
        change: ResidentCheckWatchChange,
        options?: RunBuildOptions,
      ): Promise<string[]> => {
        await run(change, options);
        return [...log];
      },
      /** The idle periods that run now. */
      waits,
    };
  };

  // 1. No plugin: one start and one load for the whole watch.
  for (const [emit, flags] of [
    [
      true,
      [
        "--noEmit",
        "false",
        "--emitDeclarationOnly",
        "false",
        "--noEmitOnError",
      ],
    ],
    [false, ["--noEmit"]],
  ] as const) {
    const plain = open();
    const { at, index, log, other } = plain;
    try {
      const first = await plain.run({}, { emit });
      assert.deepEqual(log, ["tsc starts", "tsc {}"]);
      assert.equal(first.status, 0);
      assert.deepEqual(first.programFiles, [index, other]);
      const { args, cwd } = plain.starts[0]!;
      assert.equal(cwd, at());
      assert.deepEqual(args, [
        plain.compiler,
        "7.1.2",
        "0123456789abcdef",
        "-p",
        at("tsconfig.json"),
        ...flags,
      ]);
      for (const [change, asked] of [
        [{ changed: [index] }, edited],
        [
          { changed: [index, other], complete: true },
          'tsc {"changed":["helper.ts","index.ts"],"complete":true}',
        ],
        [
          { external: [at("types.d.ts")], invalidate: true },
          'tsc {"external":["types.d.ts"],"invalidate":true}',
        ],
      ] satisfies [ResidentCheckWatchChange, string][])
        assert.deepEqual(await plain.steps(change, { emit }), [asked]);

      plain.answer("tsc", { status: 1, stdout: broken });
      const failed = await plain.run({ changed: [index] }, { emit });
      assert.equal(failed.status, 1);
      assert.equal(failed.stderr, broken);
      assert.deepEqual(failed.programFiles, [index, other]);
      assert.deepEqual(
        failed.diagnostics.map(({ code, file, line }) => [code, file, line]),
        [[2322, index, 1]],
      );
      assert.deepEqual(log, [edited]);
      assert.deepEqual(await plain.steps({ changed: [index] }, { emit }), [
        edited,
      ]);
      assert.deepEqual(await plain.steps({ delegated: true }, { emit }), []);
    } finally {
      await plain.close();
    }
    assert.equal(log.at(-1), "tsc ends");
  }
  const verbose = open();
  try {
    const output = verbose.at("dist", "src", "index.js");
    verbose.answer("tsc", { stdout: `TSFILE: ${output}\n` });
    const { emittedFiles, stdout } = await verbose.run({}, { quiet: false });
    assert.ok(verbose.starts[0]!.args.includes("--listEmittedFiles"));
    assert.deepEqual(emittedFiles, [output]);
    assert.doesNotMatch(stdout, /TSFILE:/);
  } finally {
    await verbose.close();
  }

  // A check that fails keeps no edit from the emit.
  const linted = open({ plugins: "lint" });
  try {
    linted.answer("tsc", { answersCandidates: true });
    assert.deepEqual(await linted.steps({}), [
      "lint starts",
      "lint {}",
      "tsc starts",
      "tsc {}",
    ]);
    assert.deepEqual(await linted.steps({ changed: [linted.index] }), [
      'lint {"changed":["index.ts"]}',
      edited,
    ]);
    linted.answer("lint", { status: 1, stderr: "lint error\n" });
    assert.deepEqual(await linted.steps({ changed: [linted.index] }), [
      'lint {"changed":["index.ts"]}',
    ]);
    // The host reads that edit in the next emit, so its text of it tells nothing
    // yet (samchon/ttsc#2881).
    linted.answer("tsc", { membership: "moved" });
    assert.equal(await linted.judgeRewrite(linted.index), "unknown");
    assert.equal(await linted.judgeRewrite(linted.other), "moved");
    assert.deepEqual(await linted.steps({ changed: [linted.other] }), [
      'lint {"changed":["helper.ts"]}',
      'tsc {"changed":["helper.ts","index.ts"]}',
    ]);
    linted.answer("tsc", { membership: "moved" });
    assert.equal(await linted.judgeRewrite(linted.index), "moved");
  } finally {
    await linted.close();
  }

  // 2. Two hosts never write the same outputs.
  const member = open({ workspace: true });
  try {
    const options: RunBuildOptions = {
      onProjectInputs: () => {},
      onStaleWatchInputs: () => {},
      onWatchInputs: () => {},
    };
    const save = async (): Promise<string[]> =>
      (await member.steps({ changed: [member.index] }, options)).filter(
        (step) => !step.startsWith("engine "),
      );
    assert.deepEqual(await member.steps({}, options), [
      "list",
      "tsc starts",
      "tsc {}",
    ]);
    assert.deepEqual(await save(), [edited]);
    const joined = member.at("packages", "engine", "index.ts");
    member.setProgram([joined, member.index]);
    member.answer("tsc", { answersLookups: true });
    assert.deepEqual(await save(), [edited, "tsc ends"]);
    assert.ok(member.log.includes("engine starts"));
    // A host that answered and ended in one cycle is not asked after it.
    const steps = member.log.length;
    assert.equal(await member.lookups(), undefined);
    assert.equal(member.log.length, steps, member.log.join("\n"));
    assert.deepEqual(await save(), []);
    member.setProgram([member.index]);
    assert.deepEqual(await save(), []);
    assert.deepEqual(await save(), ["tsc starts", "tsc {}"]);
    assert.deepEqual(await save(), [edited]);
  } finally {
    await member.close();
  }

  // Other arguments are another command.
  const moved = open();
  try {
    await moved.run({});
    assert.deepEqual(
      await moved.steps({ changed: [moved.index] }, { outDir: "other" }),
      ["tsc ends", "tsc starts", "tsc {}"],
    );
    // A failed run's list counts by the end the host's answer had, without a
    // listing of its own.
    moved.answer("tsc", new Error("pipe closed"));
    moved.setStatus(1);
    const fallen = await moved.run(
      { changed: [moved.index] },
      { outDir: "other" },
    );
    assert.deepEqual(moved.log, [edited, "tsc ends", "compile"]);
    assert.deepEqual(fallen.programFiles, [moved.index, moved.other]);
  } finally {
    await moved.close();
  }

  // 3. The compiler answers whatever its host does not.
  for (const [name, reply] of [
    ["a declined command", { declined: true, programFiles: undefined }],
    ["a host that cannot start", new Error("pipe closed")],
  ] satisfies [string, Reply][]) {
    const refused = open();
    const change = { changed: [refused.index] };
    try {
      refused.answer("tsc", reply);
      const first = await refused.run({});
      const turned = ["tsc starts", "tsc {}", "tsc ends", "compile"];
      assert.deepEqual(refused.log, turned, name);
      assert.deepEqual(first.programFiles, [refused.index, refused.other]);
      assert.deepEqual(await refused.steps(change), ["compile"], name);
      assert.ok(fs.existsSync(refused.state()!), name);

      // A reload may have installed another compiler.
      assert.deepEqual(
        await refused.steps({ reload: true }),
        ["tsc starts", "tsc {}"],
        name,
      );
      assert.equal(fs.existsSync(refused.state()!), false, name);
      refused.answer("tsc", new Error("pipe closed"));
      assert.deepEqual(
        await refused.steps(change),
        [edited, "tsc ends", "compile"],
        name,
      );
      assert.deepEqual(
        await refused.steps(change),
        ["tsc starts", "tsc {}"],
        name,
      );
      assert.deepEqual(await refused.steps(change), [edited], name);

      // A host may decline after it wrote some outputs (samchon/ttsc#2765).
      refused.answer("tsc", new Error("pipe closed"), { declined: true });
      await refused.steps(change);
      assert.ok(fs.existsSync(refused.state()!), name);
      assert.deepEqual(await refused.steps(change), turned, name);
      assert.equal(refused.resumed(), false, name);
      assert.deepEqual(await refused.steps(change), ["compile"], name);
      assert.equal(refused.resumed(), true, name);
    } finally {
      await refused.close();
    }
  }

  // A host stands only for the compiler it holds and for a whole answer.
  for (const [name, props, options] of [
    ["no declared commit", { manifest: { gitHead: undefined } }, () => ({})],
    ["a helper without its compile host", { host: "none" }, () => ({})],
    [
      "a custom compiler",
      {},
      (at: (...parts: string[]) => string) => ({ binary: at("bin", "custom") }),
    ],
    [
      "a listing of emitted files",
      { compilerOptions: { listEmittedFiles: true } },
      () => ({}),
    ],
  ] satisfies [
    string,
    Parameters<typeof open>[0],
    (at: (...parts: string[]) => string) => RunBuildOptions,
  ][]) {
    const alone = open(props);
    try {
      for (const change of [{}, { changed: [alone.index] }])
        assert.deepEqual(
          await alone.steps(change, options(alone.at)),
          ["compile"],
          name,
        );
      assert.deepEqual(alone.starts, [], name);
    } finally {
      await alone.close();
    }
  }

  // 4. A host never answers for a compiler installed after it.
  const replaced = open();
  try {
    const change = { changed: [replaced.index] };
    // Each manifest is longer than the former, whatever the clock's step is.
    let padding = "";
    const install = (manifest: Record<string, unknown>): void =>
      fs.writeFileSync(
        replaced.at("node_modules", "typescript", "package.json"),
        JSON.stringify({ name: "typescript", ...manifest }) + (padding += " "),
      );
    const renewed = ["tsc ends", "tsc starts", "tsc {}"];
    await replaced.run({});
    for (const [version, gitHead] of [
      ["7.1.2", "fedcba9876543210"],
      ["7.1.3", "fedcba9876543210"],
    ] as const) {
      install({ version, gitHead });
      assert.deepEqual(await replaced.steps(change), renewed, version);
      assert.deepEqual(replaced.starts.at(-1)!.args.slice(0, 3), [
        replaced.compiler,
        version,
        gitHead,
      ]);
      assert.deepEqual(await replaced.steps(change), [edited], version);
    }

    // While no file seems moved, nothing is selected again: a selection would
    // find this one.
    replaced.setStill(true);
    install({ version: "7.1.4", gitHead: "fedcba9876543210" });
    assert.deepEqual(await replaced.steps(change), [edited]);
    replaced.setStill(false);
    assert.deepEqual(await replaced.steps(change), renewed);

    // Only the executable: its size differs whatever the clock's step is.
    fs.writeFileSync(replaced.compiler, "another");
    assert.deepEqual(await replaced.steps(change), renewed);
    assert.deepEqual(await replaced.steps(change), [edited]);

    // A package manager removes the former compiler before it writes the next.
    fs.rmSync(replaced.compiler);
    await assert.rejects(replaced.run(change), /existing absolute path/);
    assert.deepEqual(replaced.log, ["tsc ends"]);
    fs.writeFileSync(replaced.compiler, "");
    assert.deepEqual(await replaced.steps(change), ["tsc starts", "tsc {}"]);

    install({ version: "7.1.3" });
    assert.deepEqual(await replaced.steps(change), ["tsc ends", "compile"]);
  } finally {
    await replaced.close();
  }

  // A file that moves between two reads of one selection counts as moved.
  let state = "first";
  const inputs = new CompilerInputs(() => state);
  inputs.record("manifest");
  assert.equal(inputs.unchanged(), true);
  state = "second";
  inputs.record("manifest");
  assert.equal(inputs.recorded("manifest"), "first");
  assert.equal(inputs.unchanged(), false);

  // Two more for each directory below the installation, and none for a file.
  const modules = path.join("node_modules", "@typescript", platform);
  for (const levels of [["."], [".", "apps"], [".", "apps", "apps/view"]]) {
    const proved = open();
    try {
      const declare = (manifest: Record<string, unknown>): void =>
        fs.writeFileSync(
          proved.at("package.json"),
          JSON.stringify({ devDependencies: { typescript: "7" }, ...manifest }),
        );
      declare({});
      const tsconfig = proved.at(levels.at(-1)!, "tsconfig.json");
      fs.mkdirSync(path.dirname(tsconfig), { recursive: true });
      fs.writeFileSync(tsconfig, "{}");
      const expected = [
        ...levels.flatMap((level) => [
          path.join(level, "package.json"),
          path.join(level, "node_modules", "typescript", "package.json"),
        ]),
        path.join("node_modules", "typescript", modules, "package.json"),
        path.join(modules, "package.json"),
        path.join(modules, "lib", executable),
      ]
        .map((file) => proved.at(file))
        .sort();
      const change = { changed: [proved.index] };
      await proved.run({}, { tsconfig });
      for (const text of ["a save", "a save after an edited manifest"]) {
        assert.deepEqual(await proved.steps(change, { tsconfig }), [edited]);
        assert.deepEqual([...proved.stamped].sort(), expected, text);
        // The same compiler of an edited manifest keeps its host.
        declare({ name: "edited" });
        assert.deepEqual(await proved.steps(change, { tsconfig }), [edited]);
      }
    } finally {
      await proved.close();
    }
  }

  // 5. An idle watch keeps no Program.
  const period = 300_000;
  const leaves = { answersLeave: true } as const;
  const asked = 'tsc {"leave":true}';
  const cold = ["tsc starts", "tsc {}"];
  const resumed = ["tsc starts", 'tsc {"state":"first"}'];
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  /** Let the idle period pass and tell what the watch did by itself. */
  const elapse = async (
    watch: ReturnType<typeof open>,
    reply: Reply,
  ): Promise<string[]> => {
    watch.answer("tsc", reply);
    watch.log.length = 0;
    const waits = watch.waits.splice(0);
    assert.deepEqual(
      waits.map(({ milliseconds }) => milliseconds),
      [period],
    );
    waits[0]!.end();
    await turn();
    return [...watch.log];
  };
  const idle = open();
  try {
    const change: ResidentCheckWatchChange = { changed: [idle.index] };
    const save = (options?: RunBuildOptions, next = change) => {
      idle.answer("tsc", leaves);
      return idle.steps(next, options);
    };

    // A host that never said that it can leave is not asked to.
    await idle.run({});
    assert.deepEqual(idle.waits, []);

    // Every cycle begins the period again, also one that asks no host.
    assert.deepEqual(await save(), [edited]);
    assert.deepEqual(await save(), [edited]);
    assert.deepEqual(await idle.steps({ delegated: true }), []);
    assert.deepEqual(await elapse(idle, { left: "first" }), [
      asked,
      "tsc ends",
    ]);

    // No question starts a host or ends the rest.
    assert.equal(await idle.judgeRewrite(idle.index), "unknown");
    assert.equal(await idle.lookups(), undefined);
    assert.deepEqual(idle.log, [asked, "tsc ends"]);
    assert.deepEqual(idle.waits, []);
    assert.deepEqual(await save(), resumed);
    assert.deepEqual(await save(), [edited]);

    // One that has to stay is asked again only after another cycle.
    assert.deepEqual(await elapse(idle, {}), [asked]);
    assert.deepEqual(idle.waits, []);
    assert.deepEqual(await save(), [edited]);

    // The project's own build info is the state, or there is none.
    for (const reply of [{ left: "" }, new Error("pipe closed")]) {
      assert.deepEqual(await elapse(idle, reply), [asked, "tsc ends"]);
      assert.deepEqual(await save(), cold);
    }

    // A state that ends its host is not given to another one, which serves.
    await elapse(idle, { left: "first" });
    idle.answer("tsc", new Error("pipe closed"));
    assert.deepEqual(await idle.steps(change), [
      ...resumed,
      "tsc ends",
      "compile",
    ]);
    assert.deepEqual(await save(), cold);

    // The state belongs to one command of one compiler.
    await elapse(idle, { left: "first" });
    assert.deepEqual(await save({ outDir: "other" }), cold);
    await elapse(idle, { left: "first" });
    assert.deepEqual(await save({}, { ...change, reload: true }), cold);
    await elapse(idle, { left: "first" });
    fs.writeFileSync(
      idle.at("node_modules", "typescript", "package.json"),
      JSON.stringify({ name: "typescript", version: "7.1.2", gitHead: "fedc" }),
    );
    assert.deepEqual(await save(), cold);

    // A cycle that arrives meanwhile waits until the host ended.
    let leave!: (reply: Answer) => void;
    assert.deepEqual(
      await elapse(idle, new Promise<Answer>((resolve) => (leave = resolve))),
      [asked],
    );
    const waiting = save();
    await turn();
    assert.deepEqual(idle.log, []);
    leave({ left: "first" });
    assert.deepEqual(await waiting, ["tsc ends", ...resumed]);

    // A host that a closed watch ended leaves nothing.
    await elapse(idle, new Promise<Answer>((resolve) => (leave = resolve)));
    await idle.close();
    leave({ left: "first" });
    await turn();
    assert.deepEqual(idle.log, [asked, "tsc ends"]);
    assert.deepEqual(idle.waits, []);
  } finally {
    await idle.close();
  }

  // The next host loads the disk, so it is told no edit of a failed check.
  const unasked = open({ plugins: "lint" });
  try {
    unasked.answer("tsc", leaves);
    await unasked.run({});
    await elapse(unasked, { left: "first" });
    const change = { changed: [unasked.index] };
    const linting = 'lint {"changed":["index.ts"]}';
    unasked.answer("lint", { status: 1, stderr: "lint error\n" });
    assert.deepEqual(await unasked.steps(change), [linting]);
    unasked.answer("tsc", leaves);
    assert.deepEqual(await unasked.steps(change), [linting, ...resumed]);
    assert.equal(unasked.waits.length, 1);
  } finally {
    await unasked.close();
  }
  assert.deepEqual(unasked.waits, []);

  // A watch that is given no clock takes Node's.
  const timed = open({ clock: "own" });
  try {
    timed.answer("tsc", leaves, { left: "first" });
    await timed.run({});
    await expireTimer(period);
    await turn();
    assert.deepEqual(timed.log, [...cold, asked, "tsc ends"]);
  } finally {
    await timed.close();
  }
}
