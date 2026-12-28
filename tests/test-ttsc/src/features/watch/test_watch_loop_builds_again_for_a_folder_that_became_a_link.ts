import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredWatchLoop } from "../../internal/AuthoredWatchLoop";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies that a folder of sources which becomes a link while a build runs is
 * built once more without another edit, and that its target is heard from then
 * on.
 *
 * The running build may have read the folder that is gone. Its report names the
 * same files, so nothing in it tells that they hold other text (#2901).
 *
 * 1. Edit a source. While its build runs, move a folder away and put a link to
 *    another folder in its place. Exactly one more build starts, and it is told
 *    the file behind the link. The build after an edit of that file is told it
 *    under the name the project uses.
 * 2. The same, but the running build read the new text already. It cannot tell, so
 *    the result is the same.
 * 3. Put an ordinary folder back while a build runs. One more build starts, and an
 *    edit in that folder is heard.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop and topology run over a real folder that a real link replaces; the builds they start and the changes they pass on are observed.
 * @evidence contracts/testing.md#independent-expectations One replaced folder holds one source with other text, so one build has to read it, and the project names it by its declared path.
 * @evidence contracts/testing.md#distinguishing-cases A build that read before and one that read after the replacement, a link and an ordinary folder as the successor, each under the watches of Linux, macOS and Windows.
 * @evidence contracts/testing.md#execution-ownership The unit owns three temporary projects and supplies the events and builds, so the replacement always falls inside a build. No process, thread or native watcher starts.
 */
export async function test_watch_loop_builds_again_for_a_folder_that_became_a_link(): Promise<void> {
  const platforms = ["linux", "darwin", "win32"] as const;
  const projects = (await AuthoredWatchLoop.projects(platforms.length)).map(
    (root) => {
      const outside = TestProject.physicalPath(
        TestProject.tmpdir("ttsc-watch-loop-behind-"),
      );
      const folder = path.join(root, "src", "feature");
      const write = (directory: string, value: number): string => {
        fs.mkdirSync(directory);
        fs.writeFileSync(
          path.join(directory, "value.ts"),
          `export const value = ${value};\n`,
        );
        return directory;
      };
      write(folder, 1);
      return {
        folder,
        gone: (name: string) => path.join(outside, name),
        root,
        targets: [2, 3].map((value) =>
          write(path.join(outside, `target-${value}`), value),
        ),
        successor: write(path.join(outside, "successor"), 4),
      };
    },
  );
  await waitPastFileTimeSlack(projects[0]!.root);
  for (const [index, project] of projects.entries())
    await follow(platforms[index]!, project);
}

async function follow(
  platform: "darwin" | "linux" | "win32",
  project: {
    folder: string;
    gone: (name: string) => string;
    root: string;
    successor: string;
    targets: string[];
  },
): Promise<void> {
  const { folder, gone, root, successor, targets } = project;
  const file = path.join(folder, "value.ts");
  const named = (message: string): string => `${platform}: ${message}`;
  const watch = AuthoredWatchLoop.open(root, [], false, {
    platform,
    streams: () => true,
  });
  /** Replace the folder while a build runs; answers how many builds followed. */
  const during = async (
    replace: () => void,
    late: boolean,
  ): Promise<number> => {
    const before = await watch.settle();
    watch.next(() => {
      const early = watch.members();
      replace();
      watch.deliver(folder, "rename");
      return { programFiles: late ? watch.members() : early };
    });
    watch.edit("main.ts");
    const after = await watch.settle();
    watch.builds.splice(0, watch.builds.length - 1);
    return after - before;
  };
  /** Edit a source in the folder where it really lies. */
  const edit = async (directory: string): Promise<void> => {
    const before = await watch.settle();
    watch.builds.length = 0;
    const location = path.join(directory, "value.ts");
    fs.writeFileSync(location, `export const edited = "${directory}";\n`);
    watch.deliver(location, "change");
    assert.equal(
      (await watch.settle()) - before,
      1,
      named("an edit in the new folder is built"),
    );
    assert.deepEqual(
      watch.builds[0]!.changed,
      [file],
      named("under its declared name"),
    );
  };
  const link = (target: string): void =>
    fs.symlinkSync(
      target,
      folder,
      process.platform === "win32" ? "junction" : "dir",
    );
  const unlink = (): void =>
    process.platform === "win32" ? fs.rmdirSync(folder) : fs.unlinkSync(folder);
  try {
    assert.equal(await watch.settle(), 1);

    // 1. and 2.
    for (const [index, target] of targets.entries()) {
      assert.equal(
        await during(() => {
          if (index === 0) fs.renameSync(folder, gone("first"));
          else unlink();
          link(target);
        }, index === 1),
        2,
        named("the edit is built, then the folder once"),
      );
      assert.ok(
        watch.builds[0]!.changed?.includes(file),
        named("the build is told the file behind the link"),
      );
      await edit(target);
    }

    // 3.
    assert.equal(
      await during(() => {
        unlink();
        fs.renameSync(successor, folder);
      }, false),
      2,
      named("the edit is built, then the ordinary folder once"),
    );
    await edit(folder);
  } finally {
    await watch.stop();
  }
  assert.deepEqual(watch.errors, []);
}
