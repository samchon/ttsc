import assert from "node:assert/strict";

import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies a watch whose check plugin leaves TypeScript's errors to the
 * compiler checks and emits in one run of it (samchon/ttsc#2487).
 *
 * Such a watch once ran the compiler twice for a save. The one run must write
 * nothing on an error, since no check came before it.
 *
 * 1. Emit twice: each cycle runs the compiler once, guarded against an emit with
 *    errors, and the second finds the state of the first.
 * 2. Let a transform join and leave: its host wrote the outputs since, so the next
 *    run of the compiler finds no state that describes them.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session runs whole emitting cycles; the compiler and the hosts are supplied and record what they were asked.
 * @evidence contracts/testing.md#independent-expectations The one guarded run and the lost state follow from who wrote the outputs last.
 * @evidence contracts/testing.md#distinguishing-cases A first and a second emit, and one after a transform's; the watch without any plugin belongs to test_watch_session_follows_every_answer_of_its_compiler.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no host, compiler or plugin build starts.
 */
export async function test_watch_session_checks_and_emits_in_one_compiler_run(): Promise<void> {
  const { audit, compile, log, open, sources } = authorWatchHosts();
  const plugins = [audit];
  const watch = open(plugins);
  try {
    // 1. One compiler run checks and emits.
    await watch.cycle({}, { emit: true });
    assert.deepEqual(log, [
      "load",
      "audit starts check-serve",
      "audit {}",
      "tsc runs emit guarded emit.tsbuildinfo",
    ]);
    await watch.cycle({ changed: [sources[0]] }, { emit: true });
    assert.deepEqual(log, [
      'audit {"changed":["a.ts"]}',
      "tsc runs emit guarded emit.tsbuildinfo again",
    ]);

    // 2. Its state tells nothing of the outputs a transform wrote since.
    plugins.push(compile);
    await watch.cycle({ reload: true }, { emit: true });
    assert.equal(log.at(-1), "compile {}");
    plugins.pop();
    await watch.cycle({ reload: true }, { emit: true });
    assert.equal(log.at(-1), "tsc runs emit guarded emit.tsbuildinfo");
  } finally {
    await watch.session.close();
  }
}
