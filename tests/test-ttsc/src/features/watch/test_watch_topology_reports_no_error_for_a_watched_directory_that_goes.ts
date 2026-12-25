import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { FilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/FilesystemWatch";
import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorDirectoryWatches } from "../../internal/authorDirectoryWatches";

/**
 * Verifies the removal or replacement of a watched directory is told as a
 * change and not as a failed watch.
 *
 * On Windows the watch of a directory that was removed or moved away ends. The
 * topology found what had changed, and reported the end as an error too. The
 * watch loop takes an error for lost events, so every later edit would load the
 * whole Program until the session ends (samchon/ttsc#2996).
 *
 * 1. Watch a project with a member in a sibling package, under the rules of
 *    Windows. Remove the member's directory and end its watch: the member is
 *    told and no error is. Report a build that read the member before: still no
 *    error.
 * 2. Bring it back, and twice move a directory with other bytes into its place and
 *    end the watch, without a build in between: the member is told each time,
 *    no error is, and the place is watched again. Let another member's
 *    directory end in the same moment and return, as it was, before it is
 *    searched: it is watched again and its next edit is told.
 * 3. Replace a directory of a plugin's source twice, remove it, and remove the
 *    directory that holds the whole plugin, which ends several watches: the
 *    plugin is told each time and no error is. Let that directory return
 *    without the plugin and go again: no error is told.
 * 4. Replace the directory of a declared project input, and then remove it: the
 *    input is told each time, no error is, and the replacement is watched. Do
 *    the same with the directory a linked member leads to, and report a build
 *    that read it before. Only an administrator of Windows can link a file, so
 *    this part runs on the other systems.
 * 5. End the watch of a directory that stands: the error is told.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology plans its watches over real directories that are really removed and moved; only the end of a watch, the members and the host's answer are authored.
 * @evidence contracts/testing.md#independent-expectations A removed or replaced file is a change whoever tells it, and an error of a directory that still stands is the only failure in the layout.
 * @evidence contracts/testing.md#distinguishing-cases A removed directory, also while a build reports what it held, one replaced once and again, one that returns unchanged, several watches of one plugin that end together, a plugin that is gone before its holder, a project input, a linked file, and the control of a directory that stands. Code that takes every end for a failure reports an error in all but the last, and code that opens an ended watch once leaves the second replacement unwatched.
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
  let replacements = 0;
  /** Move a directory whose file has other bytes into another one's place. */
  const replace = (directory: string, name: string, text: string): void => {
    const count = ++replacements;
    const prepared = path.join(base, `prepared-${count}`);
    write(path.join(prepared, name), `${text}// ${count}\n`);
    fs.renameSync(directory, path.join(base, `gone-${count}`));
    fs.renameSync(prepared, directory);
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
  /** Runs once, when a search for lost names reads its first file. */
  let searched: (() => void) | undefined;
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
    ((
      location: string,
      _options: unknown,
      listener: Parameters<typeof backend.open>[2],
    ) => backend.open(location, false, listener)) as unknown as FilesystemWatch,
    fs.readdirSync,
    () => program,
    undefined,
    {
      ...WatchFileSnapshot,
      statAsync: async (location) => {
        const run = searched;
        searched = undefined;
        run?.();
        return WatchFileSnapshot.statAsync(location);
      },
    },
    async () => program,
    async () => ({ files: program, places: [] }),
    { platform: "win32", streams: () => true },
  );
  const watching = (location: string) =>
    backend.watches.filter(
      (watch) => watch.active && watch.location === location,
    );
  /** End every watch opened on these places, and take what is told. */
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
  const tells = (
    told: readonly WatchInputChange[],
    message: string,
    file: string = member,
  ): void => {
    assert.ok(
      told.some((change) => change.kind === "compiler" && change.path === file),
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
    for (const time of ["first", "second"]) {
      replace(library, "index.d.ts", "export {};\n");
      tells(await end(library), `the member replaced a ${time} time`);
      assert.equal(watching(library).length, 1, "the new directory is watched");
    }

    const beside = path.join(base, "beside", "lib");
    const neighbour = write(path.join(beside, "index.d.ts"), "export {};\n");
    await report([main, member, neighbour]);
    const away = path.join(base, "away");
    replace(library, "index.d.ts", "export {};\n");
    fs.renameSync(beside, away);
    searched = () => fs.renameSync(away, beside);
    tells(await end(library, beside), "the member beside one that returns");
    assert.equal(searched, undefined, "the lost names were searched");
    assert.equal(watching(beside).length, 1, "the returned one is watched");
    write(neighbour, "export declare const edited: 1;\n");
    watching(beside)[0]!.listener("change", "index.d.ts");
    await topology.whenIdle();
    tells(changes.splice(0), "an edit in the returned one", neighbour);

    // 3.
    await report([main, member]);
    topology.setExtraInputs([plugin]);
    await topology.whenIdle();
    changes.length = 0;
    const moves = (told: readonly WatchInputChange[], message: string) => {
      assert.notEqual(told.length, 0, message);
      assert.ok(told.every(({ kind }) => kind === "plugin"));
      assert.deepEqual(errors, [], message);
    };
    for (const time of ["first", "second"]) {
      replace(rules, "extra.go", "package rules\n");
      moves(await end(rules), `rules replaced a ${time} time`);
      assert.equal(watching(rules).length, 1, "the new rules are watched");
    }
    await report([main, member]);
    for (const [removed, watched] of [
      [rules, [rules]],
      [tools, [plugin, tools]],
    ] as const) {
      fs.rmSync(removed, { recursive: true });
      moves(await end(...watched), `${removed} is removed`);
      await report([main, member]);
    }
    fs.mkdirSync(tools);
    for (const watch of watching(base)) watch.listener("rename", "tools");
    await topology.whenIdle();
    fs.rmSync(tools, { recursive: true });
    await end(tools);
    assert.deepEqual(errors, [], "the holder of a missing plugin");

    // 4.
    const inputs = path.join(base, "inputs");
    const schema = write(path.join(inputs, "schema.txt"), "one\n");
    topology.setProjectInputs({ files: [schema], globs: [], root });
    await topology.whenIdle();
    changes.length = 0;
    replace(inputs, "schema.txt", "two\n");
    for (const state of ["replaced", "removed"]) {
      if (state === "removed") fs.rmSync(inputs, { recursive: true });
      const told = await end(inputs);
      assert.notEqual(told.length, 0, `the ${state} input is told`);
      assert.ok(told.every(({ kind }) => kind === "project"));
      assert.deepEqual(errors, [], `the ${state} input is no error`);
      assert.equal(watching(inputs).length, state === "replaced" ? 1 : 0);
    }

    if (process.platform !== "win32") {
      const target = path.join(base, "target");
      const file = write(path.join(target, "linked.ts"), "export {};\n");
      const linked = path.join(root, "src", "linked.ts");
      fs.symlinkSync(file, linked);
      await report([main, member, linked]);
      replace(target, "linked.ts", "export {};\n");
      tells(await end(file), "the replaced file behind a link", linked);
      assert.equal(watching(file).length, 1, "the new file is watched");
      fs.rmSync(target, { recursive: true });
      tells(await end(file), "the removed file behind a link", linked);
      await report([main, member, linked]);
      assert.deepEqual(errors, [], "a build that read the link before");
      fs.rmSync(linked);
      await report([main, member]);
    }

    // 5.
    await end(library);
    assert.deepEqual(errors, ["EPERM"], "a directory that stands");
  } finally {
    topology.close();
  }
}
