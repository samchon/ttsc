import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtsxNodeOptions } from "../../../../../packages/ttsc/src/internal/TtsxNodeOptions";
import { runTtsx } from "../../../../../packages/ttsc/src/launcher/internal/runTtsx";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredLauncherProject } from "../../internal/AuthoredLauncherProject";
import { AuthoredLauncherSystem } from "../../internal/AuthoredLauncherSystem";
import type { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies the exact program ttsx starts, what it makes of every compiler
 * answer, and that it ends as its program or its own signal ended.
 *
 * The launcher stands between a compiler and a program that are both other
 * processes, so each wrong request or misread answer shows only as a program
 * that runs stale code, never runs or never ends (samchon/ttsc#2350).
 *
 * 1. Run a TypeScript entry and read the program's command, environment and
 *    manifest; run it again without a compile, then without a cache. End the
 *    program with statuses, signals and a failed start.
 * 2. Answer the compile with errors, crashes and cut-off reports, and require the
 *    next run to compile again.
 * 3. Send the launcher signals before and while the program runs, on each
 *    platform, and once more after the program ended.
 * 4. Run a JavaScript entry and refuse what no entry can run.
 *
 * @evidence contracts/testing.md#behavioral-verification The production launcher parses, prepares, starts, stores and cleans up over real files; the compiler's answers and the operating system are passed in.
 * @evidence contracts/testing.md#independent-expectations Commands, variables, exit codes and signal orders are written out, and a program reads its own code through the manifest it was given.
 * @evidence contracts/testing.md#distinguishing-cases Six ends of a program, eight bad compiler answers, four moments of a signal on two kinds of platform, stored, parked and uncached builds, and both kinds of entry are separate rows.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project and starts no process; every run directory is proven gone.
 */
export async function test_ttsx_starts_only_a_proven_program_and_ends_as_it_ended(): Promise<void> {
  const project = new AuthoredLauncherProject();
  const { root, compiler, options } = project;
  const at = (name: string): string => project.at(name);
  project.write("bin.js", "");

  // 1. The program's request, and which runs compile.
  let code = "";
  const store = at(".cache/runtime-builds");
  // The first program runs until its build is stored, however long the reads of
  // its outputs take. The builds of step 2 start from that build.
  const first = new AuthoredLauncherSystem(async (request) => {
    code = AuthoredLauncherProject.loaded(request);
    while (
      !fs.existsSync(store) ||
      !fs.readdirSync(store).some((name) => /^[0-9a-f]{64}\.json$/.test(name))
    )
      await new Promise((resolve) => setImmediate(resolve));
    return { code: 0 };
  });
  const expected = project.edit();
  assert.deepEqual(
    await project.run(first, [
      ...options,
      "--cache-dir",
      ".cache",
      "-r",
      "./preload.cjs",
      "-r",
      "package/register",
      "src/main.ts",
      "--help",
      "a b",
    ]),
    { code: 0, compiles: 1 },
  );
  assert.ok(code.includes(expected), code);
  // One start both checks and emits. No other one asks what this one tells.
  assert.equal(project.commands.length, 1);
  const [command] = project.commands;
  const flags = AuthoredCompiler.parse(command!.args);
  assert.equal(command!.cwd, root);
  assert.equal(flags.get("-p"), at("tsconfig.json"));
  assert.equal(flags.get("--noEmitOnError"), "true");
  for (const name of ["--listFiles", "--traceResolution", "--listEmittedFiles"])
    assert.equal(flags.get(name), "true", name);
  assert.ok(flags.get("--outDir")!.startsWith(at(".cache") + path.sep));
  assert.deepEqual(first.printed, { stderr: "", stdout: "" });
  assert.equal(first.programs.length, 1);
  const [request] = first.programs;
  const env = request!.options.env!;
  assert.equal(request!.command, process.execPath);
  assert.deepEqual(request!.args, [
    "--disable-warning=ExperimentalWarning",
    "-r",
    at("preload.cjs"),
    "-r",
    "package/register",
    at("src/main.ts"),
    "--help",
    "a b",
  ]);
  assert.deepEqual(
    { ...request!.options, env: undefined },
    { cwd: root, env: undefined, stdio: "inherit", windowsHide: true },
  );
  const preloads = [...env.NODE_OPTIONS!.matchAll(/--require ("[^"]+")/g)].map(
    (match) => path.basename(JSON.parse(match[1]!) as string),
  );
  assert.deepEqual(
    [preloads[0], preloads.at(-1)],
    ["runtimeOwnerPreload.js", "runtimeHookPreload.js"],
    "the run is claimed before, and hooked after, the user's own preloads",
  );
  assert.equal(
    TtsxNodeOptions.received(env),
    TtsxNodeOptions.received(process.env),
  );
  const own = {
    NODE_OPTIONS: env.NODE_OPTIONS,
    [TtsxNodeOptions.RECORD]: env[TtsxNodeOptions.RECORD],
    TTSC_TSGO_BINARY: compiler.binary,
    TTSX_RUNTIME_CACHE_DIR: env.TTSX_RUNTIME_CACHE_DIR,
    TTSX_RUNTIME_MANIFEST: path.join(
      env.TTSX_RUNTIME_RUN_DIR!,
      "runtime-manifest.json",
    ),
    TTSX_RUNTIME_RUN_DIR: env.TTSX_RUNTIME_RUN_DIR,
    TTSX_RUNTIME_RUNS_DIR: path.dirname(env.TTSX_RUNTIME_RUN_DIR!),
  };
  assert.deepEqual(env, { ...process.env, ...own });
  assert.ok(env.TTSX_RUNTIME_RUN_DIR!.startsWith(at(".cache") + path.sep));

  // Stored while its program ran, stored after a parked one, and never stored.
  const same = new AuthoredLauncherSystem((request) => {
    code = AuthoredLauncherProject.loaded(request);
    return { code: 0 };
  });
  assert.deepEqual(await project.run(same), { code: 0, compiles: 0 });
  assert.ok(code.includes(expected), code);
  project.edit();
  assert.deepEqual(await project.run(same), { code: 0, compiles: 1 });
  assert.deepEqual(await project.run(same), { code: 0, compiles: 0 });
  const uncached = [...options, "--cache-dir", ".cache", "--no-cache"];
  assert.deepEqual(await project.run(same, [...uncached, "src/main.ts"]), {
    code: 0,
    compiles: 1,
  });
  assert.equal(same.programs.at(-1)!.options.env!.TTSX_DISABLE_CACHE, "1");

  // How the program ends is how ttsx ends.
  const held =
    process.platform === "win32"
      ? ["SIGINT", "SIGBREAK", "SIGHUP"]
      : ["SIGINT", "SIGTERM", "SIGHUP"];
  const holds = held.map((signal) => `hold ${signal}`);
  const releases = held.map((signal) => `release ${signal}`);
  for (const [end, status, events, stderr] of [
    [{ code: 0 }, 0, [], ""],
    [{ code: 7 }, 7, [], ""],
    [{ code: 137 }, 137, [], ""],
    [{ signal: "SIGTERM" }, 1, ["kill SIGTERM"], ""],
    // The platform refuses to send this one to the launcher itself.
    [{ signal: "SIGKILL" }, 1, ["kill SIGKILL", "exit 1"], ""],
    [{ code: -2, error: new Error("spawn EACCES") }, 1, [], "spawn EACCES\n"],
  ] as const) {
    const system = new AuthoredLauncherSystem(() => end);
    assert.deepEqual(await project.run(system), { code: status, compiles: 0 });
    assert.deepEqual(system.events, [...holds, ...releases, ...events]);
    assert.equal(system.printed.stderr, stderr);
  }

  // 2. An answer that proves no complete build starts no program and is never
  // stored: the source stays the same, so a stored one would serve the next run.
  const report = (
    change: (stdout: string) => string,
  ): ((reply: answerCommands.IReply) => answerCommands.IReply) => {
    return (reply) => ({ ...reply, stdout: change(String(reply.stdout)) });
  };
  const outcomes: Record<string, unknown> = {};
  const refusedSource = project.edit();
  for (const [name, interfere] of Object.entries({
    "launch error": () => ({ error: new Error("spawn ENOEXEC") }),
    killed: () => ({ signal: "SIGKILL" as const }),
    crash: () => ({ status: 134, stderr: "panic: runtime error\n" }),
    "failure without a report": () => ({ status: 1 }),
    silence: () => ({ status: 0 }),
    "no source list": report((stdout) =>
      stdout.replace(/^(?!TSFILE:).*\n/gm, ""),
    ),
    "cut in half": report((stdout) =>
      stdout.slice(0, Math.floor(stdout.length / 2)),
    ),
    "no emitted files": report((stdout) =>
      stdout.replace(/^TSFILE:.*\n/gm, ""),
    ),
  })) {
    code = "";
    const system = new AuthoredLauncherSystem((request) => {
      code = AuthoredLauncherProject.loaded(request);
      return { code: 0 };
    });
    compiler.interfere = interfere;
    const answered = await project.run(system);
    assert.ok(code === "" || code.includes(refusedSource), name);
    outcomes[name] = { ...answered, started: system.programs.length };
    assert.equal(
      answered.code === 0,
      system.printed.stderr === "",
      `${name}: ${system.printed.stderr}`,
    );
  }
  assert.deepEqual(await project.run(same), { code: 0, compiles: 0 });
  const refusal = { code: 2, compiles: 1, started: 0 };
  assert.deepEqual(outcomes, {
    "launch error": refusal,
    killed: refusal,
    crash: refusal,
    "failure without a report": refusal,
    silence: refusal,
    "no source list": refusal,
    "cut in half": refusal,
    // The build information of the same compile proves the written outputs.
    "no emitted files": { code: 0, compiles: 1, started: 1 },
  });
  project.write("src/main.ts", 'export const main: number = "text";\n');
  const wrong = new AuthoredLauncherSystem();
  assert.deepEqual(await project.run(wrong), { code: 2, compiles: 1 });
  assert.deepEqual(wrong.programs, []);
  assert.match(wrong.printed.stderr, /src\/main\.ts\(1,14\): error TS2322/);

  // 3. A signal ends the launcher only after everything is cleaned up.
  project.edit();
  for (const platform of ["linux", "win32"] as const) {
    const names = (
      platform === "win32"
        ? ["SIGINT", "SIGBREAK", "SIGHUP"]
        : ["SIGINT", "SIGTERM", "SIGHUP"]
    ) as NodeJS.Signals[];
    const order = [
      ...names.map((signal) => `hold ${signal}`),
      ...names.map((signal) => `release ${signal}`),
    ];
    for (const signal of names) {
      const early = new AuthoredLauncherSystem(undefined, platform);
      // What a failed compile adds does not depend on the signal's name.
      for (const failing of signal === "SIGINT" ? [true, false] : [false]) {
        project.edit();
        early.events.length = 0;
        compiler.interfere = (reply) => {
          early.receive(signal);
          // A later signal does not change what ends the launcher.
          early.receive(names.find((name) => name !== signal)!);
          return failing ? { status: 1, stderr: "broken\n" } : reply;
        };
        assert.equal((await project.run(early)).code, failing ? 2 : 1);
        assert.deepEqual(early.events, [...order, `kill ${signal}`]);
        assert.deepEqual(early.programs, []);
      }
      // The terminal already sent SIGINT to the program itself, as a Windows
      // console does with each of its events (samchon/ttsc#2723).
      let received: NodeJS.Signals[] = [];
      const late = new AuthoredLauncherSystem((_, child) => {
        late.receive(signal);
        received = child.signals;
        return { code: 3 };
      }, platform);
      assert.equal((await project.run(late)).code, 3);
      assert.deepEqual(
        received,
        signal === "SIGINT" || platform === "win32" ? [] : [signal],
      );
      assert.deepEqual(late.events, order);
    }
  }
  // Another process can have the id of a program that ended.
  for (const end of [{ code: 3 }, { signal: "SIGHUP" }] as const) {
    let received: NodeJS.Signals[] | undefined;
    const over = new AuthoredLauncherSystem((_, child) => {
      // This runs after the end and before the launcher hears of it.
      setImmediate(() => {
        assert.deepEqual(
          [child.exitCode, child.signalCode],
          "code" in end ? [3, null] : [null, "SIGHUP"],
        );
        over.receive("SIGTERM");
        received = child.signals;
      });
      return end;
    }, "linux");
    await project.run(over);
    assert.deepEqual(received, [], JSON.stringify(end));
  }

  // 4. A JavaScript entry has no build of its own.
  const preloaded = new AuthoredLauncherSystem();
  await project.run(preloaded, [
    ...options,
    "-r",
    "./early.cjs",
    "bin.js",
    "-r",
    "x",
  ]);
  assert.deepEqual(preloaded.programs[0]!.args, [
    "--disable-warning=ExperimentalWarning",
    "-r",
    at("early.cjs"),
    at("bin.js"),
    "-r",
    "x",
  ]);
  const script = new AuthoredLauncherSystem(() => ({ code: 5 }));
  assert.deepEqual(
    await project.run(script, [
      ...options,
      "--no-cache",
      "bin.js",
      "--project",
      "x",
    ]),
    { code: 5, compiles: 0 },
  );
  const [plain] = script.programs;
  assert.deepEqual(plain!.args, [
    "--disable-warning=ExperimentalWarning",
    at("bin.js"),
    "--project",
    "x",
  ]);
  const hooks = plain!.options.env!;
  assert.match(hooks.NODE_OPTIONS!, /--require "[^"]*register\.js"$/);
  assert.deepEqual(hooks, {
    ...process.env,
    NODE_OPTIONS: hooks.NODE_OPTIONS,
    [TtsxNodeOptions.RECORD]: hooks[TtsxNodeOptions.RECORD],
    TTSC_TSGO_BINARY: compiler.binary,
    TTSX_DISABLE_CACHE: "1",
  });
  for (const [argv, message] of [
    [["--strict", "bin.js"], /--strict configures the up-front build/],
    [["-P", "x.json", "--no-plugins", "bin.js"], /--project, --no-plugins con/],
    [["src/absent.ts"], /entry not found: .*absent\.ts/],
  ] as const) {
    const refused = new AuthoredLauncherSystem();
    assert.deepEqual(await project.run(refused, [...options, ...argv]), {
      code: 2,
      compiles: 0,
    });
    assert.match(refused.printed.stderr, message);
    assert.deepEqual(refused.programs, []);
    assert.deepEqual(refused.events, [...holds, ...releases]);
  }
  const help = new AuthoredLauncherSystem();
  assert.equal(await runTtsx(["--help"], help), 0);
  assert.match(help.printed.stdout, /^ttsx — .*\n[^]*--no-cache/);
}
