import assert from "node:assert/strict";

import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { authorResidentCompiler } from "../../internal/authorResidentCompiler";

/**
 * Verifies a watch starts nothing that writes outputs before the exit of the
 * host that wrote them before.
 *
 * To ask a host to end is not its end. Two processes that write the same
 * outputs leave whichever finishes last, which may be the older one, and a
 * process that starts after the watch has ended is closed by nobody
 * (samchon/ttsc#3423).
 *
 * 1. Replace a host, let one decline, and close the watch, while the exit is held
 *    back: nothing starts until it is confirmed. A refused exit fails that
 *    cycle, the next one and the end of the watch.
 * 2. Let a workspace package join and leave: the host of one side ends before that
 *    of the other starts, and a host that ended is asked nothing.
 * 3. End the watch from inside a cycle, before its one-shot run and before the
 *    reply of a check arrives: neither starts or restores anything.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session runs whole cycles; the case holds back the exit of each supplied host and reads the order of starts and ends.
 * @evidence contracts/testing.md#independent-expectations Only the supplied host can signal its exit, so a new writer before that signal violates exclusive ownership.
 * @evidence contracts/testing.md#distinguishing-cases A replacement, a fallback, an end of the watch and a refused exit; a change of the writing side in both directions; two ends inside a cycle.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over test-owned projects; no compiler, host or plugin build starts.
 */
export async function test_no_writer_starts_before_the_former_host_has_exited(): Promise<void> {
  const ledger = new TestFailureLedger();
  const edited = 'tsc {"changed":["index.ts"]}';
  const premature = "a replacement started before the compiler exited";

  // 1. Disposal only requests exit. Another writer must wait for confirmation.
  for (const action of ["replace", "decline", "close", "reject"] as const)
    await ledger.rowAsync(action, async () => {
      const stopping = Promise.withResolvers<void>();
      const exited = Promise.withResolvers<void>();
      const watch = authorResidentCompiler({
        exit: () => {
          stopping.resolve();
          return exited.promise;
        },
      });
      const decline = action === "decline";
      if (decline) watch.answer("tsc", { declined: true });
      else await watch.run({});
      const next = watch.run({}, { outDir: "other" });
      await Promise.race([stopping.promise, next]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(
        [...watch.log],
        decline ? ["tsc starts", "tsc {}"] : [],
        premature,
      );
      const closing = action === "close" ? watch.close() : undefined;
      if (action === "reject") {
        exited.reject(new Error("unconfirmed compiler exit"));
        await assert.rejects(next, /unconfirmed compiler exit/);
        await assert.rejects(watch.run({}), /unconfirmed compiler exit/);
        await assert.rejects(watch.close(), /retirement failed/);
        assert.deepEqual(watch.log, []);
        return;
      }
      exited.resolve();
      if (closing) {
        await assert.rejects(next, /session closed/);
        await closing;
        assert.deepEqual(watch.log, ["tsc ends"]);
        return;
      }
      await next;
      assert.deepEqual(
        watch.log,
        decline
          ? ["tsc starts", "tsc {}", "tsc ends", "compile"]
          : ["tsc ends", "tsc starts", "tsc {}"],
      );
      await watch.close();
    });

  // 2. Two hosts never write the same outputs.
  await ledger.rowAsync("a package joins and leaves", async () => {
    const watch = authorResidentCompiler({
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
        (await watch.steps({ changed: [watch.index] }, options)).filter(
          (step) => !step.startsWith("engine "),
        );
      assert.deepEqual(await watch.steps({}, options), [
        "list",
        "tsc starts",
        "tsc {}",
      ]);
      assert.deepEqual(await save(), [edited]);
      const joined = watch.at("packages", "engine", "index.ts");
      watch.setProgram([joined, watch.index]);
      watch.answer("tsc", { answersLookups: true });
      assert.deepEqual(await save(), [edited, "tsc ends"], premature);
      assert.ok(
        watch.log.indexOf("tsc ends") < watch.log.indexOf("engine starts"),
        premature,
      );
      // A host that answered and ended in one cycle is not asked after it.
      const steps = watch.log.length;
      assert.equal(await watch.lookups(), undefined);
      assert.equal(watch.log.length, steps, watch.log.join("\n"));
      assert.deepEqual(await save(), []);
      watch.setProgram([watch.index]);
      assert.deepEqual(await save(), []);
      assert.deepEqual(await save(), ["tsc starts", "tsc {}"]);
      assert.ok(watch.log.includes("engine ends"));
      assert.ok(
        watch.log.indexOf("engine ends") < watch.log.indexOf("tsc starts"),
      );
      assert.deepEqual(await save(), [edited]);
    } finally {
      await watch.close();
    }
  });

  // 3. The workspace plan publishes its inputs before the one-shot run.
  await ledger.rowAsync("a cycle retired before its fallback", async () => {
    const watch = authorResidentCompiler({
      compilerOptions: { listEmittedFiles: true },
    });
    try {
      await assert.rejects(
        watch.run({}, { onWorkspaceInputs: watch.dispose }),
        /cycle retired/,
      );
      assert.deepEqual(
        [...watch.log],
        [],
        "a retired cycle started its fallback",
      );
      assert.deepEqual(await watch.steps({}), ["compile"]);
    } finally {
      await watch.close();
    }
  });
  // Queue shutdown before the resolved reply reaches the session.
  await ledger.rowAsync("a watch that ends before a reply", async () => {
    let closing: Promise<void> | undefined;
    const watch = authorResidentCompiler({
      plugins: "lint",
      requested: () =>
        queueMicrotask(() => {
          closing ??= watch.close();
        }),
    });
    watch.answer("lint", { answersLookups: true });
    try {
      await assert.rejects(watch.run({}), /session closed/);
      assert.ok(closing);
    } finally {
      await watch.close();
    }
    const calls = watch.log.length;
    await watch.lookups();
    assert.equal(
      watch.log.length,
      calls,
      "a queued reply restored a closed host",
    );
  });
  ledger.throwIfFailed("two writers met");
}
