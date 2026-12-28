import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import type { TtscTrackedInputScope } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscTrackedInputScope";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { createPathAliasMatcher } from "../../../../../packages/unplugin/src/core/transform/tracker/createPathAliasMatcher";
import { createProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createProjectMutationTracker";
import { pathTraversesSymbolicLink } from "../../../../../packages/unplugin/src/core/transform/tracker/pathTraversesSymbolicLink";
import { TestProject } from "../../../../utils/src/TestProject";
import { createAliasingVolume } from "../../internal/createAliasingVolume";

/**
 * Verifies a tracker is failed wherever it has no directory that it can watch
 * and recognize again, and that it covers a plugin source outside the project.
 *
 * A tracker that is not failed counts silence as proof. Without a watch there
 * is only silence, so an old output would be served for ever.
 *
 * 1. Track no directory, directories on two drives, a root without a known case
 *    policy and a root without an identity.
 * 2. Track two sibling directories, replace their common root and verify it.
 * 3. Track an outside plugin source, and report files inside and below a directory
 *    that no build of a plugin reads.
 * 4. Track more outside directories than the limit, some of them linked or alone
 *    in their package.
 * 5. Compare a name with two known names that differ only in an accent.
 *
 * @evidence contracts/testing.md#behavioral-verification Both tracker constructors run whole over supplied watches and real or listed entries.
 * @evidence contracts/testing.md#independent-expectations Silence proves something only about a directory that is watched and still the same one. A build of a plugin reads its own sources and no installed package below them.
 * @evidence contracts/testing.md#distinguishing-cases Each refused root opens no watch, while the siblings open exactly one, and only the replaced root fails later.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. Every watch is supplied, so no process and no native watch starts.
 */
export async function test_mutation_tracker_gives_up_where_it_cannot_watch(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "project/one/a.ts": "export {};\n",
      "project/two/b.ts": "export {};\n",
      "plugin/go.mod": "module plugin\n",
      "plugin/node_modules/other/index.js": "\n",
    }),
  );
  const at = (...names: string[]): string => path.join(root, ...names);
  const watches = new Map<
    string,
    (eventType: string, filename: string | null) => void
  >();
  const filesystem: TtscTransformFilesystemOperations = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    caseSensitive: () => true,
    watch: (directory, listener) => {
      watches.set(directory, listener);
      return { close: () => undefined };
    },
  };
  const project = (
    directories: string[],
    operations: Partial<TtscTransformFilesystemOperations> = {},
  ) =>
    createProjectMutationTracker(
      directories.map((directory) => ({
        path: directory,
        relevant: true,
        signature: "",
      })),
      new Set(),
      { ...filesystem, ...operations },
    );

  // 1. Nothing to watch, or nothing that could be recognized again.
  const nowhere = (): never => {
    throw new Error("ENOENT");
  };
  for (const [name, tracker] of [
    ["no directory", await project([])],
    [
      "two drives",
      await project(["C:\\project", "D:\\shared"], { platform: "win32" }),
    ],
    [
      "an unknown case policy",
      await project([at("project")], { caseSensitive: () => undefined }),
    ],
    [
      "a root without an identity",
      await project([at("project")], { statBigInt: nowhere }),
    ],
    [
      "an input without an identity",
      await createHostInputMutationTracker(
        [at("plugin", "go.mod")],
        { ...filesystem, statBigInt: nowhere },
        new Set(),
      ),
    ],
  ] as const) {
    assert.equal(tracker.failed, true, name);
    tracker.close();
    assert.equal(tracker.failed, true, `${name}: closed`);
  }
  assert.equal(watches.size, 0, "a failed tracker opens no watch");
  const unmeasured = await createHostInputMutationTracker(
    [at("plugin", "go.mod")],
    { ...filesystem, caseSensitive: () => undefined },
    new Set([at("plugin", "go.mod")]),
  );
  assert.deepEqual(
    [unmeasured.failed, unmeasured.covered?.size],
    [false, 0],
    "an input of unknown case policy keeps its own proof",
  );
  watches.clear();

  // 2. Siblings are watched from their common root, which has to stay.
  const siblings = await project([at("project", "one"), at("project", "two")]);
  assert.equal(siblings.failed, false);
  assert.deepEqual([...watches.keys()], [at("project")]);
  siblings.verifyLocations!();
  assert.equal(siblings.failed, false, "the root is the same one");
  await TestProject.rename(at("project"), at("moved"));
  fs.mkdirSync(at("project"));
  siblings.verifyLocations!();
  assert.equal(siblings.failed, true, "another directory took its place");
  watches.clear();

  // 3. The sources of a plugin outside the project.
  const plugin = await createHostInputMutationTracker(
    [at("plugin")],
    filesystem,
    new Set(),
    "all",
    undefined,
    new Map<string, TtscTrackedInputScope>([[at("plugin"), "tree"]]),
  );
  assert.deepEqual([...watches.keys()], [at("plugin")]);
  const report = watches.get(at("plugin"))!;
  report("change", path.join("node_modules", "other", "index.js"));
  assert.deepEqual([...plugin.changes], [], "no build reads this file");
  report("change", "driver.go");
  assert.deepEqual([...plugin.changes], [at("plugin", "driver.go")]);
  plugin.close();
  watches.clear();

  // 4. Only two directories of one package can share a watch.
  const outside = Array.from({ length: 17 }, (_, index) =>
    at("outside", `p${index}`, "main.d.ts"),
  );
  TestProject.writeFiles(
    root,
    Object.fromEntries(
      outside
        .flatMap((file) => [
          file,
          path.join(path.dirname(file), "package.json"),
        ])
        .map((file) => [path.relative(root, file), "{}\n"]),
    ),
  );
  const linked = path.dirname(outside[0]!);
  const spread = await createHostInputMutationTracker(
    outside,
    {
      ...filesystem,
      realpath: (location) =>
        location === linked
          ? `${linked}-target`
          : fs.realpathSync.native(location),
    },
    new Set(),
  );
  assert.equal(spread.failed, true, "no two directories share a package");
  assert.equal(watches.size, 0);

  // 5. The comparable form of both names is the same.
  const volume = createAliasingVolume({
    aliases: [["\u00e9.ts", "E.TS"]],
    realpath: "asked",
  });
  volume.write("/work/\u00e9.ts");
  volume.write("/work/\u00e8.ts");
  volume.write("/work/n.ts");
  const matches = createPathAliasMatcher(
    () => ["/work/\u00e9.ts", "/work/\u00e8.ts"],
    createHostPathIdentityContext(volume.filesystem),
    volume.filesystem,
  );
  assert.equal(matches("/work/E.TS", "/work"), true, "a folded name");
  assert.equal(matches("/work/n.ts", "/work"), false, "a name of its own");
  assert.equal(matches("/other/E.TS", "/work"), false, "outside the root");
  assert.equal(
    pathTraversesSymbolicLink("/work/n.ts", volume.filesystem, new Map()),
    false,
    "the walk ends at the root of the volume",
  );
}
