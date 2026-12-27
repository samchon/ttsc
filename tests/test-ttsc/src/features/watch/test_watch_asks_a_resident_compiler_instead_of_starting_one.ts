import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ResidentCheckProcessOptions } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessOptions";
import type { ResidentCheckRequest } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckRequest";
import type { ResidentCheckResult } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckResult";
import { CompilerInputs } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerInputs";
import type { ResidentCheckWatchChange } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import { ResidentCheckWatchSession } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchSession";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestProject } from "../../../../utils/src/TestProject";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";

/**
 * Verifies that a watch asks one resident host for every run of the installed
 * compiler, and starts the compiler only where no host can stand for it.
 *
 * Such a project loaded its whole Program again for an edit of one line, while
 * `tsc --watch` answers from the Program it holds (samchon/ttsc#2601). The host
 * writes outputs from what it was told, so a change it never heard of, or a
 * second writer it does not know, leaves a stale output.
 *
 * 1. Check the compiler's arguments, reports and pending edits with and without a
 *    check plugin. Switch workspace owners and compiler arguments.
 * 2. Decline or fail a request and verify fallback, including invalidation of
 *    private emit state (#2765). Check unsupported selections (#2902).
 * 3. Replace the installed compiler, count the probes that prove its identity
 *    (#2729) and keep the chosen host across idle periods (#2893).
 * 4. Delay or reject a writer's exit before replacement or fallback. Retire a
 *    cycle during a handoff. No writer or lookup may outlive it (#3423).
 *
 * @evidence contracts/testing.md#behavioral-verification The production session, plan and build policy run whole cycles over an installed package; processes, the plugin load and their answers are supplied and recorded.
 * @evidence contracts/testing.md#independent-expectations Each command follows from the edits and compiler arguments. Only the supplied host can signal exit, so a new writer before that signal violates exclusive ownership.
 * @evidence contracts/testing.md#distinguishing-cases Command counts distinguish certified and uncertified edits after host failure. Other cases cover checks and emits, changing workspace owners, unsupported requests, replaced installations, idle periods, failed exits and disposal during a handoff.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over test-owned projects; no compiler, host or plugin build starts.
 */
export async function test_watch_asks_a_resident_compiler_instead_of_starting_one(): Promise<void> {
  type Reply = Partial<ResidentCheckResult> | Error;
  const broken =
    "src/index.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\n";
  const platform = `typescript-${process.platform}-${process.arch}`;
  const executable = process.platform === "win32" ? "tsc.exe" : "tsc";
  const hostName =
    process.platform === "win32" ? "ttsc-compile.exe" : "ttsc-compile";
  const edited = 'tsc {"changed":["index.ts"]}';

  const open = (
    props: {
      compilerOptions?: Record<string, unknown>;
      exit?: () => Promise<void>;
      host?: "none";
      manifest?: Record<string, unknown>;
      plugins?: "lint";
      requested?: () => void;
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
    const text = (request: ResidentCheckRequest): string =>
      JSON.stringify(request, (_key, value: unknown) =>
        typeof value === "string" ? path.basename(value) : value,
      );
    const session = new ResidentCheckWatchSession(undefined, {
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
        let exit: Promise<void> | undefined;
        const end = (): Promise<void> => {
          if (exit !== undefined) return exit;
          const record = (): void => {
            log.push(`${name} ends`);
          };
          if (props.exit) exit = props.exit().then(record);
          else {
            record();
            exit = Promise.resolve();
          }
          return exit;
        };
        return {
          close: end,
          dispose: end,
          request: async (request) => {
            log.push(`${name} ${text(request)}`);
            props.requested?.();
            const reply = replies.get(name)?.shift() ?? {};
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
          waitForExit: () => {
            assert.ok(exit);
            return exit;
          },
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
    });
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
      dispose: () => session.dispose(),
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

  // Two hosts never write the same outputs.
  const premature = "a replacement started before the compiler exited";
  const member = open({
    workspace: true,
    exit: () => new Promise<void>((resolve) => setImmediate(resolve)),
  });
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
    assert.deepEqual(await save(), [edited, "tsc ends"], premature);
    assert.ok(
      member.log.indexOf("tsc ends") < member.log.indexOf("engine starts"),
      premature,
    );
    // A host that answered and ended in one cycle is not asked after it.
    const steps = member.log.length;
    assert.equal(await member.lookups(), undefined);
    assert.equal(member.log.length, steps, member.log.join("\n"));
    assert.deepEqual(await save(), []);
    member.setProgram([member.index]);
    assert.deepEqual(await save(), []);
    assert.deepEqual(await save(), ["tsc starts", "tsc {}"]);
    assert.ok(member.log.includes("engine ends"));
    assert.ok(
      member.log.indexOf("engine ends") < member.log.indexOf("tsc starts"),
    );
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
    // A failed run repeating the host's whole list needs no independent
    // listing after a certified edit (#3532).
    moved.answer("tsc", new Error("pipe closed"));
    moved.setStatus(1);
    const fallen = await moved.run(
      { changed: [moved.index], complete: true },
      { outDir: "other" },
    );
    assert.deepEqual(moved.log, [
      'tsc {"changed":["index.ts"],"complete":true}',
      "tsc ends",
      "compile",
    ]);
    assert.deepEqual(fallen.programFiles, [moved.index, moved.other]);
    moved.answer("tsc", { declined: true });
    const uncertain = await moved.run(
      { changed: [moved.index] },
      { outDir: "other" },
    );
    assert.deepEqual(moved.log, [
      "tsc starts",
      "tsc {}",
      "tsc ends",
      "compile",
      "list",
    ]);
    assert.equal(uncertain.programFiles, undefined);
  } finally {
    await moved.close();
  }

  // 2. The compiler answers whatever its host does not.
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

  // 3. A host never answers for a compiler installed after it.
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

  // The hosts stay however long the watch rests.
  const rested = open({ plugins: "lint" });
  const saved = ['lint {"changed":["index.ts"]}', edited];
  try {
    // A host once offered to end and leave its state, and the watch took it up
    // after five minutes.
    const offer = { answersLeave: true, left: "state", status: 0 };
    rested.answer("tsc", offer, offer, offer);
    let steps = await rested.steps({});
    for (const rest of ["the first rest", "the second rest"]) {
      expireAllTimers();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(rested.log, steps, rest);
      steps = await rested.steps({ changed: [rested.index] });
      assert.deepEqual(steps, saved, rest);
    }
    assert.equal(rested.starts.length, 1);
  } finally {
    await rested.close();
  }
  assert.deepEqual(rested.log, [...saved, "lint ends", "tsc ends"]);

  // 4. Disposal only requests exit. Another writer must wait for confirmation.
  for (const action of ["replace", "decline", "close", "reject"] as const) {
    const stopping = Promise.withResolvers<void>();
    const exited = Promise.withResolvers<void>();
    const session = open({
      exit: () => {
        stopping.resolve();
        return exited.promise;
      },
    });
    const decline = action === "decline";
    if (decline) session.answer("tsc", { declined: true });
    else await session.run({});
    const next = session.run({}, { outDir: "other" });
    await Promise.race([stopping.promise, next]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(
      session.log,
      decline ? ["tsc starts", "tsc {}"] : [],
      premature,
    );
    const closing = action === "close" ? session.close() : undefined;
    if (action === "reject") {
      exited.reject(new Error("unconfirmed compiler exit"));
      await assert.rejects(next, /unconfirmed compiler exit/);
      await assert.rejects(session.run({}), /unconfirmed compiler exit/);
      await assert.rejects(session.close(), /retirement failed/);
      assert.deepEqual(session.log, []);
    } else {
      exited.resolve();
      if (closing) {
        await assert.rejects(next, /session closed/);
        await closing;
        assert.deepEqual(session.log, ["tsc ends"]);
      } else {
        await next;
        assert.deepEqual(
          session.log,
          decline
            ? ["tsc starts", "tsc {}", "tsc ends", "compile"]
            : ["tsc ends", "tsc starts", "tsc {}"],
        );
        await session.close();
      }
    }
  }

  // The workspace plan publishes its inputs before the one-shot compiler runs.
  const listed = open({ compilerOptions: { listEmittedFiles: true } });
  try {
    await assert.rejects(
      listed.run({}, { onWorkspaceInputs: listed.dispose }),
      /cycle retired/,
    );
    assert.deepEqual(listed.log, [], "a retired cycle started its fallback");
    assert.deepEqual(await listed.steps({}), ["compile"]);
  } finally {
    await listed.close();
  }

  // Queue shutdown before the resolved reply reaches the session.
  let closing: Promise<void> | undefined;
  const late = open({
    plugins: "lint",
    requested: () =>
      queueMicrotask(() => {
        closing ??= late.close();
      }),
  });
  late.answer("lint", { answersLookups: true });
  try {
    await assert.rejects(late.run({}), /session closed/);
    assert.ok(closing);
  } finally {
    await late.close();
  }
  const calls = late.log.length;
  await late.lookups();
  assert.equal(late.log.length, calls, "a queued reply restored a closed host");
}
