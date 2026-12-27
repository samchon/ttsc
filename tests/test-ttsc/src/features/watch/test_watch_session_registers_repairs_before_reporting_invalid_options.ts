import assert from "node:assert/strict";

import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies that an invalid configuration can be repaired outside the Program.
 *
 * 1. Hold registration open on the first failure and inspect its reload path.
 * 2. Reject malformed or unrelated paths and a refused registration.
 * 3. Invalidate a working session and send only a complete source change.
 *
 * @evidence contracts/testing.md#behavioral-verification The real session must join registration before failing and rediscover the full population after a failed refresh.
 * @evidence contracts/testing.md#independent-expectations The authored command reports the config outside src, then a distinct rule input. The promise controls the order and the command log counts discovery and host starts.
 * @evidence contracts/testing.md#distinguishing-cases Cold and warm refusals, unmarked, malformed, relative and foreign responses, rejected registration and successful repair separate recovery from reuse.
 * @evidence contracts/testing.md#execution-ownership One private project supplies names. In-memory plugin, spawn and resident edges drive the session without any compiler, watcher or native process.
 */
export async function test_watch_session_registers_repairs_before_reporting_invalid_options(): Promise<void> {
  const { at, lint, log, open, reported, root, sources } = authorWatchHosts();
  const watch = open([
    { ...lint, capabilities: { ...lint.capabilities, projectInputs: true } },
  ]);
  const config = at("lint.config.ts");
  const recovery = {
    files: [config],
    globs: [],
    reloadFiles: [config],
    root,
  };
  const failure = "invalid options";
  const invalid = { failure, stdout: JSON.stringify({ recovery }) };
  const valid = { files: [at("rules.md")], globs: [], root };
  const message = /lint failed: invalid options$/;
  const registered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const publications: string[][] = [];
  const options: RunBuildOptions = {
    onProjectInputs: (snapshot) => {
      publications.push([...snapshot.files]);
    },
  };
  try {
    watch.snapshots.push(invalid);
    const events: string[] = [];
    const first = watch
      .cycle(
        {},
        {
          onProjectInputs: async (snapshot) => {
            events.push("register");
            registered.resolve();
            assert.deepEqual(snapshot.reloadFiles, [config]);
            await release.promise;
            events.push("ready");
          },
        },
      )
      .catch((error: unknown) => {
        events.push("failed");
        return error;
      });
    await Promise.race([registered.promise, first]);
    release.resolve();
    const error = await first;
    assert.deepEqual(
      events,
      ["register", "ready", "failed"],
      "missing repair barrier",
    );
    assert.ok(error instanceof Error);
    assert.match(error.message, message);
    assert.equal(watch.starts.length, 0);

    for (const stdout of [
      "{",
      JSON.stringify(recovery),
      JSON.stringify({ recovery: { ...recovery, files: ["relative"] } }),
      JSON.stringify({ recovery: { ...recovery, root: at("src") } }),
    ]) {
      watch.snapshots.push({ failure, stdout });
      await assert.rejects(watch.cycle({}, options), message);
      assert.deepEqual(publications, []);
    }
    watch.snapshots.push(invalid);
    const denied = new Error("registration refused");
    await assert.rejects(
      watch.cycle({}, { onProjectInputs: () => Promise.reject(denied) }),
      (reason: unknown) => {
        assert.ok(reason instanceof AggregateError);
        assert.match(reason.message, message);
        assert.equal(reason.errors[1], denied);
        return true;
      },
    );

    watch.snapshots.push(valid);
    watch.answer("lint", reported, reported);
    await watch.cycle({}, options);
    watch.snapshots.push(invalid);
    await assert.rejects(watch.cycle({ invalidate: true }, options), message);
    assert.deepEqual(publications, [valid.files, [config]]);
    watch.snapshots.push(valid);
    await watch.cycle({ changed: [sources[0]], complete: true }, options);
    assert.deepEqual(log.slice(0, 2), ["load", "lint runs project-inputs"]);
    assert.deepEqual(publications, [valid.files, [config], valid.files]);
  } finally {
    release.resolve();
    await watch.session.close();
  }
}
