import assert from "node:assert/strict";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import type { TtscTrackedInputScope } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscTrackedInputScope";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { createProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createProjectMutationTracker";
import { LINUX_WATCH_HELPER } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/LINUX_WATCH_HELPER";
import { getLinuxWatchHelper } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/getLinuxWatchHelper";
import { usesLinuxWatchHelper } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/usesLinuxWatchHelper";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyHelperProcess } from "../../internal/watch-broker/supplyHelperProcess";

/**
 * Verifies each tracker asks the Linux helper for the directories that can
 * change its answer, and for no other.
 *
 * Linux gives a process a limited number of watches. A tracker that opened one
 * for every installed package would use them up, and one that left out a
 * directory would count its silence as proof.
 *
 * 1. Open the project tracker over sources and installed packages.
 * 2. Open the input tracker over a file, a listed directory, an absent path and a
 *    plugin source of the same project.
 * 3. Compare the requests of the helper process with the expected directories.
 *
 * @evidence contracts/testing.md#behavioral-verification Both tracker constructors run whole up to the request lines of the helper process.
 * @evidence contracts/testing.md#independent-expectations The expected directories follow from what each input is: the folders above it, the folder itself when it is listed, and everything below it when its content is unknown or is a plugin source.
 * @evidence contracts/testing.md#distinguishing-cases The same tree gives another list for each tracker, and installed packages lie beside and inside the watched folders.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with a supplied helper process. Only systems that use the Linux helper reach these requests, so the unit asserts the selection alone on the others.
 */
export async function test_linux_trackers_watch_only_the_directories_they_need(): Promise<void> {
  const linux = process.platform !== "win32" && process.platform !== "darwin";
  assert.equal(usesLinuxWatchHelper(DEFAULT_FILESYSTEM_OPERATIONS), linux);
  if (!linux) return;
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "listed/below/a.ts": "export {};\n",
      "node_modules/pkg/index.js": "\n",
      "plugin/go.mod": "module plugin\n",
      "plugin/internal/a.go": "package internal\n",
      "plugin/node_modules/pkg/index.js": "\n",
      "src/deep/main.ts": "export {};\n",
      "src/other/b.ts": "export {};\n",
    }),
  );
  const at = (...names: string[]): string => path.join(root, ...names);
  const previous = LINUX_WATCH_HELPER.current;
  const watched = async (
    open: () => Promise<TtscProjectMutationTracker>,
  ): Promise<string[]> => {
    const processes = supplyHelperProcess();
    LINUX_WATCH_HELPER.current = undefined;
    LINUX_WATCH_HELPER.refused.delete(BINARY);
    assert.ok(
      getLinuxWatchHelper({
        resolveBinary: () => BINARY,
        spawn: processes.spawn,
      }),
    );
    const child = processes.children[0]!;
    const directories: string[] = [];
    let tracker: TtscProjectMutationTracker | undefined;
    const opening = open().then((opened) => (tracker = opened));
    for (let turn = 0; turn < 100 && tracker === undefined; ++turn) {
      for (const line of String(child.stdin.read() ?? "").split("\n")) {
        if (line === "") continue;
        const { id, path: directory } = JSON.parse(line) as {
          id: number;
          path: string;
        };
        directories.push(path.relative(root, directory));
        child.stdout.write(JSON.stringify({ id, ready: true }) + "\n");
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const { close, failed } = await opening;
    close();
    assert.equal(failed, false);
    return directories.sort();
  };
  try {
    assert.deepEqual(
      await watched(() =>
        createProjectMutationTracker(
          [{ path: root, relevant: true, signature: "" }],
          new Set(),
        ),
      ),
      [
        "",
        "listed",
        path.join("listed", "below"),
        "plugin",
        path.join("plugin", "internal"),
        "src",
        path.join("src", "deep"),
        path.join("src", "other"),
      ],
    );
    const scopes = new Map<string, TtscTrackedInputScope>([
      [at("src", "deep", "main.ts"), "content"],
      [at("listed"), "children"],
      [at("plugin"), "tree"],
    ]);
    assert.deepEqual(
      await watched(() =>
        createHostInputMutationTracker(
          [...scopes.keys(), at("absent", "types.d.ts")],
          DEFAULT_FILESYSTEM_OPERATIONS,
          new Set(),
          "all",
          root,
          scopes,
        ),
      ),
      [
        "",
        "listed",
        "plugin",
        path.join("plugin", "internal"),
        "src",
        path.join("src", "deep"),
      ],
    );
  } finally {
    LINUX_WATCH_HELPER.current = previous;
    LINUX_WATCH_HELPER.refused.delete(BINARY);
  }
}

const BINARY = "/supplied/ttsc-linux-trackers";
