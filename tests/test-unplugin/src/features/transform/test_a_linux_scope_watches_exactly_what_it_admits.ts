import assert from "node:assert/strict";
import path from "node:path";

import { openRecursiveWatch } from "../../../../../packages/unplugin/src/core/observer/openRecursiveWatch";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { openDirectoryWatch } from "../../../../../packages/unplugin/src/core/transform/tracker/openDirectoryWatch";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyWatchHelpers } from "../../internal/watch-broker/supplyWatchHelpers";

/**
 * Verifies a scope on Linux asks its helper for each admitted directory and no
 * other, and gives up the ones that are no longer admitted.
 *
 * Linux limits the number of watches of a user. One for each directory below
 * `node_modules` uses them up, and one too few loses edits.
 *
 * 1. Open an observer scope, answer each directory, then narrow and close it.
 * 2. Refuse a scope at its first directory.
 * 3. Watch one directory alone, and a tree with and without a filter.
 * 4. Hand the request to a supplied watch, and refuse a foreign view without one.
 *
 * @evidence contracts/testing.md#behavioral-verification openRecursiveWatch and openDirectoryWatch run over a supplied helper, and every request is compared.
 * @evidence contracts/testing.md#independent-expectations The test made the directories and wrote the filters, so it knows which ones need a watch. The requests are the protocol of the helper.
 * @evidence contracts/testing.md#distinguishing-cases An admitted against a refused directory, before and after a narrowing, one directory against a tree, and a supplied against a missing watch.
 * @evidence contracts/testing.md#execution-ownership One in-process unit that covers this backend on every system. No process runs, and the helpers of this process are restored.
 */
export async function test_a_linux_scope_watches_exactly_what_it_admits(): Promise<void> {
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-linux-scope-"),
  );
  TestProject.writeFiles(root, {
    "node_modules/pkg/index.d.ts": "",
    "src/deep/a.ts": "",
  });
  const at = (...names: string[]): string => path.join(root, ...names);
  /** Run a row over a helper of its own, so a failure shifts no later id. */
  const row = (
    name: string,
    body: (scene: {
      errors: () => number;
      heard: [string, string | null][];
      helper: ReturnType<
        ReturnType<typeof supplyWatchHelpers>["startLinuxHelper"]
      >;
      listener: (type: string, file: string | null) => void;
      onError: () => void;
    }) => void | Promise<void>,
  ): Promise<void> =>
    ledger.rowAsync(name, async () => {
      const helpers = supplyWatchHelpers();
      const heard: [string, string | null][] = [];
      let errors = 0;
      try {
        await body({
          errors: () => errors,
          heard,
          helper: helpers.startLinuxHelper(),
          listener: (type, file) => void heard.push([type, file]),
          onError: () => void ++errors,
        });
      } finally {
        helpers.dispose();
      }
    });

  await row("a scope that narrows", async (scene) => {
    const { heard, listener, onError } = scene;
    const { requests, say } = scene.helper;
    let deep = true;
    const scope = openRecursiveWatch(
      root,
      listener,
      onError,
      (directory) =>
        !directory.includes("node_modules") &&
        (deep || directory !== at("src", "deep")),
    );
    assert.deepEqual(requests(), [{ id: 1, op: "add", path: root }]);
    await say({ id: 1, ready: true });
    assert.deepEqual(requests(), [{ id: 2, op: "add", path: at("src") }]);
    await say({ id: 2, ready: true });
    assert.deepEqual(requests(), [
      { id: 3, op: "add", path: at("src", "deep") },
    ]);
    assert.deepEqual(heard, [], "one directory does not hear yet");
    await say({ id: 3, ready: true });
    assert.deepEqual(heard.splice(0), [["rename", null]]);
    await say({ id: 3, name: "a.ts", type: "change" });
    assert.deepEqual(heard.splice(0), [
      ["change", path.join("src", "deep", "a.ts")],
    ]);
    scope.prune!();
    assert.deepEqual(requests(), [], "every directory is still admitted");
    deep = false;
    scope.prune!();
    assert.deepEqual(requests(), [{ id: 3, op: "remove" }]);
    await say({ id: 3, name: "a.ts", type: "change" });
    assert.deepEqual(heard, []);
    scope.close();
    assert.deepEqual(requests(), [
      { id: 1, op: "remove" },
      { id: 2, op: "remove" },
    ]);
    scope.prune!();
    assert.deepEqual(requests(), []);
  });

  await row("a scope the helper refuses", async (scene) => {
    const { errors, heard, listener, onError } = scene;
    const { requests, say } = scene.helper;
    const refused = openRecursiveWatch(root, listener, onError);
    assert.deepEqual(requests(), [{ id: 1, op: "add", path: root }]);
    await say({ error: "no space left on device", id: 1 });
    assert.equal(errors(), 1, "it fails once");
    assert.deepEqual(heard, [], "and asks for no recheck");
    refused.close();
  });

  await row("one directory", async (scene) => {
    const { requests, say } = scene.helper;
    const single = openDirectoryWatch(
      DEFAULT_FILESYSTEM_OPERATIONS,
      at("src"),
      scene.listener,
      scene.onError,
    );
    assert.deepEqual(requests(), [{ id: 1, op: "add", path: at("src") }]);
    await say({ id: 1, ready: true });
    assert.equal(await single.ready, true);
    assert.deepEqual(requests(), []);
    single.close();
    assert.deepEqual(requests(), [{ id: 1, op: "remove" }]);
  });
  for (const [name, admit, watched] of [
    ["a whole tree", undefined, ["node_modules", "src"]],
    ["a filtered tree", (directory) => directory === at("src"), ["src"]],
  ] as [string, ((directory: string) => boolean) | undefined, string[]][])
    await row(name, async (scene) => {
      const { requests, say } = scene.helper;
      const tree = openDirectoryWatch(
        DEFAULT_FILESYSTEM_OPERATIONS,
        root,
        scene.listener,
        scene.onError,
        true,
        admit,
      );
      const [added] = requests() as { id: number }[];
      await say({ id: added!.id, ready: true });
      assert.deepEqual(
        (requests() as { path: string }[]).map((entry) => entry.path).sort(),
        watched.map((directory) => at(directory)),
      );
      tree.close();
    });

  const foreign = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    platform: process.platform === "win32" ? "linux" : "win32",
  } as const;
  await row("a supplied watch", ({ helper, listener, onError }) => {
    const handle = { close: () => undefined };
    let request: unknown[] = [];
    const opened = openDirectoryWatch(
      {
        ...foreign,
        watch: (...args) => {
          request = args;
          return handle;
        },
      },
      root,
      listener,
      onError,
      true,
    );
    assert.equal(opened, handle);
    assert.deepEqual(request, [root, listener, onError, true]);
    assert.deepEqual(helper.requests(), []);
  });
  await row("a foreign view without a watch", (scene) => {
    assert.throws(
      () => openDirectoryWatch(foreign, root, scene.listener, scene.onError),
      /requires its own watch capability/,
    );
    assert.deepEqual(scene.helper.requests(), []);
  });
  ledger.throwIfFailed("the watches of a Linux scope");
}
