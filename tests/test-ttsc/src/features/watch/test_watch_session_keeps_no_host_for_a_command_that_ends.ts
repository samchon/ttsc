import assert from "node:assert/strict";

import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies a watch session keeps no host for a command that writes sources,
 * only prints, or cannot be read.
 *
 * A resident host answers checks and emits. It has no answer for these, and one
 * started beside them holds a Program nobody asks.
 *
 * 1. Fix, format and print the config: the plugin's own command runs, and no host
 *    starts.
 * 2. Name a response file that cannot be read: the cycle fails with that reason
 *    and runs nothing.
 * 3. Ask for a command that needs no project beside a running host: the compiler
 *    answers it, and the host ends before the cycle does.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session runs one whole cycle for each command; the plugin's commands and hosts are supplied and recorded.
 * @evidence contracts/testing.md#independent-expectations Each verb is the one the authored option asks for, and an unreadable selection leaves nothing to run.
 * @evidence contracts/testing.md#distinguishing-cases Two commands that write sources, one that prints, and one that cannot be read.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no host, compiler or plugin build starts.
 */
export async function test_watch_session_keeps_no_host_for_a_command_that_ends(): Promise<void> {
  const { lint, log, open } = authorWatchHosts();
  const watch = open([lint]);
  try {
    // 1.
    for (const [options, verb] of [
      [{ fix: true }, "lint runs fix"],
      [{ format: true }, "lint runs format"],
      [{ passthrough: ["--showConfig"] }, "lint runs check"],
    ] satisfies [RunBuildOptions, string][]) {
      await watch.cycle({ reload: true }, options);
      assert.deepEqual(log.slice(0, 2), ["load", verb]);
      assert.deepEqual(watch.starts, [], verb);
    }

    // 2.
    const unread = await watch.cycle(
      { reload: true },
      { emit: true, passthrough: ["@absent.rsp"] },
    );
    assert.equal(unread.status, 2);
    assert.match(unread.stderr, /project selection unavailable/);
    assert.equal(log.length, 1, log.join("\n"));

    // 3.
    await watch.cycle({ reload: true });
    assert.equal(watch.starts.length, 1);
    const printed = await watch.cycle(
      {},
      { passthrough: ["--all"], tsconfig: "absent.json" },
    );
    assert.match(printed.stdout, /tsc one-shot/);
    assert.deepEqual(log, ["tsc runs check", "lint exits"]);
  } finally {
    await watch.session.close();
  }
}
