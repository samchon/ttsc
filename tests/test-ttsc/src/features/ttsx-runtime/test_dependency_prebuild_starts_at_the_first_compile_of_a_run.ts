import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeDependencyPrebuild } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeDependencyPrebuild";
import { waitFor } from "../../../../utils/src/internal/waitFor";

/**
 * Verifies a run starts its dependency prebuild once, at its first compile, and
 * never when every build it needs is stored.
 *
 * Every run started up to eight worker processes that only restored what the
 * program restores itself, which cost more processor time than the program's
 * whole start (samchon/ttsc#2200).
 *
 * 1. Record two served projects, then end a listening run that compiled nothing.
 * 2. Report a compile of the entry, twice, and one after the stop.
 * 3. Report a compile of an unlisted project, of a listed one whose sibling the
 *    run already served, and of a listed one with its sibling still to build.
 * 4. Request that last one through the run directory, as a program's process does,
 *    while the launcher listens.
 * 5. On Windows, remove the run directory while the launcher listens. Node repeats
 *    the removal without end until the watch is closed (nodejs/node#61398), so
 *    the watch closes by itself.
 *
 * @evidence contracts/testing.md#behavioral-verification The production recorder, deferral, request and watch run on real files. A start is counted by its request for the workers' environment, which it makes once and only with projects to build.
 * @evidence contracts/testing.md#independent-expectations The recorded list has two projects, so what is left after the reported and the served ones follows from the fixture.
 * @evidence contracts/testing.md#distinguishing-cases No compile, the entry's compile, a repeated one, one after the stop, an unlisted dependency, a list with nothing left, a request from the run directory and a removed run directory are separate runs.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary runs and store, stops every run it prepared and removes them. An inspector option in the worker environment keeps every start from spawning a process.
 */
export async function test_dependency_prebuild_starts_at_the_first_compile_of_a_run(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-prebuild-defer-"));
  const prepared: RuntimeDependencyPrebuild.Deferred[] = [];
  try {
    const store = path.join(root, "store");
    const entry = path.join(root, "main.ts");
    const tsconfig = path.join(root, "tsconfig.json");
    const first = path.join(root, "first.json");
    const second = path.join(root, "second.json");
    fs.writeFileSync(first, "{}");
    fs.writeFileSync(second, "{}");
    const prepare = (name: string) => {
      const runDir = path.join(root, name);
      fs.mkdirSync(runDir);
      const run = { runDir, starts: 0 };
      const prebuild = RuntimeDependencyPrebuild.defer({
        runDir,
        store,
        orphanCacheDir: path.join(root, "orphans"),
        entry,
        tsconfig,
        projectRoot: root,
        plugins: undefined,
        environment: () => {
          ++run.starts;
          return { NODE_OPTIONS: "--inspect" };
        },
      });
      prepared.push(prebuild);
      return Object.assign(run, { prebuild });
    };

    const served = path.join(root, "served");
    fs.mkdirSync(served);
    for (const project of [first, second])
      RuntimeDependencyPrebuild.note(served, project);
    RuntimeDependencyPrebuild.remember({
      runDirs: [served],
      completed: true,
      store,
      entry,
      tsconfig,
      plugins: undefined,
    });

    const stored = prepare("stored");
    stored.prebuild.listen();
    await stored.prebuild();
    stored.prebuild.compile();
    assert.equal(stored.starts, 0, "a stored or stopped run starts no worker");

    const edited = prepare("edited");
    edited.prebuild.compile();
    edited.prebuild.compile();
    edited.prebuild.compile(first);
    assert.equal(edited.starts, 1, "the entry's compile starts workers once");

    const unlisted = prepare("unlisted");
    unlisted.prebuild.compile(path.join(root, "unlisted.json"));
    assert.equal(unlisted.starts, 0, "an unlisted project says nothing");

    const last = prepare("last");
    RuntimeDependencyPrebuild.note(last.runDir, second);
    last.prebuild.compile(first);
    assert.equal(last.starts, 0, "nothing is left beside the compile");

    const requested = prepare("requested");
    requested.prebuild.listen();
    await waitFor(
      () => {
        if (requested.starts !== 0) return true;
        // The platform can report nothing in the first moments of a watch.
        RuntimeDependencyPrebuild.request(requested.runDir, first);
        return false;
      },
      "the launcher answers a request",
      { turns: 300 },
    );
    assert.equal(requested.starts, 1, "the sibling's worker starts once");

    if (process.platform === "win32") {
      const open = new Set<number>();
      const hook = createHook({
        init: (id, type) => {
          if (type === "FSEVENTWRAP") open.add(id);
        },
        destroy: (id) => {
          open.delete(id);
        },
      }).enable();
      try {
        const removed = prepare("removed");
        removed.prebuild.listen();
        removed.prebuild.listen();
        assert.equal(open.size, 1, "the launcher listens");
        fs.rmSync(removed.runDir, { recursive: true });
        await waitFor(
          () => open.size === 0,
          "the watch ends with its directory",
          { turns: 300 },
        );
      } finally {
        hook.disable();
      }
    }
  } finally {
    await Promise.all(prepared.map((prebuild) => prebuild()));
    fs.rmSync(root, { force: true, recursive: true });
  }
}
