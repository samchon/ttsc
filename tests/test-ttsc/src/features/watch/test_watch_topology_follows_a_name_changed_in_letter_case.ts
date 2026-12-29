import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import type { WatchMembershipAnswer } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchMembershipAnswer";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCaselessDisk } from "../../internal/AuthoredCaselessDisk";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies the watch asks the resident host about a source or a folder renamed
 * in letter case alone, and about nothing else.
 *
 * Where names compare without letter case, the old name still finds the file
 * with the same bytes. The rename then passed for a save that changed nothing,
 * and no host was told (samchon/ttsc#3689).
 *
 * 1. Rename a source, a folder, and twenty sources at once. Each batch lists the
 *    folder once and asks one question with the stored names. The host's answer
 *    starts one build. Later saves under the new name list nothing, and neither
 *    does the folder's own event, whose parent is heard.
 * 2. Track a source by the spelling of an import. The first event asks once. A
 *    later save reports its edit alone, and one without other bytes nothing.
 *    Then rename the file to the import's spelling: that asks again.
 * 3. Rename where no host can be asked: one listing of the Program tells, and an
 *    import's spelling tells nothing.
 * 4. Rename while the names of the events are lost, and before the first report.
 * 5. Rename a linked package whose parent nothing hears, by its own event.
 * 6. On a disk that distinguishes letter case, save a source, create another and
 *    touch a file named as its folder. No folder is listed.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual topology decides recorded events over real files; its questions, its listings and the changes it reports are compared.
 * @evidence contracts/testing.md#independent-expectations The test renames each entry and authors the host's answer, so the asked names and the number of listings are known.
 * @evidence contracts/testing.md#distinguishing-cases A file, a folder, a batch, an import's spelling, lost names, a missing host and a linked root, each under the watches of Linux, macOS and Windows, against a disk that distinguishes letter case.
 * @evidence contracts/testing.md#execution-ownership The unit owns its projects and supplies every event. No compiler, host or native watch starts.
 */
export async function test_watch_topology_follows_a_name_changed_in_letter_case(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const platform of ["linux", "darwin", "win32"] as const)
    for (const [name, scenario] of Object.entries(SCENARIOS))
      await ledger.rowAsync(`${platform}: ${name}`, async () => {
        const project = await author();
        const watch = open(project, platform, scenario.options);
        try {
          await scenario.run(watch, project, platform);
        } finally {
          watch.close();
        }
      });
  ledger.throwIfFailed("a name changed in letter case alone was not followed");
}

type Project = Awaited<ReturnType<typeof author>>;
type Watch = ReturnType<typeof open>;
type Options = { hosted?: false; pending?: true; sensitive?: true };

const SCENARIOS: Record<
  string,
  {
    options?: Options;
    run: (
      watch: Watch,
      project: Project,
      platform: NodeJS.Platform,
    ) => Promise<void>;
  }
> = {
  "a renamed source": {
    run: async (watch, { at, disk, members }) => {
      const [from, to] = [at("main.ts"), at("Main.ts")];
      await watch.start(members);
      disk.rename(from, to);
      await watch.deliver([from, "rename"], [to, "rename"]);
      watch.expect({ asked: [to], changes: ["Main.ts invalidates"], reads: 1 });
      await watch.deliver([to, "rename"]);
      watch.expect({}, "the build is awaited");

      await watch.report(members.map((file) => (file === from ? to : file)));
      watch.expect({}, "the build read the new name");
      fs.writeFileSync(to, "export const edited = 1;\n");
      await watch.deliver([to, "rename"]);
      watch.expect({ changes: ["Main.ts"] }, "a save names its edit alone");
    },
  },
  "a renamed folder": {
    run: async (watch, { at, disk, members }, platform) => {
      const [from, to] = [at("lib"), at("Lib")];
      await watch.start(members);
      disk.rename(from, to);
      await watch.deliver([from, "rename"], [to, "rename"]);
      watch.expect({ asked: [to], changes: ["(all) invalidates"], reads: 1 });
      if (platform === "darwin" && disk.native)
        assert.deepEqual(
          watch.active().filter((name) => name.toLowerCase() === "lib"),
          ["Lib"],
          "the folder's stream asks for its present path",
        );
      await watch.report(
        members.map((file) => file.replace(from + path.sep, to + path.sep)),
      );
      await watch.deliver([to, "rename"]);
      watch.expect({}, "the name is known");
      // One recursive watch covers the folder on Windows.
      if (platform === "win32") return;
      await watch.own(from);
      watch.expect({}, "its parent tells the name of a folder");
    },
  },
  "twenty sources at once": {
    run: async (watch, { at, disk, members }) => {
      const names = Array.from({ length: 20 }, (_, index) => `many${index}.ts`);
      for (const name of names) fs.writeFileSync(at(name), "export {};\n");
      await waitPastFileTimeSlack(at());
      await watch.start([...members, ...names.map((name) => at(name))]);
      const renamed = names.map((name) => at(name.replace("many", "Many")));
      for (const [index, name] of names.entries())
        disk.rename(at(name), renamed[index]!);
      await watch.deliver(
        ...renamed.map((file) => [file, "rename"] as [string, string]),
      );
      watch.expect({
        asked: renamed,
        changes: renamed.map((file) => `${path.basename(file)} invalidates`),
        reads: 1,
      });
    },
  },
  "a source an import spells otherwise": {
    run: async (watch, { at, disk, members }) => {
      const [stored, spelled] = [at("main.ts"), at("Main.ts")];
      disk.alias(stored, spelled);
      await waitPastFileTimeSlack(at());
      await watch.start(
        members.map((file) => (file === stored ? spelled : file)),
      );
      watch.answer("same");
      const save = async (text: string): Promise<void> => {
        fs.writeFileSync(stored, text);
        await watch.deliver([stored, "rename"]);
      };
      await save("export const first = 1;\n");
      watch.expect({ asked: [stored], changes: ["Main.ts"], reads: 1 });
      await save("export const second = 2;\n");
      watch.expect({ changes: ["Main.ts"] }, "the spelling is known");
      await save("export const second = 2;\n");
      watch.expect({}, "a save without other bytes");

      disk.rename(stored, spelled);
      await watch.deliver([stored, "rename"], [spelled, "rename"]);
      watch.expect(
        { asked: [spelled], reads: 1 },
        "the disk took the import's spelling",
      );
    },
  },
  "a rename told as a content change": {
    run: async (watch, { at, disk, members }, platform) => {
      const [from, to] = [at("main.ts"), at("Main.ts")];
      await watch.start(members);
      disk.rename(from, to);
      await watch.deliver([to, "change"]);
      // Windows and Linux tell every move as a rename.
      if (platform !== "darwin") return watch.expect({});
      watch.expect({ asked: [to], changes: ["Main.ts invalidates"], reads: 1 });
    },
  },
  "no host to ask": {
    options: { hosted: false },
    run: async (watch, { at, disk, members }) => {
      const [from, to] = [at("main.ts"), at("Main.ts")];
      await watch.start(members);
      disk.rename(from, to);
      watch.list(members.map((file) => (file === from ? to : file)));
      await watch.deliver([to, "rename"]);
      watch.expect({ changes: ["(topology)"], listings: 1, reads: 1 });

      // An import goes on naming the peer otherwise.
      const peer = at("peer.ts");
      const spelled = at("Peer.ts");
      disk.alias(peer, spelled);
      const tracked = [to, spelled, ...members.slice(2)];
      watch.list(tracked);
      await watch.report(tracked);
      watch.clear();
      await watch.deliver([peer, "rename"]);
      watch.expect({ listings: 1, reads: 1 });
      await watch.deliver([peer, "rename"]);
      watch.expect({}, "a second save lists nothing");
    },
  },
  "lost names": {
    run: async (watch, { at, disk, members }) => {
      const renames = [
        [at("main.ts"), at("Main.ts")],
        [at("lib"), at("Lib")],
      ] as const;
      await watch.start(members);
      for (const [from, to] of renames) disk.rename(from, to);
      watch.clear();
      await watch.lose();
      // A folder whose entries moved asks about its manifest as well.
      const asked = watch.questions();
      asked.splice(
        0,
        asked.length,
        ...asked.map((paths) =>
          paths.filter((file) => path.basename(file) !== "package.json"),
        ),
      );
      watch.expect({
        asked: renames.map(([, to]) => to),
        changes: ["(all) invalidates"],
        reads: 1,
      });
    },
  },
  "a rename before the first report": {
    options: { pending: true },
    run: async (watch, { at, disk, members }) => {
      for (const [from, to] of [
        ["main.ts", "Main.ts"],
        ["lib", "Lib"],
      ] as const) {
        const other = watch.again();
        try {
          const since = Date.now();
          await other.follow();
          disk.rename(at(from), at(to));
          other.list(members.map((file) => file.replace(at(from), at(to))));
          await other.report(members, since);
          assert.equal(other.listings(), 1, `${from} is read once more`);
          // The rename moved the time of a source too, which reads as an edit.
          assert.ok(
            other.changes().includes("(topology)"),
            `${from} is built again under its new name`,
          );
          disk.rename(at(to), at(from));
          await waitPastFileTimeSlack(at());
        } finally {
          other.close();
        }
      }
    },
  },
  "a linked package whose parent nothing hears": {
    run: async (watch, { disk, linked, members }, platform) => {
      const renamed = path.join(path.dirname(linked), "Package");
      await watch.start([...members, path.join(linked, "index.ts")]);
      disk.rename(linked, renamed);
      // Windows adds the new name; the others repeat the one they watch.
      await watch.own(linked, platform === "win32" ? "Package" : "package");
      watch.expect({
        asked: [renamed],
        changes: ["Package invalidates"],
        parents: 1,
      });
      await watch.own(linked, platform === "win32" ? "Package" : "package");
      assert.deepEqual(watch.questions(), [], "the name is known");
    },
  },
  "a disk that distinguishes letter case": {
    options: { sensitive: true },
    run: async (watch, { at, linked, members }) => {
      const nested = path.join(linked, "package");
      fs.mkdirSync(nested);
      fs.writeFileSync(path.join(nested, "index.ts"), "export {};\n");
      await waitPastFileTimeSlack(at());
      await watch.start([...members, path.join(linked, "index.ts")]);
      watch.answer("same");
      fs.writeFileSync(at("main.ts"), "export const saved = 1;\n");
      await watch.deliver([at("main.ts"), "rename"]);
      watch.expect({ changes: ["main.ts"] });
      fs.writeFileSync(at("added.ts"), "export {};\n");
      await watch.deliver([at("added.ts"), "rename"]);
      watch.expect({ asked: [at("added.ts")] });
      await watch.own(linked, "package");
      assert.equal(watch.parents(), 0, "the event names a child");
    },
  },
};

/** Write a project of four sources and a package outside it. */
async function author() {
  const base = TestProject.physicalPath(TestProject.tmpdir("ttsc-watch-case-"));
  const root = path.join(base, "project");
  const at = (...names: string[]): string => path.join(root, "src", ...names);
  const linked = path.join(base, "packages", "package");
  fs.mkdirSync(at("lib"), { recursive: true });
  fs.mkdirSync(linked, { recursive: true });
  const members = [at("main.ts"), at("peer.ts"), at("lib", "value.ts")];
  for (const file of [...members, path.join(linked, "index.ts")])
    fs.writeFileSync(file, "export {};\n");
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
  );
  await waitPastFileTimeSlack(base);
  return { at, disk: new AuthoredCaselessDisk(base), linked, members, root };
}

/** One topology over the project, whose host and events are the test's. */
function open(
  project: Project,
  platform: "darwin" | "linux" | "win32",
  options: Options = {},
) {
  const { at, disk, linked, root } = project;
  const questions: string[][] = [];
  const changes: string[] = [];
  const reads = new Map<string, number>();
  let answer: WatchMembershipAnswer = "moved";
  let listings = 0;
  let listed: string[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const list = (): string[] => {
    ++listings;
    return listed;
  };
  const { readEntries, ...snapshots } = disk.snapshots;
  const topology = new WatchTopology(
    {
      cwd: root,
      files: [],
      projectRoot: root,
      tsconfig: path.join(root, "tsconfig.json"),
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change: WatchInputChange) =>
        changes.push(
          `${change.path === undefined ? "(all)" : path.basename(change.path)}${
            "invalidate" in change && change.invalidate ? " invalidates" : ""
          }`,
        ),
      ...(options.hosted === false
        ? {}
        : {
            onMembershipCandidates: async (paths: readonly string[]) => {
              questions.push([...paths]);
              return options.pending ? "unknown" : answer;
            },
          }),
      onTopologyChange: () => changes.push("(topology)"),
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    disk.readDirectory,
    list,
    options.sensitive ? () => () => true : disk.policy,
    {
      ...snapshots,
      readEntries: (directory) => {
        reads.set(directory, (reads.get(directory) ?? 0) + 1);
        return readEntries!(directory);
      },
    },
    async () => list(),
    async () => ({ files: [], places: [] }),
    { platform, streams: () => true },
  );
  const clear = (): void => {
    questions.length = changes.length = listings = 0;
    reads.clear();
  };
  const parents = (): number => reads.get(path.dirname(linked)) ?? 0;
  return {
    /** The names of the folders that are heard now. */
    active: () =>
      recorder.watchers
        .filter(({ active }) => active)
        .map(({ location }) => path.basename(location)),
    /** Another topology over the same project. */
    again: () => open(project, platform, options),
    answer: (next: WatchMembershipAnswer) => (answer = next),
    changes: () => changes,
    clear,
    close: () => {
      topology.close();
      assert.ok(recorder.watchers.every(({ active }) => !active));
    },
    deliver: async (...events: [entry: string, event: string][]) => {
      for (const [entry, event] of events)
        deliverWatchEvent(recorder.watchers, entry, event);
      await topology.whenIdle();
    },
    /** Compare everything one step did, and forget it. */
    expect: (
      expected: {
        asked?: string[];
        changes?: string[];
        listings?: number;
        parents?: number;
        reads?: number;
      },
      step?: string,
    ) => {
      assert.deepEqual(
        {
          asked: questions.map((paths) => [...paths].sort()),
          changes: [...changes].sort(),
          listings,
          parents: parents(),
          reads: reads.get(at()) ?? 0,
        },
        {
          asked:
            expected.asked === undefined ? [] : [[...expected.asked].sort()],
          changes: [...(expected.changes ?? [])].sort(),
          listings: expected.listings ?? 0,
          parents: expected.parents ?? 0,
          reads: expected.reads ?? 0,
        },
        step,
      );
      clear();
    },
    /** Register the watches before a first build that has yet to report. */
    follow: async () => {
      topology.refresh(false, undefined, "reportFollows");
      await topology.whenIdle();
      clear();
    },
    list: (files: string[]) => (listed = files),
    listings: () => listings,
    /** Tell that the names of what changed below the sources were lost. */
    lose: async () => {
      const watcher = recorder.watchers.find(
        ({ active, location, recursive }) =>
          active && (location === at() || (recursive && location === root)),
      );
      assert.ok(watcher);
      watcher.listener("rename", null);
      await topology.whenIdle();
    },
    /** Tell a folder's watch its own name, as a rule the one it opened under. */
    own: async (location: string, name?: string) => {
      const watcher = recorder.watchers.find(
        (candidate) =>
          candidate.active &&
          candidate.location.toLowerCase() === location.toLowerCase(),
      );
      assert.ok(watcher, `nothing watches ${location}`);
      watcher.listener("rename", name ?? path.basename(watcher.location));
      await topology.whenIdle();
    },
    parents,
    questions: () => questions,
    report: async (files: string[], since: number = Date.now()) => {
      topology.refresh(true, files, undefined, since);
      await topology.whenIdle();
    },
    start: async (files: string[]) => {
      listed = files;
      topology.refresh(false, files, undefined, Date.now());
      await topology.whenIdle();
      clear();
    },
  };
}
