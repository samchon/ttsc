import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import type { BuildEdges } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildEdges";
import { ResidentCheckWatchSession } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchSession";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies what a watch without plugins asks its compiler in every cycle, and
 * what it makes of every answer.
 *
 * Such a cycle is one run of the installed compiler, which checks, emits and
 * lists the Program at once. A second run doubles each save, a lost build-info
 * file makes each save a full build, and a listing dropped from a failed run
 * makes the watch load the whole Program again to list it.
 *
 * 1. Emit first, edit, break, mend: one identical request each, the private state
 *    of the first run still there, and the Program's files reported whether or
 *    not the compiler found errors. A list beside a failing status counts with
 *    a count, or by repeating the last whole list after a certified edit. Two
 *    equal cuts prove nothing.
 * 2. Change a delegated project only: nothing runs after a current emit, and the
 *    emit runs again after a failed one. Reload: the changed configuration is
 *    read and the private state stays. Without a reload the configuration of
 *    the session stays.
 * 3. End the compiler by a refused start and by a signal: the cycle rejects or
 *    fails without a listing, and the next cycle runs as before.
 * 4. Check without emitting, and emit with a visible listing: private files never
 *    show. Close the session: its state is gone and no run follows.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session, build policy and output readers run whole cycles; only the compiler's process is supplied.
 * @evidence contracts/testing.md#independent-expectations Arguments follow the compiler's own command line, and its output is authored in the form it prints: diagnostics, TSFILE lines, then the listing.
 * @evidence contracts/testing.md#distinguishing-cases Success, errors, a refused start and a signal cover command outcomes. Certified and uncertified edits, a delegated change and a reload exercise proof reuse for checks and emits.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no compiler starts.
 */
export async function test_watch_session_follows_every_answer_of_its_compiler(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-compiler-answers-"),
  );
  const root = path.join(base, "project");
  const at = (...parts: string[]): string => path.join(root, ...parts);
  fs.mkdirSync(at("src"), { recursive: true });
  const configure = (compilerOptions: Record<string, unknown>): void =>
    fs.writeFileSync(
      at("tsconfig.json"),
      JSON.stringify({ compilerOptions, include: ["src"] }),
    );
  configure({ outDir: "dist", rootDir: "src" });
  const [a, b] = [at("src", "a.ts"), at("src", "b.ts")];
  for (const file of [a, b]) fs.writeFileSync(file, "export {};\n");
  const library = path.join(base, "compiler", "lib.d.ts");
  const binary = path.join(base, "compiler", "tsc");
  fs.mkdirSync(path.dirname(binary));
  fs.writeFileSync(binary, "");
  const program = [library, a, b];
  const listing = program.map((file) => `${file}\n`).join("");
  const broken =
    "src/a.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\n";

  type Answer = Partial<SpawnSyncReturns<string>>;
  type Asked = { args: string[]; cwd: string | undefined; kept: boolean };
  const asked: Asked[] = [];
  let answer: Answer = {};
  /** What a listing answers, which a cycle asks for after a refused list. */
  let counted: Answer = {};
  /** The private file a run was given, if any. */
  const stateOf = (args: readonly string[]): string | undefined => {
    const index = args.indexOf("--tsBuildInfoFile");
    return index === -1 ? undefined : args[index + 1];
  };
  const edges: BuildEdges = {
    spawn: (command, args, options) => {
      assert.equal(command, binary);
      const state = stateOf(args);
      asked.push({
        args: [...args],
        cwd: options.cwd,
        kept: state !== undefined && fs.existsSync(state),
      });
      // The compiler writes its state unless it never ran.
      if (state !== undefined && answer.error === undefined)
        fs.writeFileSync(state, "{}");
      return {
        output: [],
        pid: 1,
        signal: null,
        status: 0,
        stderr: "",
        stdout: listing,
        ...(args.includes("--listFilesOnly") ? counted : answer),
      };
    },
  };
  const session = new ResidentCheckWatchSession(undefined, edges);
  const options: RunBuildOptions = {
    binary,
    cwd: root,
    emit: true,
    plugins: false,
    quiet: true,
    tsconfig: at("tsconfig.json"),
  };
  const cycle = async (
    change: Parameters<ResidentCheckWatchSession["run"]>[1],
    next: Answer = {},
    overrides: RunBuildOptions = {},
  ) => {
    asked.length = 0;
    answer = next;
    return session.run({ ...options, ...overrides }, change);
  };
  const only = (): Asked => {
    assert.equal(asked.length, 1, "one compiler run per cycle");
    return asked[0]!;
  };

  try {
    // 1. One run checks, emits and lists.
    const first = await cycle({});
    assert.equal(first.status, 0);
    assert.deepEqual(first.programFiles, program);
    assert.equal(first.stdout, "", "the listing is not the user's");
    const state = stateOf(only().args)!;
    const emitting = [
      "-p",
      at("tsconfig.json"),
      "--noEmit",
      "false",
      "--emitDeclarationOnly",
      "false",
      "--noEmitOnError",
      "--listFiles",
      "true",
      "--incremental",
      "true",
      "--tsBuildInfoFile",
      state,
    ];
    assert.deepEqual(only(), { args: emitting, cwd: root, kept: false });
    assert.equal(path.basename(state), "emit.tsbuildinfo");
    assert.ok(path.relative(root, state).startsWith(".."), state);

    const edited = await cycle({ changed: [a] });
    assert.equal(edited.status, 0);
    assert.deepEqual(only(), { args: emitting, cwd: root, kept: true });

    const failing: Answer = { status: 1, stdout: broken + listing };
    const certified = { changed: [a], complete: true as const };
    const failed = await cycle(certified, failing);
    assert.equal(failed.status, 1);
    assert.deepEqual(failed.programFiles, program);
    assert.deepEqual(
      failed.diagnostics.map(({ code, file, line }) => ({ code, file, line })),
      [{ code: 2322, file: a, line: 1 }],
    );
    assert.equal(failed.stderr, broken, "the errors without the listing");
    assert.deepEqual(only(), { args: emitting, cwd: root, kept: true });

    // On Windows an ended compiler leaves the status of errors (#2461). A list
    // that differs from the last whole one needs a counted listing.
    const unproved = await cycle({ changed: [a] }, failing);
    assert.deepEqual(unproved.programFiles, program);
    assert.equal(asked.length, 2, "an uncertified edit needs a listing");
    const inconsistent = await cycle(certified, {
      status: 1,
      stdout: `${listing}Files: 4\n`,
    });
    assert.deepEqual(inconsistent.programFiles, program);
    assert.equal(asked.length, 2, "a count contradicts the old list");
    const print = (files: readonly string[]): string =>
      files.map((file) => `${file}\n`).join("");
    const cut = [library, a];
    const grown = [...program, at("src", "c.ts")];
    for (const [name, files, whole, members, runs] of [
      ["a cut list", cut, program, program, 2],
      ["the same cut again", cut, program, program, 2],
      ["the known list", program, undefined, program, 1],
      ["a longer list", grown, grown, grown, 2],
      ["the longer list again", grown, undefined, grown, 1],
      ["a cut listing", cut, undefined, undefined, 2],
      ["the same after it", cut, undefined, undefined, 2],
      ["the list known before", grown, undefined, grown, 1],
    ] as const) {
      counted =
        whole === undefined
          ? { status: 1, stdout: print(cut) }
          : {
              status: 1,
              stdout: `${broken}${print(whole)}Files:   ${whole.length}\n`,
            };
      const { programFiles } = await cycle(certified, {
        status: 1,
        stdout: print(files),
      });
      assert.deepEqual(programFiles, members, name);
      assert.equal(asked.length, runs, name);
    }
    const counting = await cycle(
      { changed: [a] },
      {
        status: 1,
        stdout: `${broken}${library}\n${a}\nFiles:   2\nLines:  9\n`,
      },
    );
    assert.deepEqual(counting.programFiles, [library, a]);

    // 2. The outputs of the failed emit are not current; those of a passed one
    // are.
    const again = await cycle({ delegated: true });
    assert.equal(again.status, 0);
    assert.deepEqual(only().args, emitting);
    const replayed = await cycle({ delegated: true }, { status: 1 });
    assert.equal(replayed.status, 0);
    assert.deepEqual(replayed.programFiles, program);
    assert.deepEqual(asked, [], "a delegated change runs no root build");

    // The session keeps its configuration until a reload, and its state
    // through it.
    configure({ incremental: true, outDir: "dist2", rootDir: "src" });
    await cycle({ changed: [b] });
    assert.deepEqual(only().args, emitting);
    await cycle({ reload: true });
    assert.equal(
      stateOf(only().args),
      undefined,
      "the project's own incremental state wins",
    );
    assert.ok(fs.existsSync(state), "a reload deletes no state");
    configure({ outDir: "dist2", rootDir: "src" });
    await cycle({ reload: true });
    assert.deepEqual(only(), { args: emitting, cwd: root, kept: true });

    // 3. A compiler that never ran, and one that was stopped part way.
    await assert.rejects(
      cycle(
        { changed: [a] },
        {
          error: Object.assign(new Error("spawn EACCES"), { code: "EACCES" }),
          status: null,
          stdout: "",
        },
      ),
      /failed to spawn .*spawn EACCES/s,
    );
    const stopped = await cycle(
      { changed: [a] },
      { signal: "SIGKILL", status: null, stdout: `${library}\n` },
    );
    assert.equal(stopped.status, 1);
    assert.equal(stopped.programFiles, undefined, "a part is not the Program");
    const repeated = await cycle({ delegated: true });
    assert.equal(repeated.status, 0, "a stopped emit is no current one");
    assert.deepEqual(only().args, emitting);

    // 4. An analysis keeps a state of its own.
    const checked = await cycle(certified, failing, { emit: false });
    const analysis = stateOf(only().args)!;
    assert.deepEqual(only().args, [
      "-p",
      at("tsconfig.json"),
      "--noEmit",
      "--listFiles",
      "true",
      "--incremental",
      "true",
      "--tsBuildInfoFile",
      analysis,
    ]);
    assert.equal(path.basename(analysis), "check.tsbuildinfo");
    assert.equal(path.dirname(analysis), path.dirname(state));
    assert.equal(checked.status, 1);
    assert.deepEqual(checked.programFiles, program);

    const output = at("dist2", "a.js");
    const verbose = await cycle(
      { changed: [a] },
      { stdout: `TSFILE: ${output}\nTSFILE: ${state}\n${listing}` },
      { quiet: false },
    );
    assert.ok(only().args.includes("--listEmittedFiles"));
    assert.deepEqual(verbose.emittedFiles, [output]);
    assert.doesNotMatch(verbose.stdout, /TSFILE:|tsbuildinfo/);

    // Nothing of the session outlives it.
    assert.deepEqual(
      fs.readdirSync(root).sort(),
      ["src", "tsconfig.json"],
      "the project holds no file of the watch",
    );
    await session.close();
    assert.equal(fs.existsSync(path.dirname(state)), false);
    await assert.rejects(cycle({}), /session closed/);
    assert.deepEqual(asked, []);
  } finally {
    await session.close();
  }
}
