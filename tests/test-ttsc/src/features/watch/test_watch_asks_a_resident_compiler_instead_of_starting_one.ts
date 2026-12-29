import assert from "node:assert/strict";
import fs from "node:fs";

import type { ResidentCheckResult } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckResult";
import type { ResidentCheckWatchChange } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";
import { authorResidentCompiler } from "../../internal/authorResidentCompiler";

/**
 * Verifies that a watch asks one resident host for every run of the installed
 * compiler, and starts the compiler only where no host can stand for it.
 *
 * Such a project loaded its whole Program again for an edit of one line, while
 * `tsc --watch` answers from the Program it holds (samchon/ttsc#2601). The host
 * writes outputs from what it was told, so a change it never heard of leaves a
 * stale output.
 *
 * 1. Check the compiler's arguments, reports and pending edits with and without a
 *    check plugin. Switch the compiler's arguments.
 * 2. Decline or fail a request and verify fallback, including invalidation of
 *    private emit state (#2765). Check unsupported selections (#2902).
 * 3. Let the watch rest: the chosen hosts stay (#2893).
 *
 * @evidence contracts/testing.md#behavioral-verification The production session, plan and build policy run whole cycles over an installed package; processes, the plugin load and their answers are supplied and recorded.
 * @evidence contracts/testing.md#independent-expectations Each command follows from the edits and compiler arguments, and is written out as the log spells it.
 * @evidence contracts/testing.md#distinguishing-cases Command counts distinguish certified and uncertified edits after host failure. Other cases cover checks and emits, unsupported requests and idle periods.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over test-owned projects; no compiler, host or plugin build starts.
 */
export async function test_watch_asks_a_resident_compiler_instead_of_starting_one(): Promise<void> {
  type Reply = Partial<ResidentCheckResult> | Error;
  const ledger = new TestFailureLedger();
  const broken =
    "src/index.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\n";
  const edited = 'tsc {"changed":["index.ts"]}';

  // 1. No plugin: one start and one load for the whole watch.
  for (const [name, emit, flags] of [
    [
      "an emit",
      true,
      [
        "--noEmit",
        "false",
        "--emitDeclarationOnly",
        "false",
        "--noEmitOnError",
      ],
    ],
    ["a check", false, ["--noEmit"]],
  ] as const)
    await ledger.rowAsync(name, async () => {
      const plain = authorResidentCompiler();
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
    });
  await ledger.rowAsync("the emitted files", async () => {
    const verbose = authorResidentCompiler();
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
  });
  await ledger.rowAsync("a check that fails keeps no edit", async () => {
    const linted = authorResidentCompiler({ plugins: "lint" });
    try {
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
      assert.deepEqual(await linted.steps({ changed: [linted.other] }), [
        'lint {"changed":["helper.ts"]}',
        'tsc {"changed":["helper.ts","index.ts"]}',
      ]);
    } finally {
      await linted.close();
    }
  });
  await ledger.rowAsync("other arguments are another command", async () => {
    const moved = authorResidentCompiler();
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
  });

  // 2. The compiler answers whatever its host does not.
  for (const [name, reply] of [
    ["a declined command", { declined: true, programFiles: undefined }],
    ["a host that cannot start", new Error("pipe closed")],
  ] satisfies [string, Reply][])
    await ledger.rowAsync(name, async () => {
      const refused = authorResidentCompiler();
      const change = { changed: [refused.index] };
      try {
        refused.answer("tsc", reply);
        const first = await refused.run({});
        const turned = ["tsc starts", "tsc {}", "tsc ends", "compile"];
        assert.deepEqual(refused.log, turned);
        assert.deepEqual(first.programFiles, [refused.index, refused.other]);
        assert.deepEqual(await refused.steps(change), ["compile"]);
        assert.ok(fs.existsSync(refused.state()!));

        // A reload may have installed another compiler.
        assert.deepEqual(await refused.steps({ reload: true }), [
          "tsc starts",
          "tsc {}",
        ]);
        assert.equal(fs.existsSync(refused.state()!), false);
        refused.answer("tsc", new Error("pipe closed"));
        assert.deepEqual(await refused.steps(change), [
          edited,
          "tsc ends",
          "compile",
        ]);
        assert.deepEqual(await refused.steps(change), ["tsc starts", "tsc {}"]);
        assert.deepEqual(await refused.steps(change), [edited]);

        // A host may decline after it wrote some outputs (samchon/ttsc#2765).
        refused.answer("tsc", new Error("pipe closed"), { declined: true });
        await refused.steps(change);
        assert.ok(fs.existsSync(refused.state()!));
        assert.deepEqual(await refused.steps(change), turned);
        assert.equal(refused.resumed(), false);
        assert.deepEqual(await refused.steps(change), ["compile"]);
        assert.equal(refused.resumed(), true);
      } finally {
        await refused.close();
      }
    });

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
    Parameters<typeof authorResidentCompiler>[0],
    (at: (...parts: string[]) => string) => RunBuildOptions,
  ][])
    await ledger.rowAsync(name, async () => {
      const alone = authorResidentCompiler(props);
      try {
        for (const change of [{}, { changed: [alone.index] }])
          assert.deepEqual(await alone.steps(change, options(alone.at)), [
            "compile",
          ]);
        assert.deepEqual(alone.starts, []);
      } finally {
        await alone.close();
      }
    });

  // 3. The hosts stay however long the watch rests.
  await ledger.rowAsync("a watch that rests", async () => {
    const rested = authorResidentCompiler({ plugins: "lint" });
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
  });
  ledger.throwIfFailed("a watch did not ask its resident compiler");
}
