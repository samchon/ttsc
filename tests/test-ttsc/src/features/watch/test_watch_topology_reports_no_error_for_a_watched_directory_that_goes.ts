import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorDirectoryWatches } from "../../internal/authorDirectoryWatches";

/**
 * Verifies the removal or replacement of a watched directory is told as a
 * change and not as a failed watch.
 *
 * On Windows the watch of a removed directory ends. The topology found what had
 * changed, and reported the end as an error too. The watch loop takes an error
 * for lost events, so every later edit would load the whole Program until the
 * session ends (samchon/ttsc#2996).
 *
 * 1. Watch a project with a member in a sibling package, under the rules of
 *    Windows. Remove the member's directory and end its watch: the member is
 *    told and no error is. Report a build that read the member before: still no
 *    error.
 * 2. Bring it back, move a directory with other bytes into its place and end the
 *    watch: the member is told, no error is, and the place is watched again.
 * 3. Remove a directory of a plugin's source, then the directory that holds the
 *    whole plugin, which ends several watches: the plugin is told each time and
 *    no error is.
 * 4. Replace the directory of a declared project input, and then remove it: the
 *    input is told each time, no error is, and the replacement is watched.
 * 5. End the watch of a directory that stands: the error is told.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology plans its watches over real directories that are really removed and moved; only the end of a watch, the members and the host's answer are authored.
 * @evidence contracts/testing.md#independent-expectations A removed or replaced file is a change whoever tells it, and an error of a directory that still stands is the only failure in the layout.
 * @evidence contracts/testing.md#distinguishing-cases A removed directory, also while a build reports what it held, a replaced one, several watches of one plugin that end together, a project input, and the control of a directory that stands. The unrepaired code reports an error in all but the last.
 * @evidence contracts/testing.md#execution-ownership One in-process topology over a test-owned tree with authored watches; no compiler or native watcher starts.
 */
export async function test_watch_topology_reports_no_error_for_a_watched_directory_that_goes(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-directory-goes-"),
  );
  const write = (location: string, text: string): string => {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, text, "utf8");
    return location;
  };
  const root = path.join(base, "project");
  const tsconfig = write(path.join(root, "tsconfig.json"), '{"files":[]}');
  const main = write(path.join(root, "src", "main.ts"), "export {};\n");
  const library = path.join(base, "sibling", "lib");
  const member = write(path.join(library, "index.d.ts"), "export {};\n");
  const tools = path.join(base, "tools");
  const plugin = path.join(tools, "plugin");
  write(path.join(plugin, "go.mod"), "module plugin\n");
  write(path.join(plugin, "rule.go"), "package plugin\n");
  const rules = path.join(plugin, "rules");
  write(path.join(rules, "extra.go"), "package rules\n");

  let program = [main, member];
  const errors: string[] = [];
  const changes: WatchInputChange[] = [];
  const backend = authorDirectoryWatches((location) => {
    if (!fs.existsSync(location)) throw new Error(`ENOENT: ${location}`);
  });
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (_location, error) => errors.push((error as Error).message),
      onInputChange: (change) => changes.push(change),
      onMembershipCandidates: async () => "same",
      onTopologyChange: () => undefined,
    },
    backend.open,
    recordWatchers(watchDirectoryThroughFsWatch).openFileWatch,
    fs.readdirSync,
    () => program,
    undefined,
    undefined,
    async () => program,
    async () => ({ files: program, places: [] }),
    { platform: "win32", streams: () => true },
  );
  const watching = (location: string) =>
    backend.watches.filter(
      (watch) => watch.active && watch.location === location,
    );
  /** End every watch opened on these directories, and take what is told. */
  const end = async (...locations: string[]): Promise<WatchInputChange[]> => {
    const ended = locations.flatMap((location) => {
      const watches = watching(location);
      assert.notEqual(watches.length, 0, `${location} is watched`);
      return watches;
    });
    for (const watch of ended) watch.fail(new Error("EPERM"));
    await topology.whenIdle();
    return changes.splice(0);
  };
  const report = async (members: string[]): Promise<void> => {
    program = members;
    topology.refresh(true, program, undefined, Date.now() + 5_000);
    await topology.whenIdle();
    changes.length = 0;
  };
  const tells = (told: readonly WatchInputChange[], message: string): void => {
    assert.ok(
      told.some(
        (change) => change.kind === "compiler" && change.path === member,
      ),
      message,
    );
    assert.deepEqual(errors, [], message);
  };
  try {
    topology.refresh(false);
    await topology.whenIdle();
    await report([main, member]);

    // 1.
    fs.rmSync(library, { recursive: true });
    tells(await end(library), "the removed member");
    await report([main, member]);
    assert.deepEqual(errors, [], "a build that read it before");

    // 2.
    await report([main]);
    write(member, "export {};\n");
    await report([main, member]);
    const prepared = path.join(base, "prepared");
    write(path.join(prepared, "index.d.ts"), "export declare const a: 1;\n");
    fs.renameSync(library, path.join(base, "gone"));
    fs.renameSync(prepared, library);
    tells(await end(library), "the replaced member");
    assert.equal(watching(library).length, 1, "the new directory is watched");

    // 3.
    await report([main, member]);
    topology.setExtraInputs([plugin]);
    await topology.whenIdle();
    changes.length = 0;
    for (const [removed, watched] of [
      [rules, [rules]],
      [tools, [plugin, tools]],
    ] as const) {
      fs.rmSync(removed, { recursive: true });
      const told = await end(...watched);
      assert.notEqual(told.length, 0, `${removed} is told`);
      assert.ok(told.every(({ kind }) => kind === "plugin"));
      assert.deepEqual(errors, [], `${removed} is no error`);
      await report([main, member]);
    }

    // 4.
    const inputs = path.join(base, "inputs");
    const schema = write(path.join(inputs, "schema.txt"), "one\n");
    topology.setProjectInputs({ files: [schema], globs: [], root });
    await topology.whenIdle();
    changes.length = 0;
    const other = path.join(base, "other-inputs");
    write(path.join(other, "schema.txt"), "two\n");
    fs.renameSync(inputs, path.join(base, "former-inputs"));
    fs.renameSync(other, inputs);
    for (const state of ["replaced", "removed"]) {
      if (state === "removed") fs.rmSync(inputs, { recursive: true });
      const told = await end(inputs);
      assert.notEqual(told.length, 0, `the ${state} input is told`);
      assert.ok(told.every(({ kind }) => kind === "project"));
      assert.deepEqual(errors, [], `the ${state} input is no error`);
      assert.equal(watching(inputs).length, state === "replaced" ? 1 : 0);
    }

    // 5.
    await end(library);
    assert.deepEqual(errors, ["EPERM"], "a directory that stands");
  } finally {
    topology.close();
  }
}
