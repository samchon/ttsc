import assert from "node:assert/strict";

import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies an old check never resumes after another command consumed its edits.
 *
 * 1. Change output directories and return to the original. Exercise both duplicate
 *    checks followed by a transform and a shared check.
 * 2. Keep the same command for one edit. Each configured entry still runs.
 * 3. Check between emits. The writer must hear both edits when it resumes.
 *
 * @evidence contracts/testing.md#behavioral-verification The watch session selects supplied hosts and delivers real change requests. Their starts, exits and calls are recorded.
 * @evidence contracts/testing.md#independent-expectations A check that missed an edit needs a fresh Program. A retained writer must receive all edits since its last emit.
 * @evidence contracts/testing.md#distinguishing-cases Reverted arguments, stable arguments, duplicate entries, shared checks and a skipped emit distinguish process ownership from request delivery.
 * @evidence contracts/testing.md#execution-ownership A test-owned project and in-process hosts exercise selection without launching any process.
 */
export async function test_watch_session_retires_displaced_checks(): Promise<void> {
  const { compile, lint, log, open, reported, sources } = authorWatchHosts();
  const [a, b, c] = sources;
  for (const shared of [false, true]) {
    const watch = open(
      shared
        ? [{ ...lint, linkedCheck: true }, compile]
        : [lint, lint, compile],
    );
    try {
      watch.answer("lint", ...Array.from({ length: 8 }, () => reported));
      watch.answer("compile", reported, reported, reported, reported);
      await watch.cycle({});
      for (const [file, options] of [
        [a, { outDir: "other" }],
        [b, {}],
      ] as const) {
        await watch.cycle({ changed: [file] }, options);
        const exits = shared
          ? ["compile exits"]
          : ["compile exits", "lint exits"];
        assert.deepEqual(
          log.slice(0, exits.length).sort(),
          exits,
          "a displaced check stayed alive",
        );
        assert.deepEqual(
          log.filter((line) => line.endsWith(" starts check-serve")),
          shared
            ? ["compile starts check-serve"]
            : ["lint starts check-serve", "compile starts check-serve"],
        );
      }
      await watch.cycle({ changed: [c] });
      const check = 'lint {"changed":["c.ts"]}';
      const transform = 'compile {"changed":["c.ts"]}';
      assert.deepEqual(log, shared ? [transform] : [check, check, transform]);
    } finally {
      await watch.session.close();
    }
  }

  const watch = open([lint, compile]);
  try {
    watch.answer("lint", reported, reported, reported);
    await watch.cycle({}, { emit: true });
    await watch.cycle({ changed: [a] });
    await watch.cycle({ changed: [b] }, { emit: true });
    assert.deepEqual(
      log.filter((line) => line.startsWith("compile ")),
      ["compile exits", 'compile {"changed":["a.ts","b.ts"]}'],
    );
  } finally {
    await watch.session.close();
  }
}
