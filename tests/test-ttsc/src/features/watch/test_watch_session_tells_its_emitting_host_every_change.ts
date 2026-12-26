import assert from "node:assert/strict";

import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies the resident host that emits hears every change, also those of
 * cycles that never reached it, and that only one such host keeps a Program.
 *
 * An emit follows the checks, so a cycle whose check failed asks its host
 * nothing. A change lost there leaves an old output behind.
 *
 * 1. Emit, fail a check, and pass the next: the host is asked again with the
 *    changes of both cycles.
 * 2. Break its transport: the one-shot build answers once it ended. A delegated
 *    change then needs no host, and the next edit starts one.
 * 3. Change the output directory. The old writer must exit before its replacement
 *    starts. The next edit reuses the replacement (#3423).
 * 4. Refuse to confirm exit. Neither the replacement nor a retry may run.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session runs whole emitting cycles; hosts and native commands are supplied and record what they were asked.
 * @evidence contracts/testing.md#independent-expectations The emitting host must receive all edits since its last request. Only a confirmed exit permits another writer to take over.
 * @evidence contracts/testing.md#distinguishing-cases A failed check delays delivery. A broken transport requires fallback. Changed arguments require a new writer after a successful exit and block it after a rejected exit.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no host, compiler or plugin build starts.
 */
export async function test_watch_session_tells_its_emitting_host_every_change(): Promise<void> {
  const { compile, lint, log, open, reported, sources } = authorWatchHosts();
  const [a, b, c] = sources;
  const watch = open([lint, compile]);
  try {
    // 1. The emitting host hears what a failed check kept from it.
    const emit: RunBuildOptions = { emit: true };
    watch.answer("lint", reported, { ...reported, status: 1 }, reported);
    watch.answer("compile", { programFiles: [a, b], stdout: "emitted\n" });
    const first = await watch.cycle({}, emit);
    assert.equal(first.status, 0);
    assert.match(first.stdout, /emitted/);
    assert.deepEqual(log, [
      "load",
      "lint starts check-serve",
      "lint {}",
      "compile starts build-serve",
      "compile {}",
    ]);
    assert.equal(watch.starts[1]!.env.TTSC_WATCH_WRITE_IF_CHANGED, "1");
    assert.equal(watch.starts[0]!.env.TTSC_WATCH_WRITE_IF_CHANGED, undefined);
    await watch.cycle({ changed: [a] }, emit);
    assert.deepEqual(log, ['lint {"changed":["a.ts"]}']);
    await watch.cycle({ changed: [b] }, emit);
    assert.deepEqual(log, [
      'lint {"changed":["b.ts"]}',
      'compile {"changed":["a.ts","b.ts"]}',
    ]);

    // 2. One reply for each cycle below: an emit without a report checks by
    // itself, and its other arguments would select another host.
    watch.answer("lint", ...Array.from({ length: 4 }, () => reported));
    watch.answer("compile", new Error("pipe closed"));
    const fallen = await watch.cycle({ changed: [c] }, emit);
    assert.match(fallen.stdout, /compile one-shot/);
    assert.deepEqual(log, [
      'lint {"changed":["c.ts"]}',
      'compile {"changed":["c.ts"]}',
      "compile exits",
      "compile runs build",
    ]);
    const replayed = await watch.cycle({ delegated: true }, emit);
    assert.equal(replayed.status, 0);
    assert.equal(log.length, 0, "current outputs need no host");
    await watch.cycle({ changed: [a] }, emit);
    assert.deepEqual(log.slice(1, 2), ["compile starts build-serve"]);

    // 3. Other arguments select another host, and only one keeps a Program.
    await watch.cycle({ changed: [b] }, { ...emit, outDir: "other" });
    assert.deepEqual(
      log.filter((line) => line.startsWith("compile ")),
      [
        "compile exits",
        "compile starts build-serve",
        'compile {"changed":["b.ts"]}',
      ],
      "the replacement emitter started before its predecessor exited",
    );
    await watch.cycle({ changed: [a] }, { ...emit, outDir: "other" });
    assert.deepEqual(log, [
      'lint {"changed":["a.ts"]}',
      'compile {"changed":["a.ts"]}',
    ]);
    log.length = 0;
    await watch.session.close();
    assert.equal(log.filter((line) => line === "compile exits").length, 1);
  } finally {
    await watch.session.close();
  }

  // 4. A failed exit check blocks this replacement and later cycles.
  const blocked = open([lint, compile]);
  try {
    blocked.answer("lint", reported, reported);
    blocked.answer("compile", { programFiles: [a, b] });
    assert.equal((await blocked.cycle({}, { emit: true })).status, 0);
    blocked.refuseExit(new Error("emitter still running"), "compile");
    const replace = () =>
      blocked.cycle({ changed: [b] }, { emit: true, outDir: "other" });
    await assert.rejects(replace(), /emitter still running/);
    assert.deepEqual(log, [
      "lint exits",
      "lint starts check-serve",
      'lint {"changed":["b.ts"]}',
      "compile exits",
    ]);
    await assert.rejects(replace(), /emitter still running/);
    assert.deepEqual(log, []);
  } finally {
    // The lint host can close normally. Only the failed writer blocks closure.
    blocked.refuseExit(undefined);
    await assert.rejects(blocked.session.close(), /retirement failed/);
  }
}
