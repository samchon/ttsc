import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a watch starts a build with a fresh plugin load when a file that
 * decided a plugin descriptor changes (samchon/ttsc#3937).
 *
 * The watch was told those files only after a load had failed. An edit of what
 * a good descriptor read, or listed in `hostInputs`, started no build.
 *
 * 1. Follow a file beside the sources, an absent one, one in a folder nothing else
 *    watches, one beside a source of another folder, and one inside ttsc's own
 *    build cache. Only the folders nobody hears get a watch.
 * 2. Edit each present file, create the absent one and remove it: each is reported
 *    once, as a change of the configuration, with the moment it was made
 *    (samchon/ttsc#3903). A neighbour in each folder reports nothing.
 * 3. Follow the same files again: no watch opens.
 * 4. Report a Program without the source of the other folder, whose watch ends. An
 *    edit of the input there is still reported.
 * 5. Name a file saved after its load began: it is reported at once, and an absent
 *    one beside it is not (samchon/ttsc#3903). The same file is not reported
 *    when its load began later.
 * 6. Follow no file: an edit reports nothing. After the watch closed, a new set
 *    opens nothing.
 *
 * The steps run on a backend that hears one folder at a time, and on one that
 * hears a whole tree.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded events over real files. The case observes the changes it reports and the watches it opens.
 * @evidence contracts/testing.md#independent-expectations The case makes each edit. `config` is the kind for which the watch loads the plugins again, and the folders of the project fix which of them the sources already cover.
 * @evidence contracts/testing.md#distinguishing-cases A topology without the inputs reports none of the edits. A present, an absent and a removed file, a neighbour, a covered folder, an uncovered one and the passed-over cache stand against each other, and step 4 fails if the watch relies on a folder that was given up. One file is named by a load that began before it was saved and by one that began after.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary projects and recorded watchers. No compiler, process or OS subscription starts.
 */
export async function test_watch_topology_follows_the_files_a_descriptor_named(): Promise<void> {
  const failures = new TestFailureLedger();
  await failures.rowAsync("one folder at a time", () => watch("linux"));
  await failures.rowAsync("a whole tree", () => watch("win32"));
  failures.throwIfFailed("a file of a descriptor is not followed");
}

/** A load that began after every edit. */
const LATER = Number.MAX_SAFE_INTEGER;

/** Take one project through every step. */
async function watch(platform: "linux" | "win32"): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-descriptor-"),
  );
  const at = (name: string): string => path.join(root, name);
  TestProject.writeFiles(root, {
    "build-cache/generated.yml": "one\n",
    "extra/peer.ts": "export {};\n",
    "extra/rules.yml": "one\n",
    "main.ts": "export {};\n",
    "rules.yml": "one\n",
    "tools/entry.yml": "one\n",
    // A pattern would have the watch of the sources enter every folder.
    "tsconfig.json": JSON.stringify({ files: ["main.ts"] }),
  });
  const inputs = [
    "absent.yml",
    "build-cache/generated.yml",
    "extra/rules.yml",
    "rules.yml",
    "tools/entry.yml",
  ];
  let members = [at("main.ts"), at("extra/peer.ts")];
  const changes: string[] = [];
  /** The moments the watch told with the changes. */
  const times: (number | undefined)[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cacheDir: at("build-cache"),
      cwd: root,
      files: [],
      projectRoot: root,
      tsconfig: at("tsconfig.json"),
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: ({ kind, path: file }, changedAt) => {
        changes.push(
          `${kind} ${file && path.relative(root, file).split(path.sep).join("/")}`,
        );
        times.push(changedAt);
      },
      onMembershipCandidates: async () => "same",
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => members,
    undefined,
    undefined,
    async () => members,
    undefined,
    { platform, streams: () => platform === "win32" },
  );
  const settled = async (): Promise<string[]> => {
    await topology.whenIdle();
    return changes.splice(0);
  };
  /** Have the system tell of an entry, and take what the watch reported. */
  const hear = (name: string, event: string): Promise<string[]> => {
    deliverWatchEvent(recorder.watchers, at(name), event);
    return settled();
  };
  try {
    topology.refresh(false, members, undefined, Number.MAX_SAFE_INTEGER);
    await settled();

    // 1.
    const before = recorder.watchers.length;
    topology.setDescriptorInputs(inputs.map(at), LATER);
    assert.deepEqual(await settled(), []);
    assert.deepEqual(
      recorder.watchers
        .slice(before)
        .map(({ location }) => path.relative(root, location))
        .sort(),
      platform === "win32" ? [] : ["build-cache", "tools"],
      "the folders that got a watch",
    );

    // 2.
    const began = Date.now();
    for (const name of inputs.slice(1)) {
      fs.writeFileSync(at(name), "two and more\n");
      assert.deepEqual(await hear(name, "change"), [`config ${name}`]);
      const neighbour = path.posix.join(path.posix.dirname(name), "other.yml");
      fs.writeFileSync(at(neighbour), "one\n");
      assert.deepEqual(await hear(neighbour, "rename"), [], neighbour);
    }
    fs.writeFileSync(at("absent.yml"), "one\n");
    assert.deepEqual(await hear("absent.yml", "rename"), ["config absent.yml"]);
    fs.rmSync(at("absent.yml"));
    assert.deepEqual(await hear("absent.yml", "rename"), ["config absent.yml"]);
    assert.equal(times.length, inputs.length + 1);
    const heard = Date.now();
    for (const time of times)
      assert.ok(
        time !== undefined && time > began - 100 && time < heard + 100,
        `a change is told with the moment ${time}`,
      );

    // 3.
    const opened = recorder.watchers.length;
    topology.setDescriptorInputs(inputs.map(at), LATER);
    assert.deepEqual(await settled(), []);
    assert.equal(recorder.watchers.length, opened, "an equal set opens");

    // 4.
    const former = recorder.watchers.filter(
      ({ active, location }) => active && location === at("extra"),
    );
    members = members.slice(0, 1);
    topology.refresh(false, members, undefined, Number.MAX_SAFE_INTEGER);
    await settled();
    if (platform === "linux") {
      assert.notEqual(former.length, 0, "the source's folder had no watch");
      assert.ok(
        former.every(({ active }) => !active),
        "the case needs the watch of the source to end",
      );
    }
    fs.writeFileSync(at("extra/rules.yml"), "three, and even more\n");
    assert.deepEqual(await hear("extra/rules.yml", "change"), [
      "config extra/rules.yml",
    ]);

    // 5.
    const late = ["never.yml", "tools/late.yml"].map(at);
    fs.writeFileSync(late[1]!, "one\n");
    topology.setDescriptorInputs(late, 0);
    assert.deepEqual(await settled(), ["config tools/late.yml"]);
    assert.deepEqual(await hear("tools/late.yml", "change"), [], "told twice");
    topology.setDescriptorInputs([], LATER);
    topology.setDescriptorInputs(late, LATER);
    assert.deepEqual(await settled(), [], "it stood before the load");

    // 6.
    topology.setDescriptorInputs([], LATER);
    fs.writeFileSync(at("rules.yml"), "three, and even more\n");
    assert.deepEqual(await hear("rules.yml", "change"), []);
  } finally {
    topology.close();
  }
  const last = recorder.watchers.length;
  topology.setDescriptorInputs(inputs.map(at), LATER);
  assert.equal(recorder.watchers.length, last, "a closed watch opens another");
  assert.ok(recorder.watchers.every(({ active }) => !active));
}
