import assert from "node:assert/strict";

import { authorResidentCompiler } from "../../internal/authorResidentCompiler";

/**
 * Verifies the watch asks the compiler's host about a rewritten file only when
 * that host was told of the last edit of it.
 *
 * A check that fails ends the cycle before the emit, so the host still holds
 * the text before the edit. Its answer would compare the rewritten file with a
 * text that no build used last (samchon/ttsc#2881).
 *
 * 1. Edit a file and let the check fail: the host cannot tell about that file, and
 *    tells about another one.
 * 2. Edit the other file and let the check pass: the emit names both, and the host
 *    tells about the first file too.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session keeps what each host was told, and the case asks it about real files.
 * @evidence contracts/testing.md#independent-expectations The case decides which cycle reaches the emit, and so which edits the host has heard of.
 * @evidence contracts/testing.md#distinguishing-cases The same file before and after the emit that names it, and a file that was not edited in between.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no compiler, host or plugin build starts.
 */
export async function test_a_rewritten_file_is_judged_only_by_a_host_that_read_it(): Promise<void> {
  const watch = authorResidentCompiler({ plugins: "lint" });
  try {
    watch.answer("tsc", { answersCandidates: true });
    await watch.run({});
    watch.answer("lint", { status: 1, stderr: "lint error\n" });
    assert.deepEqual(await watch.steps({ changed: [watch.index] }), [
      'lint {"changed":["index.ts"]}',
    ]);
    watch.answer("tsc", { membership: "moved" });
    assert.equal(await watch.judgeRewrite(watch.index), "unknown");
    assert.equal(await watch.judgeRewrite(watch.other), "moved");

    assert.deepEqual(await watch.steps({ changed: [watch.other] }), [
      'lint {"changed":["helper.ts"]}',
      'tsc {"changed":["helper.ts","index.ts"]}',
    ]);
    watch.answer("tsc", { membership: "moved" });
    assert.equal(await watch.judgeRewrite(watch.index), "moved");
  } finally {
    await watch.close();
  }
}
