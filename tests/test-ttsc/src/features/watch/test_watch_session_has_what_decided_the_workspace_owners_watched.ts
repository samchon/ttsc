import assert from "node:assert/strict";
import path from "node:path";

import type { ResidentCheckWatchSession } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchSession";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies a watch session has the files that decided a workspace's owners
 * watched beside the project's own inputs, through every kind of cycle.
 *
 * A host tells which files it consulted only in its answer. One that the watch
 * does not hear can move another package's owner without a build.
 *
 * 1. Check: the project's inputs are published first, and the consulted files join
 *    them after the host's answer.
 * 2. Change only a delegated project: nothing is published again. Move an input:
 *    both are published together.
 * 3. Let the host report a consulted directory that is gone: it is watched, and
 *    the watch asks for one more cycle.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session runs whole cycles; the host is supplied, and every publication and request for a cycle is recorded.
 * @evidence contracts/testing.md#independent-expectations Each published list follows from the authored inputs of the project and of the host's answer.
 * @evidence contracts/testing.md#distinguishing-cases A first check, a delegated change, a moved input and an edit; a consulted file whose reported state holds and one whose does not.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no host, compiler or plugin build starts.
 */
export async function test_watch_session_has_what_decided_the_workspace_owners_watched(): Promise<void> {
  const { at, lint, open, reported, root, sources } = authorWatchHosts();
  const watch = open([
    {
      ...lint,
      capabilities: { ...lint.capabilities, projectInputs: true },
    },
  ]);
  try {
    const [manifest, packages] = [at("pnpm-workspace.yaml"), at("packages")];
    const published: string[][] = [];
    let stale = 0;
    const options: RunBuildOptions = {
      onProjectInputs: ({ files }) => {
        published.push(files.map((file) => path.basename(file)).sort());
      },
      onStaleWatchInputs: () => {
        ++stale;
      },
    };
    const inputs = { [manifest]: "missing" };
    watch.snapshots.push({ files: [at("rules.json")], globs: [], root });
    watch.answer(
      "lint",
      { ...reported, workspaceInputs: inputs },
      { ...reported, workspaceInputs: inputs },
      { ...reported, workspaceInputs: inputs },
      // No folder lies there any more.
      {
        ...reported,
        workspaceInputs: { ...inputs, [packages]: "directory" },
      },
    );
    const both = ["pnpm-workspace.yaml", "rules.json"];
    for (const [change, expected, moved] of [
      // 1.
      [{}, [["rules.json"], both], 0],
      // 2.
      [{ delegated: true }, [], 0],
      [{ external: [at("rules.json")] }, [both], 0],
      [{ changed: [sources[0]] }, [both], 0],
      // 3.
      [{ changed: [sources[0]], complete: true }, [["packages", ...both]], 1],
    ] satisfies [
      Parameters<ResidentCheckWatchSession["run"]>[1],
      string[][],
      number,
    ][]) {
      published.length = 0;
      await watch.cycle(change, options);
      assert.deepEqual(published, expected, JSON.stringify(change));
      assert.equal(stale, moved, JSON.stringify(change));
    }
  } finally {
    await watch.session.close();
  }
}
