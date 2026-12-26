import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a folded file key cannot hide a replaced directory (#3217).
 *
 * 1. Warm the parent policy of a file. Name an unrelated path, then a differently
 *    spelled parent of that file.
 * 2. Add a child under a directory that shares the file's folded name. Name the
 *    directory and ask for its child's key again.
 * 3. Withdraw the file, repeat the directory check, then restore the file alone.
 *    Its rename must leave an unrelated policy alone.
 *
 * @evidence contracts/testing.md#behavioral-verification Real membership reports and recorded notifications drive the topology. The supplied case observer records which policies it requests.
 * @evidence contracts/testing.md#independent-expectations A directory can acquire another policy on replacement. A leaf can change only its own parent's policy.
 * @evidence contracts/testing.md#distinguishing-cases A file alone, a directory alone and a collision distinguish the child count from the folded file bucket. The collision needs a volume on which the names coexist.
 * @evidence contracts/testing.md#execution-ownership The unit owns the files, compiler answers and observer callbacks. No compiler or native watcher starts.
 */
export async function test_watch_topology_rechecks_folded_directories(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-folded-directory-"),
  );
  const write = (name: string, text = "export {};"): string => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  const tsconfig = write(
    "tsconfig.json",
    '{"compilerOptions":{"noEmit":true}}',
  );
  const leaf = write("src/a.ts");
  const other = write("other/kept.ts");
  const directory = path.join(root, "src", "A.ts");
  const asked = new Set<string>();
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  let members = [leaf, other];
  const topology = new WatchTopology(
    { cwd: root, files: [], tsconfig },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: () => undefined,
      onMembershipCandidates: async () => "same",
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => members,
    () => (parent) => {
      asked.add(parent);
      return true;
    },
    undefined,
    async () => members,
    undefined,
    { platform: "win32", streams: () => true },
  );
  const hear = async (file: string, event: "change" | "rename") => {
    const watch = recorder.watchers.find(
      ({ active, location }) => active && location === root,
    );
    assert.ok(watch);
    watch.listener(event, path.relative(root, file));
    await topology.whenIdle();
  };
  const rechecks = async (file: string, renamed: string) => {
    await hear(file, "change");
    asked.clear();
    await hear(renamed, "rename");
    await hear(file, "change");
    return asked.has(path.dirname(file));
  };
  try {
    topology.refresh(false);
    await topology.whenIdle();
    const ascii = /^[\x00-\x7f]*$/.test(root);
    if (ascii)
      assert.equal(await rechecks(leaf, path.join(root, "noise.log")), false);
    assert.equal(
      await rechecks(leaf, path.join(root, "SRC", "a.ts")),
      true,
      "folded directory retained its case policy after an alias rename",
    );
    if (!fs.existsSync(directory)) {
      const child = write("src/A.ts/Child.ts");
      for (const includeLeaf of [true, false]) {
        members = includeLeaf ? [leaf, other, child] : [other, child];
        topology.refresh(true, members, undefined, Date.now() + 5_000);
        await topology.whenIdle();
        assert.equal(
          await rechecks(child, directory),
          true,
          "folded directory retained its case policy",
        );
      }
      members = [leaf, other];
      topology.refresh(true, members, undefined, Date.now() + 5_000);
      await topology.whenIdle();
      if (ascii) assert.equal(await rechecks(other, leaf), false);
    }
  } finally {
    topology.close();
  }
}
