import assert from "node:assert/strict";
import path from "node:path";

import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies a file a transform plugin read is watched, whichever way its host
 * ran.
 *
 * Only the host knows what its plugin read. A way of running that drops the
 * report leaves the outputs stale when that file changes.
 *
 * 1. Emit and check through a resident host, and check through one that carries a
 *    linked check: the file its reply names is watched.
 * 2. Emit and check through a host that runs once: the file in its report is
 *    watched.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session runs one whole cycle for each way; the host is supplied, and the published inputs are observed.
 * @evidence contracts/testing.md#independent-expectations The host names one authored file that no other input leads to.
 * @evidence contracts/testing.md#distinguishing-cases A resident and a one-shot host, each for an emit and a check, and one shared with a linked check.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no host, compiler or plugin build starts.
 */
export async function test_watch_session_has_what_its_plugins_read_watched(): Promise<void> {
  const { compile, lint, open, plugin, reported, schema } = authorWatchHosts();
  const once = plugin("once", "transform", {
    checkObservations: true,
    emitObservations: true,
  });
  for (const [name, plugins, options] of [
    // 1.
    ["a resident emit", [compile], { emit: true }],
    ["a resident check", [compile], {}],
    ["a shared check", [{ ...lint, linkedCheck: true }, compile], {}],
    // 2.
    ["a one-shot emit", [once], { emit: true }],
    ["a one-shot check", [once], {}],
  ] satisfies [string, ITtscLoadedNativePlugin[], RunBuildOptions][]) {
    const watch = open(plugins);
    for (const { binary } of plugins)
      watch.answer(path.basename(binary), {
        ...reported,
        hostInputHashes: { [schema]: null },
        hostInputs: [schema],
      });
    let watched: readonly string[] = [];
    try {
      await watch.cycle(
        {},
        {
          ...options,
          onProjectInputs: ({ files }) => {
            watched = files;
          },
        },
      );
      assert.ok(watched.includes(schema), `${name}: ${watched.join(", ")}`);
    } finally {
      await watch.session.close();
    }
  }
}
