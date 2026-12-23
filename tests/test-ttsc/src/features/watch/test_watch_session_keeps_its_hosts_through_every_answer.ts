import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ResidentCheckProcessOptions } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessOptions";
import type { ResidentCheckProcessPool } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";
import type { ResidentCheckRequest } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckRequest";
import type { ResidentCheckResult } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckResult";
import type { BuildEdges } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildEdges";
import { ResidentCheckWatchSession } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchSession";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import type { ITtscProjectInputSnapshot } from "../../../../../packages/ttsc/src/structures/internal/ITtscProjectInputSnapshot";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies which program a watch with plugins starts, keeps, asks and replaces
 * in every cycle, whatever its hosts answer.
 *
 * A resident host holds a loaded Program, so it must hear of every change once
 * and in order. A change lost behind another plugin's failure leaves stale
 * diagnostics, and a second writer beside a host that may still run corrupts
 * outputs.
 *
 * 1. Check with two resident hosts: each starts once, the second is not asked
 *    after the first failed, and then hears both cycles' changes.
 * 2. Ask about membership: the host that reported the Program answers, and a
 *    failed question means unknown.
 * 3. Break the first host's transport: its exit is awaited, the one-shot check
 *    answers, and the next cycle starts one new host. A failure without the
 *    host's TypeScript report runs the compiler once.
 * 4. Refuse the exit: nothing follows it, in this cycle or the next.
 * 5. Publish project inputs: an equal population keeps the hosts, one that moved
 *    in any part loads the plugins and starts the hosts again. What decided the
 *    workspace's owners stays published, and one that moved asks for a cycle.
 * 6. Emit through a resident build: it hears the changes of a cycle whose check
 *    failed, the one-shot build follows only a broken transport, and other
 *    arguments end the former host.
 * 7. Emit beside a check that reports no TypeScript errors: one compiler run
 *    checks and emits in every cycle, and writes nothing on an error (#2487).
 *    Its state goes once a transform wrote the outputs.
 * 8. Check inside the host of a transform: one process answers both through a
 *    warning, an error and its repair, no compiler runs beside it, and another
 *    selected binary starts only after the former host ended.
 * 9. Fail the plugin setup: the compiler still checks, and the next cycle sets the
 *    plugins up again, whatever changed.
 * 10. Report a file a transform plugin read: every lane has it watched.
 * 11. Offer a pool: the check host that serves several projects is asked for there,
 *     with its identity and project, and no other host is. The pool starts
 *     every dedicated host too.
 * 12. Use a cached plugin: every cycle records the use, and a removed binary loads
 *     the plugins again.
 * 13. Let a one-shot check name a workspace project: the watch checks it, for a
 *     host that never stays and for one that broke.
 * 14. Fix, format, print the config or name an unreadable response file: one
 *     command runs and no host starts.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session runs whole cycles; hosts, native commands and the plugin load are supplied and record what they were asked.
 * @evidence contracts/testing.md#independent-expectations Each change's delivery, each start and each one-shot command follow from the authored answers.
 * @evidence contracts/testing.md#distinguishing-cases Success, a reported and an unreported failure, a broken transport, an unknown exit; analysis and emit; an equal and a moved input population.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no host, compiler or plugin build starts.
 */
export async function test_watch_session_keeps_its_hosts_through_every_answer(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-hosts-"),
  );
  const root = path.join(base, "project");
  const at = (...parts: string[]): string => path.join(root, ...parts);
  fs.mkdirSync(at("src"), { recursive: true });
  fs.writeFileSync(
    at("tsconfig.json"),
    JSON.stringify({ compilerOptions: { outDir: "dist" }, include: ["src"] }),
  );
  const [a, b, c] = [at("src", "a.ts"), at("src", "b.ts"), at("src", "c.ts")];
  for (const file of [a, b, c]) fs.writeFileSync(file, "export {};\n");
  // Read by a transform plugin, and absent.
  const schema = at("schema.json");
  // A workspace project whose check a host leaves to the watch.
  const sibling = path.join(base, "sibling", "tsconfig.json");
  const executable = (name: string): string => {
    const file = path.join(base, name);
    fs.writeFileSync(file, "");
    return file;
  };
  const compiler = executable("tsc");
  const plugin = (
    name: string,
    stage: ITtscLoadedNativePlugin["stage"],
    capabilities: ITtscLoadedNativePlugin["capabilities"],
    reportsTypeScriptDiagnostics = false,
  ): ITtscLoadedNativePlugin => ({
    binary: executable(name),
    capabilities,
    config: { transform: name },
    kind: "executable",
    name,
    reportsTypeScriptDiagnostics,
    source: name,
    stage,
  });
  const lint = plugin(
    "lint",
    "check",
    { residentCheck: true, residentCheckCandidates: true },
    true,
  );
  const audit = plugin("audit", "check", { residentCheck: true });
  const compile = plugin("compile", "transform", {
    residentBuild: true,
    residentCheck: true,
  });

  type Reply = Partial<ResidentCheckResult> | Error;
  /** Everything the session asked, in order. */
  const log: string[] = [];
  const text = (request: ResidentCheckRequest): string =>
    JSON.stringify(request, (_key, value: unknown) =>
      typeof value === "string" ? path.basename(value) : value,
    );
  const open = (
    plugins: ITtscLoadedNativePlugin[],
    pool?: Pick<ResidentCheckProcessPool, "acquire">,
  ) => {
    log.length = 0;
    const replies = new Map<string, Reply[]>();
    const starts: ResidentCheckProcessOptions[] = [];
    const snapshots: ITtscProjectInputSnapshot[] = [];
    let refusedExit: Error | undefined;
    let setupFailure: Error | undefined;
    const edges: BuildEdges = {
      node: () => process.execPath,
      plugins: function* () {
        log.push("load");
        if (setupFailure !== undefined) throw setupFailure;
        return { nativePlugins: plugins } as unknown as ReturnType<
          typeof loadProjectPlugins
        >;
      },
      resident: (options): ResidentCheckProcessPool.Process => {
        const name = path.basename(options.binary);
        starts.push(options);
        log.push(`${name} starts ${options.args[0]}`);
        const exit = Promise.withResolvers<void>();
        void exit.promise.catch(() => {});
        let ended = false;
        const end = (): void => {
          if (ended) return;
          ended = true;
          // A process ends some time after it was told to.
          setImmediate(() => {
            log.push(`${name} exits`);
            if (refusedExit === undefined) exit.resolve();
            else exit.reject(refusedExit);
          });
        };
        return {
          close: () => {
            end();
            return exit.promise;
          },
          dispose: end,
          request: async (request) => {
            log.push(`${name} ${text(request)}`);
            const reply = replies.get(name)?.shift() ?? {};
            if (reply instanceof Error) throw reply;
            return {
              diagnostics: [],
              status: 0,
              stderr: "",
              stdout: "",
              telemetry: {
                pid: 1,
                programLoads: 1,
                programUpdates: 0,
                reused: true,
              },
              ...reply,
            };
          },
          waitForExit: () => exit.promise,
        };
      },
      spawn: (binary, args) => {
        const verb = binary === compiler ? flags(args) : args[0];
        // The compiler's private state, which it writes and later reads again.
        const state = args.find((arg) => arg.endsWith(".tsbuildinfo"));
        const kept = state !== undefined && fs.existsSync(state);
        // A host that can report what it read does so in the file it is given.
        const report = args.find((arg) =>
          arg.startsWith(
            `--${args[0] === "check" ? "check" : "emit"}-observations-json=`,
          ),
        );
        log.push(
          `${path.basename(binary)} runs ${verb}${kept ? " again" : ""}${report === undefined ? "" : " observed"}`,
        );
        if (state !== undefined) fs.writeFileSync(state, "{}");
        if (report !== undefined)
          fs.writeFileSync(
            report.slice(report.indexOf("=") + 1),
            JSON.stringify({
              hostInputHashes: { [schema]: null },
              hostInputRealpaths: {},
              hostInputs: [schema],
              ...(args.includes("--workspace-projects")
                ? { workspaceConfigs: [sibling] }
                : {}),
            }),
          );
        return {
          output: [],
          pid: 1,
          signal: null,
          status: 0,
          stderr: "",
          stdout:
            args[0] === "project-inputs"
              ? JSON.stringify(snapshots.at(-1))
              : `${path.basename(binary)} one-shot\n`,
        };
      },
    };
    // A session with a pool has every host started there.
    const { resident, ...rest } = edges;
    const session =
      pool === undefined
        ? new ResidentCheckWatchSession(undefined, edges)
        : new ResidentCheckWatchSession(
            { ...pool, start: resident } as ResidentCheckProcessPool,
            rest,
          );
    const cycle = async (
      change: Parameters<ResidentCheckWatchSession["run"]>[1],
      options: RunBuildOptions = {},
    ) => {
      log.length = 0;
      return session.run(
        {
          binary: compiler,
          cwd: root,
          emit: false,
          plugins: plugins.map(({ config }) => config),
          quiet: true,
          tsconfig: at("tsconfig.json"),
          ...options,
        },
        change,
      );
    };
    return {
      answer: (name: string, ...next: Reply[]) => replies.set(name, next),
      cycle,
      failSetup: (error: Error | undefined) => (setupFailure = error),
      refuseExit: (error: Error | undefined) => (refusedExit = error),
      session,
      snapshots,
      starts,
    };
  };
  /** The compiler's flags that tell one kind of run from another. */
  const flags = (args: readonly string[]): string =>
    [
      args[args.indexOf("--noEmit") + 1] === "false" ? "emit" : "check",
      ...(args.includes("--noCheck") ? ["unchecked"] : []),
      ...(args.includes("--noEmitOnError") ? ["guarded"] : []),
      ...args
        .filter((arg) => arg.endsWith(".tsbuildinfo"))
        .map((arg) => path.basename(arg)),
    ].join(" ");
  const reported = { typeScriptDiagnosticsReported: true as const };

  const watch = open([lint, audit]);
  try {
    // 1. Hosts start once and hear every change.
    watch.answer("lint", { ...reported, programFiles: [a, b, c] });
    const first = await watch.cycle({});
    assert.deepEqual(first.programFiles, [a, b, c]);
    assert.deepEqual(log, [
      "load",
      "lint starts check-serve",
      "lint {}",
      "audit starts check-serve",
      "audit {}",
    ]);
    assert.deepEqual(
      watch.starts.map(({ cwd, env }) => [cwd, env.TTSC_TSGO_BINARY]),
      [
        [root, compiler],
        [root, compiler],
      ],
    );
    assert.equal(watch.starts[0]!.env.TTSC_BATCH, undefined);
    watch.answer("lint", { ...reported, status: 1, stderr: "lint error\n" });
    const failed = await watch.cycle({ changed: [a] });
    assert.equal(failed.status, 1);
    assert.equal(failed.stderr, "lint error\n");
    assert.deepEqual(log, ['lint {"changed":["a.ts"]}']);
    // A host that never declared to answer about membership is not asked.
    watch.answer("audit", { programFiles: [a] });
    await watch.cycle({ changed: [b], external: [c], invalidate: true });
    assert.deepEqual(log, [
      'lint {"changed":["b.ts"],"external":["c.ts"],"invalidate":true}',
      'audit {"changed":["a.ts","b.ts"],"external":["c.ts"],"invalidate":true}',
    ]);

    // 2. Membership is the reporting host's to tell.
    watch.answer("lint", { membership: "same" }, {}, new Error("pipe closed"));
    log.length = 0;
    assert.equal(await watch.session.membership([c]), "same");
    assert.equal(await watch.session.membership([c]), "unknown");
    assert.equal(await watch.session.membership([c]), "unknown");
    assert.deepEqual(log, Array(3).fill('lint {"candidates":["c.ts"]}'));

    // 3. One broken transport costs one one-shot check and one new host.
    watch.answer("lint", new Error("pipe closed"));
    const fallen = await watch.cycle({ changed: [a] });
    assert.equal(fallen.status, 0);
    assert.match(fallen.stdout, /lint one-shot/);
    assert.deepEqual(log, [
      'lint {"changed":["a.ts"]}',
      "lint exits",
      "lint runs check",
      'audit {"changed":["a.ts"]}',
    ]);
    assert.equal(await watch.session.membership([c]), "unknown");
    watch.answer("lint", { status: 2, stderr: "panic\n" });
    const panicked = await watch.cycle({ changed: [b] });
    assert.equal(panicked.status, 2);
    assert.match(panicked.stderr, /panic/);
    assert.deepEqual(log, [
      "lint starts check-serve",
      'lint {"changed":["b.ts"]}',
      "tsc runs check",
    ]);
    // It named no Program, so it holds none to answer from.
    log.length = 0;
    assert.equal(await watch.session.membership([c]), "unknown");
    assert.equal(log.length, 0, log.join("\n"));
    await watch.cycle({ reload: true });
    assert.deepEqual(log.splice(0, 2).sort(), ["audit exits", "lint exits"]);
    assert.deepEqual(log, [
      "load",
      "lint starts check-serve",
      "lint {}",
      "audit starts check-serve",
      "audit {}",
    ]);

    // 4. Nothing may run beside a host whose exit is unknown.
    watch.answer("lint", new Error("pipe closed"));
    watch.refuseExit(new Error("still running"));
    await assert.rejects(watch.cycle({ changed: [a] }), /still running/);
    assert.deepEqual(log, ['lint {"changed":["a.ts"]}', "lint exits"]);
    await assert.rejects(watch.cycle({ changed: [a] }), /still running/);
    assert.equal(log.length, 0, log.join("\n"));
  } finally {
    await watch.session.close().catch(() => {});
  }

  // 5. A moved population of project inputs selects the plugins again.
  const rules = open([
    {
      ...lint,
      capabilities: { ...lint.capabilities, projectInputs: true },
    },
  ]);
  try {
    const population = (...files: string[]): ITtscProjectInputSnapshot => ({
      files,
      globs: [],
      root,
    });
    const published: string[][] = [];
    const options: RunBuildOptions = {
      onProjectInputs: ({ files }) => {
        log.push("published");
        published.push(files.map((file) => path.basename(file)));
      },
    };
    rules.answer("lint", ...Array<Reply>(4).fill(reported));
    rules.snapshots.push(population(at("rules.json")));
    await rules.cycle({}, options);
    assert.deepEqual(log, [
      "load",
      "lint runs project-inputs",
      "published",
      "lint starts check-serve",
      "lint {}",
    ]);
    await rules.cycle({ changed: [a] }, options);
    assert.deepEqual(log, ['lint {"changed":["a.ts"]}']);
    await rules.cycle({ external: [at("rules.json")] }, options);
    assert.deepEqual(log, [
      "lint runs project-inputs",
      "published",
      'lint {"external":["rules.json"]}',
    ]);
    rules.snapshots.push(population(at("rules.json"), at("more.json")));
    await rules.cycle({ external: [at("rules.json")] }, options);
    assert.deepEqual(log, [
      "lint runs project-inputs",
      "published",
      "lint exits",
      "load",
      "lint runs project-inputs",
      "published",
      "lint starts check-serve",
      "lint {}",
    ]);
    assert.deepEqual(published.at(-1)!.sort(), ["more.json", "rules.json"]);
    // Each part of the population counts, though its size stays, and so does one
    // that only gains a last entry.
    let current = population(at("rules.json"), at("more.json"));
    const moves: Partial<ITtscProjectInputSnapshot>[] = [
      {
        globs: [`${at("one")}/*.md`],
        reloadDirectories: [at("one")],
        reloadDirectoryEntries: { [at("one")]: ["first"] },
        reloadFiles: [at("one.mjs")],
      },
      { files: [at("rules.json"), at("other.json")] },
      { globs: [`${at("two")}/*.md`] },
      { reloadFiles: [at("two.mjs")] },
      { reloadDirectoryEntries: { [at("one")]: ["second"] } },
      { reloadDirectoryEntries: undefined },
      { reloadDirectories: [at("two")] },
      { files: [at("rules.json"), at("other.json"), at("z.json")] },
      { globs: [`${at("two")}/*.md`, `${at("z")}/*.md`] },
      { reloadFiles: [at("two.mjs"), at("z.mjs")] },
      { reloadDirectories: [at("two"), at("z")] },
    ];
    for (const moved of moves) {
      const name = Object.keys(moved).join();
      current = { ...current, ...moved };
      rules.snapshots.push(current);
      await rules.cycle({ external: [at("rules.json")] }, options);
      assert.ok(log.includes("load"), name);
      await rules.cycle({ external: [at("rules.json")] }, options);
      assert.ok(!log.includes("load"), name);
    }
  } finally {
    await rules.session.close();
  }

  // What decided the workspace's owners is watched beside the rules' inputs.
  const owned = open([
    {
      ...lint,
      capabilities: { ...lint.capabilities, projectInputs: true },
    },
  ]);
  try {
    const [manifest, packages] = [at("pnpm-workspace.yaml"), at("packages")];
    const published: string[][] = [];
    let stale = 0;
    const options: RunBuildOptions = {
      onProjectInputs: ({ files }) => {
        published.push(files.map((file) => path.basename(file)).sort());
      },
      onStaleWatchInputs: () => {
        ++stale;
      },
    };
    const inputs = { [manifest]: "missing" };
    owned.snapshots.push({ files: [at("rules.json")], globs: [], root });
    owned.answer(
      "lint",
      { ...reported, workspaceInputs: inputs },
      { ...reported, workspaceInputs: inputs },
      // No folder lies there any more.
      {
        ...reported,
        workspaceInputs: { ...inputs, [packages]: "directory" },
      },
    );
    const both = ["pnpm-workspace.yaml", "rules.json"];
    for (const [change, expected, moved] of [
      [{}, [["rules.json"], both], 0],
      [{ delegated: true }, [], 0],
      [{ external: [at("rules.json")] }, [both], 0],
      [{ changed: [a] }, [["packages", ...both]], 1],
    ] satisfies [
      Parameters<ResidentCheckWatchSession["run"]>[1],
      string[][],
      number,
    ][]) {
      published.length = 0;
      await owned.cycle(change, options);
      assert.deepEqual(published, expected, JSON.stringify(change));
      assert.equal(stale, moved, JSON.stringify(change));
    }
  } finally {
    await owned.session.close();
  }

  // 6. The emitting host hears what a failed check kept from it.
  const emitting = open([lint, compile]);
  try {
    const emit: RunBuildOptions = { emit: true };
    emitting.answer("lint", reported, { ...reported, status: 1 }, reported);
    emitting.answer("compile", { programFiles: [a, b], stdout: "emitted\n" });
    const first = await emitting.cycle({}, emit);
    assert.equal(first.status, 0);
    assert.match(first.stdout, /emitted/);
    assert.deepEqual(log, [
      "load",
      "lint starts check-serve",
      "lint {}",
      "compile starts build-serve",
      "compile {}",
    ]);
    assert.equal(emitting.starts[1]!.env.TTSC_WATCH_WRITE_IF_CHANGED, "1");
    assert.equal(
      emitting.starts[0]!.env.TTSC_WATCH_WRITE_IF_CHANGED,
      undefined,
    );
    await emitting.cycle({ changed: [a] }, emit);
    assert.deepEqual(log, ['lint {"changed":["a.ts"]}']);
    await emitting.cycle({ changed: [b] }, emit);
    assert.deepEqual(log, [
      'lint {"changed":["b.ts"]}',
      'compile {"changed":["a.ts","b.ts"]}',
    ]);
    // One for each cycle below: an emit without a report checks by itself, and
    // its other arguments would select another host.
    emitting.answer("lint", ...Array<Reply>(4).fill(reported));
    emitting.answer("compile", new Error("pipe closed"));
    const fallen = await emitting.cycle({ changed: [c] }, emit);
    assert.match(fallen.stdout, /compile one-shot/);
    assert.deepEqual(log, [
      'lint {"changed":["c.ts"]}',
      'compile {"changed":["c.ts"]}',
      "compile exits",
      "compile runs build",
    ]);
    const replayed = await emitting.cycle({ delegated: true }, emit);
    assert.equal(replayed.status, 0);
    assert.equal(log.length, 0, "current outputs need no host");
    await emitting.cycle({ changed: [a] }, emit);
    assert.deepEqual(log.slice(1, 2), ["compile starts build-serve"]);
    // Other arguments select another host, and only one keeps a Program.
    await emitting.cycle({ changed: [b] }, { ...emit, outDir: "other" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(
      log.filter((line) => line.startsWith("compile ")),
      [
        "compile starts build-serve",
        'compile {"changed":["b.ts"]}',
        "compile exits",
      ],
    );
    await emitting.cycle({ changed: [a] }, { ...emit, outDir: "other" });
    assert.deepEqual(log, [
      'lint {"changed":["a.ts"]}',
      'compile {"changed":["a.ts"]}',
    ]);
    log.length = 0;
    await emitting.session.close();
    assert.equal(log.filter((line) => line === "compile exits").length, 1);
  } finally {
    await emitting.session.close();
  }

  // 7. One compiler run checks and emits.
  const chain = [audit];
  const plain = open(chain);
  try {
    await plain.cycle({}, { emit: true });
    assert.deepEqual(log, [
      "load",
      "audit starts check-serve",
      "audit {}",
      "tsc runs emit guarded emit.tsbuildinfo",
    ]);
    await plain.cycle({ changed: [a] }, { emit: true });
    assert.deepEqual(log, [
      'audit {"changed":["a.ts"]}',
      "tsc runs emit guarded emit.tsbuildinfo again",
    ]);
    // Its state tells nothing of the outputs a transform wrote since.
    chain.push(compile);
    await plain.cycle({ reload: true }, { emit: true });
    assert.equal(log.at(-1), "compile {}");
    chain.pop();
    await plain.cycle({ reload: true }, { emit: true });
    assert.equal(log.at(-1), "tsc runs emit guarded emit.tsbuildinfo");
  } finally {
    await plain.session.close();
  }

  // 8. One Program for both stages.
  const selected = [{ ...lint, linkedCheck: true as const }, compile];
  const shared = open(selected);
  try {
    shared.answer(
      "compile",
      { ...reported, programFiles: [a, b, c] },
      { ...reported, stderr: "warning\n" },
      { ...reported, status: 1, stderr: "error\n" },
      reported,
      new Error("pipe closed"),
    );
    const first = await shared.cycle({});
    assert.deepEqual(first.programFiles, [a, b, c]);
    assert.deepEqual(log, ["load", "compile starts check-serve", "compile {}"]);
    const { env } = shared.starts[0]!;
    assert.deepEqual(
      (JSON.parse(env.TTSC_LINKED_PLUGINS_JSON!) as { name: string }[]).map(
        ({ name }) => name,
      ),
      ["lint"],
    );
    for (const [status, stderr] of [
      [0, "warning\n"],
      [1, "error\n"],
      [0, ""],
    ] as const) {
      const result = await shared.cycle({ changed: [a] });
      assert.deepEqual([result.status, result.stderr], [status, stderr]);
      assert.deepEqual(log, ['compile {"changed":["a.ts"]}']);
    }
    const fallen = await shared.cycle({ changed: [b] });
    assert.match(fallen.stdout, /compile one-shot/);
    assert.deepEqual(log, [
      'compile {"changed":["b.ts"]}',
      "compile exits",
      "compile runs check",
    ]);
    await shared.cycle({ changed: [a] });
    selected[1] = plugin("recompiled", "transform", compile.capabilities);
    await shared.cycle({ reload: true });
    assert.deepEqual(log, [
      "compile exits",
      "load",
      "recompiled starts check-serve",
      "recompiled {}",
    ]);
  } finally {
    await shared.session.close();
  }

  // 9. A repair can lie outside everything the watch reads.
  const broken = open([lint]);
  try {
    broken.failSetup(new Error("the plugin does not link"));
    for (const change of [{}, { changed: [a] }]) {
      const failed = await broken.cycle(change);
      assert.equal(failed.status, 2);
      assert.match(failed.stderr, /the plugin does not link/);
      assert.deepEqual(log, ["load", "tsc runs check"]);
    }
    broken.failSetup(undefined);
    broken.answer("lint", reported);
    assert.equal((await broken.cycle({ changed: [a] })).status, 0);
    // A new host is told the cycle's own change, as after a broken transport.
    assert.deepEqual(log, [
      "load",
      "lint starts check-serve",
      'lint {"changed":["a.ts"]}',
    ]);
  } finally {
    await broken.session.close();
  }

  // 10. A plugin's own inputs are watched, whichever lane read them.
  const once = plugin("once", "transform", {
    checkObservations: true,
    emitObservations: true,
  });
  for (const [name, plugins, options] of [
    ["a resident emit", [compile], { emit: true }],
    ["a resident check", [compile], {}],
    ["a shared check", selected, {}],
    ["a one-shot emit", [once], { emit: true }],
    ["a one-shot check", [once], {}],
  ] satisfies [string, ITtscLoadedNativePlugin[], RunBuildOptions][]) {
    const reading = open(plugins);
    const inputs = {
      hostInputHashes: { [schema]: null },
      hostInputs: [schema],
    };
    for (const host of plugins)
      reading.answer(path.basename(host.binary), { ...reported, ...inputs });
    let watched: readonly string[] = [];
    try {
      await reading.cycle(
        {},
        {
          ...options,
          onProjectInputs: ({ files }) => {
            watched = files;
          },
        },
      );
      assert.ok(watched.includes(schema), `${name}: ${watched.join(", ")}`);
    } finally {
      await reading.session.close();
    }
  }

  // 11. Only a check host that serves several projects is shared in the pool.
  const taken: {
    key: string | undefined;
    options: ResidentCheckProcessOptions;
    project: readonly string[];
  }[] = [];
  const pool: Pick<ResidentCheckProcessPool, "acquire"> = {
    // The pool's process serves this project already.
    acquire: (key, options, project) => {
      taken.push({ key, options, project });
      return undefined;
    },
  };
  const shares = <T extends ITtscLoadedNativePlugin>(host: T): T => ({
    ...host,
    capabilities: { ...host.capabilities, residentCheckProjects: true },
  });
  const leasing = open([shares(lint), audit, shares(compile)], pool);
  const lastUsed = path.join(base, ".last-used");
  try {
    await leasing.cycle({}, { emit: true });
    assert.deepEqual(
      leasing.starts.map(({ args, binary }) => [
        path.basename(binary),
        args[0],
      ]),
      [
        ["lint", "check-serve"],
        ["audit", "check-serve"],
        ["compile", "build-serve"],
      ],
    );
    assert.equal(taken.length, 1);
    const [{ key, options, project }] = taken as [(typeof taken)[0]];
    assert.equal(options, leasing.starts[0]);
    assert.deepEqual(project, options.args.slice(1));
    const [executable, , name, env] = JSON.parse(key!) as [
      string,
      unknown,
      string,
      [string, string][],
    ];
    assert.deepEqual([executable, name], [lint.binary, "lint"]);
    assert.equal(new Map(env).get("TTSC_TSGO_BINARY"), compiler);

    // 12. A cached plugin counts as used in every cycle, and one that the cache
    // removed is loaded again.
    fs.writeFileSync(lastUsed, "");
    await leasing.cycle({ changed: [a] }, { emit: true });
    assert.match(fs.readFileSync(lastUsed, "utf8"), /^\d+\n$/);
    assert.ok(!log.includes("load"));
    fs.rmSync(audit.binary);
    await leasing.cycle({ changed: [a] }, { emit: true });
    assert.ok(log.includes("load"), log.join("\n"));
    assert.ok(log.includes("audit starts check-serve"), log.join("\n"));
  } finally {
    fs.rmSync(lastUsed, { force: true });
    fs.writeFileSync(audit.binary, "");
    await leasing.session.close();
  }

  // 13. A one-shot check delegates as a resident one does, also in its place. A
  // host that never delegates is not asked for what it read.
  for (const [residentCheck, workspaceProjectChecks] of [
    [false, true],
    [true, true],
    [false, false],
  ] as const) {
    const name = `resident: ${residentCheck}, delegates: ${workspaceProjectChecks}`;
    const lane = open([
      {
        ...lint,
        capabilities: {
          ...lint.capabilities,
          checkObservations: true,
          residentCheck,
          workspaceProjectChecks: workspaceProjectChecks || undefined,
        },
      },
    ]);
    const checked: (readonly string[])[] = [];
    try {
      lane.answer("lint", new Error("pipe closed"));
      const { status } = await lane.cycle(
        {},
        {
          checkWorkspaceProjectsAsync: async (_consumer, configs) => {
            checked.push(configs);
            return { diagnostics: [], status: 1, stderr: "", stdout: "" };
          },
        },
      );
      assert.equal(
        log.at(-1),
        `lint runs check${workspaceProjectChecks ? " observed" : ""}`,
      );
      assert.deepEqual(
        checked,
        workspaceProjectChecks ? [[sibling]] : [],
        name,
      );
      assert.equal(status, workspaceProjectChecks ? 1 : 0, name);
    } finally {
      await lane.session.close();
    }
  }

  // 14. A command that writes, only prints or cannot be read keeps no host.
  const alone = open([lint]);
  try {
    for (const [options, verb] of [
      [{ fix: true }, "lint runs fix"],
      [{ format: true }, "lint runs format"],
      [{ passthrough: ["--showConfig"] }, "lint runs check"],
    ] satisfies [RunBuildOptions, string][]) {
      await alone.cycle({ reload: true }, options);
      assert.deepEqual(log.slice(0, 2), ["load", verb]);
      assert.deepEqual(alone.starts, [], verb);
    }
    const unread = await alone.cycle(
      { reload: true },
      { emit: true, passthrough: ["@absent.rsp"] },
    );
    assert.equal(unread.status, 2);
    assert.match(unread.stderr, /project selection unavailable/);
    assert.equal(log.length, 1, log.join("\n"));
  } finally {
    await alone.session.close();
  }
}
