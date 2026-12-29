import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LINUX_DIRECTORY_WATCHES } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/LINUX_DIRECTORY_WATCHES";
import { openLinuxDirectoryObserver } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/openLinuxDirectoryObserver";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyWatchHelpers } from "../../internal/watch-broker/supplyWatchHelpers";

/**
 * Verifies two observers of one tree use one watch for each folder, and each
 * folder is watched until its last observer closes.
 *
 * Linux limits the watches of a user. A folder watched twice, or a package that
 * nobody asked for, brings a large workspace to that limit, and a watch that
 * ends with its first observer leaves the other one deaf.
 *
 * 1. Open two observers over sources and twenty packages that neither admits.
 * 2. Add a source folder and a package, and assert only the source is watched.
 * 3. Track a file, a package and a wider package for the first observer, and
 *    assert exactly the folders on the way to each.
 * 4. Close the first observer, then the second one.
 *
 * @evidence contracts/testing.md#behavioral-verification Two observers run over a real tree and a supplied helper, and the watched folders of the process are compared after each step.
 * @evidence contracts/testing.md#independent-expectations The test planted the folders and wrote the rule of admission, so each list follows from the tree and the request.
 * @evidence contracts/testing.md#distinguishing-cases A new source folder against a new package, a tracked file against a tracked folder, and a widening that is asked for against one that is only allowed.
 * @evidence contracts/testing.md#execution-ownership One in-process unit that covers this backend on every system. No helper process and no native watch runs, and the helpers of this process are restored.
 */
export async function test_two_linux_observers_share_their_directories(): Promise<void> {
  const root = path.resolve(TestProject.tmpdir("ttsc-linux-admission-"));
  TestProject.writeFiles(root, {
    "src/main.ts": "export {};\n",
    "src/feature/view.ts": "export {};\n",
    ...Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [
        `node_modules/pkg-${index}/lib/index.d.ts`,
        "export {};\n",
      ]),
    ),
  });
  const packages = path.join(root, "node_modules");
  const widened = path.join(packages, "pkg-7");
  let expand = false;
  let errors = 0;
  const heard: (string | null)[] = [];
  const open = (listener: (type: string, file: string | null) => void) =>
    openLinuxDirectoryObserver(
      root,
      (directory) =>
        !directory.startsWith(packages) ||
        (expand && directory.startsWith(widened)),
      listener,
      () => void ++errors,
    );
  const watched = (): string[] =>
    [...LINUX_DIRECTORY_WATCHES.keys()]
      .filter(
        (directory) =>
          directory === root || directory.startsWith(root + path.sep),
      )
      .map((directory) => path.relative(root, directory).replace(/\\/g, "/"))
      .sort();

  const helpers = supplyWatchHelpers();
  const helper = helpers.startLinuxHelper();
  /** The id of each folder's watch, in the order of the requests. */
  const added: [string, number][] = [];
  const idOf = (directory: string): number =>
    added.find(([name]) => name === directory)![1];
  /** Answer every request, also the ones that an answer causes. */
  const answer = async (): Promise<void> => {
    for (;;) {
      await helpers.turn();
      const requests = helper.requests() as {
        id: number;
        op: string;
        path?: string;
      }[];
      if (requests.length === 0) return;
      for (const { id, op, path: directory } of requests)
        if (op === "add") {
          added.push([path.relative(root, directory!), id]);
          await helper.say({ id, ready: true });
        } else if (op === "sync") await helper.say({ id, synced: true });
    }
  };
  let first: ReturnType<typeof open> | undefined;
  let second: ReturnType<typeof open> | undefined;
  try {
    first = open((_type, file) => heard.push(file));
    second = open(() => undefined);
    await answer();
    assert.deepEqual(await Promise.all([first.ready, second.ready]), [
      true,
      true,
    ]);
    assert.deepEqual(watched(), ["", "src", "src/feature"]);
    assert.equal(added.length, 3, "one watch for each folder of both");

    fs.mkdirSync(path.join(root, "src", "later"));
    fs.mkdirSync(path.join(packages, "pkg-new"));
    await helper.say({ id: idOf("src"), type: "rename", name: "later" });
    await helper.say({ id: idOf(""), type: "rename", name: "node_modules" });
    await answer();
    assert.deepEqual(watched(), ["", "src", "src/feature", "src/later"]);
    assert.equal(added.length, 4, "the packages stay out");
    const later = path.join("src", "later");
    fs.writeFileSync(path.join(root, later, "new.ts"), "export {};\n");
    await helper.say({ id: idOf(later), type: "change", name: "new.ts" });
    assert.ok(heard.includes(path.join(later, "new.ts")));

    first.track(path.join(packages, "pkg-3", "lib", "index.d.ts"));
    await answer();
    const tracked = [
      "",
      "node_modules",
      "node_modules/pkg-3",
      "node_modules/pkg-3/lib",
      "src",
      "src/feature",
      "src/later",
    ];
    assert.deepEqual(watched(), tracked, "the folders on the way to a file");
    first.track(path.join(packages, "pkg-5"));
    await answer();
    tracked.splice(4, 0, "node_modules/pkg-5");
    assert.deepEqual(watched(), tracked, "a folder without its children");

    first.track(widened);
    await answer();
    tracked.splice(5, 0, "node_modules/pkg-7");
    expand = true;
    first.track(widened);
    await answer();
    assert.deepEqual(watched(), tracked, "a live folder is not listed again");
    first.track(widened, true);
    await answer();
    tracked.splice(6, 0, "node_modules/pkg-7/lib");
    assert.deepEqual(watched(), tracked, "the widening that is asked for");
    assert.equal(errors, 0);

    first.close();
    assert.deepEqual(
      watched(),
      ["", "src", "src/feature", "src/later"],
      "the second observer keeps what both had",
    );
    second.close();
    assert.deepEqual(watched(), []);
  } finally {
    first?.close();
    second?.close();
    helpers.dispose();
  }
}
