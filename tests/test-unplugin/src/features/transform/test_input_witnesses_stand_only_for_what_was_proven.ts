import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { WatchInputWitnesses } from "../../../../../packages/unplugin/src/core/transform/watch/WatchInputWitnesses";
import { captureWatchInputBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/captureWatchInputBaseline";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";
import { supplyBuildEnvironments } from "../../internal/supplyBuildEnvironments";

/**
 * Verifies a kept input baseline answers only while its own proof holds.
 *
 * A process that checks many records keeps each input's last baseline. A wrong
 * reuse delivers a stale module, and a missed one reads the whole project
 * again. The count of content reads tells the three answers apart. A kept
 * baseline costs none, a proven read one, and a refused read is followed by the
 * two reads of the independent capture.
 *
 * 1. Keep a file and a missing input. Then edit the file, create the input, and
 *    make its metadata unreadable. Move the directory link above a missing
 *    input and above a hard link of the same inode, and move the target an
 *    input's own name resolves to.
 * 2. Set the clock reference to either stamp of the input and between the two,
 *    before a baseline is kept, and back to the later one after. A copied file
 *    keeps its old modification time (samchon/ttsc#2917).
 * 3. Move the metadata, the real path or the existence of an input while it is
 *    read, and refuse its content.
 * 4. Ask one round for every set of facts, in both orders.
 *
 * @evidence contracts/testing.md#behavioral-verification Each scene asks the product object and compares its answer with an independent capture of the current input, after counting the content reads of that question.
 * @evidence contracts/testing.md#independent-expectations Read counts are written out by hand, and the current answer comes from the two-phase capture, which keeps nothing.
 * @evidence contracts/testing.md#distinguishing-cases Every refused reuse has its neighbour that is kept: the same input before the change, and again after the refusal.
 * @evidence contracts/testing.md#execution-ownership Real files and directory links lie in one temporary root. Races, refusals and clock stamps are passed in through the filesystem view, and no process starts.
 */
export function test_input_witnesses_stand_only_for_what_was_proven(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-witnesses-"),
  );
  assertChangesAreRead(root);
  assertMovedNamesAreRead(root);
  assertUnseparableStampsAreRead(root);
  assertRacesAreRefused(root);
  assertRoundsKeepFactsApart(root);
}

const NATIVE = DEFAULT_FILESYSTEM_OPERATIONS;

/** One directory, with a view of it and the witnesses that read the view. */
function open(
  root: string,
  name: string,
  overrides: Partial<TtscTransformFilesystemOperations> = {},
) {
  const directory = path.join(root, name);
  fs.mkdirSync(directory);
  // An entry settles the directory's case rule without a process on Windows.
  fs.writeFileSync(path.join(directory, "kept.txt"), "");
  let reads: string[] = [];
  const view = { ...NATIVE, ...overrides };
  const filesystem: TtscTransformFilesystemOperations = {
    ...view,
    readFile(location) {
      reads.push(path.resolve(location));
      return view.readFile(location);
    },
  };
  const witnesses = new WatchInputWitnesses(root, filesystem);
  return {
    directory,
    witnesses,
    /** Ask a new round, and require its reads and the current answer. */
    ask(file: string, expected: number, message: string) {
      reads = [];
      const baseline = witnesses.round()(file);
      assert.equal(
        reads.filter((read) => read === path.resolve(file)).length,
        expected,
        `${name}: content reads, ${message}`,
      );
      assert.deepEqual(
        baseline,
        captureWatchInputBaseline(file, view),
        `${name}: answer, ${message}`,
      );
      return baseline;
    },
  };
}

/**
 * Write a file last modified the given hours ago, as a copy of an old one is,
 * and let the clock leave the tick of its change.
 */
function write(file: string, content: string, hours: number): void {
  fs.writeFileSync(file, content);
  const past = new Date(Date.now() - hours * 3_600_000);
  fs.utimesSync(file, past, past);
  nextFilesystemTick();
}

function link(target: string, location: string): void {
  if (fs.lstatSync(location, { throwIfNoEntry: false }) !== undefined)
    fs.unlinkSync(location);
  fs.symlinkSync(
    target,
    location,
    process.platform === "win32" ? "junction" : "dir",
  );
}

function refusal(code: string): Error {
  return Object.assign(new Error(code), { code });
}

/** Kept while nothing moves, and read again after every kind of change. */
function assertChangesAreRead(root: string): void {
  let hidden: string | undefined;
  const scene = open(root, "changes", {
    lstat(location) {
      if (path.resolve(location) === hidden) throw refusal("EACCES");
      return NATIVE.lstat(location);
    },
  });
  const file = path.join(scene.directory, "input.d.ts");
  write(file, "one\n", 3);
  const first = scene.ask(file, 1, "first question");
  assert.equal(scene.ask(file, 0, "nothing moved"), first);
  write(file, "two\n", 2);
  assert.notEqual(scene.ask(file, 1, "edited")?.hostHash, first?.hostHash);
  scene.ask(file, 0, "kept after the edit");

  const missing = path.join(scene.directory, "missing.d.ts");
  assert.equal(scene.ask(missing, 1, "missing")?.stat, "missing");
  scene.ask(missing, 0, "still missing");
  // A refused metadata read is no proof of absence.
  hidden = missing;
  scene.ask(missing, 2, "unreadable metadata");
  scene.ask(missing, 2, "unreadable metadata is not kept");
  hidden = undefined;
  scene.ask(missing, 1, "missing again");
  write(missing, "made\n", 1);
  assert.equal(scene.ask(missing, 1, "created")?.stat, "file");
  scene.ask(missing, 0, "kept once created");
  fs.rmSync(missing);
  assert.equal(scene.ask(missing, 1, "removed")?.stat, "missing");
}

/** Metadata that stays equal while the name leads somewhere else. */
function assertMovedNamesAreRead(root: string): void {
  let target = "one";
  const scene = open(root, "names", {
    realpath: (location) =>
      path.basename(location) === "renamed.ts"
        ? NATIVE.realpath(
            path.join(path.dirname(location), target, "shared.ts"),
          )
        : NATIVE.realpath(location),
  });
  const one = path.join(scene.directory, "one");
  const two = path.join(scene.directory, "two");
  const parent = path.join(scene.directory, "link");
  fs.mkdirSync(one);
  fs.mkdirSync(two);
  write(path.join(one, "shared.ts"), "shared\n", 2);
  fs.linkSync(path.join(one, "shared.ts"), path.join(two, "shared.ts"));
  nextFilesystemTick();

  for (const name of ["missing.ts", "shared.ts"]) {
    const file = path.join(parent, name);
    link(one, parent);
    const before = scene.ask(file, 1, `${name} below the first directory`);
    scene.ask(file, 0, `${name} below the same directory`);
    link(two, parent);
    const after = scene.ask(file, 1, `${name} below another directory`);
    assert.notEqual(after?.identity, before?.identity);
    scene.ask(file, 0, `${name} kept below the other directory`);
  }

  const renamed = path.join(scene.directory, "renamed.ts");
  write(renamed, "renamed\n", 2);
  const before = scene.ask(renamed, 1, "a name that resolves elsewhere");
  scene.ask(renamed, 0, "the same target");
  target = "two";
  const after = scene.ask(renamed, 1, "another target");
  assert.notEqual(after?.identity, before?.identity);
  scene.ask(renamed, 0, "the other target kept");
}

/** A stamp the clock reference has not passed may hide a later write. */
function assertUnseparableStampsAreRead(root: string): void {
  let clock: bigint | undefined;
  const scene = open(root, "clock", {
    lstat(location) {
      const stats = NATIVE.lstat(location);
      return clock === undefined ||
        !path.basename(location).startsWith("clock-reference")
        ? stats
        : (Object.create(stats, { mtimeNs: { value: clock } }) as typeof stats);
    },
  });
  const file = path.join(scene.directory, "input.ts");
  write(file, "input\n", 1);
  const { ctimeNs: stamp, mtimeNs: modified } = NATIVE.lstat(file);
  assert.ok(modified < stamp);
  clock = modified;
  scene.ask(file, 2, "a stamp inside the reference's tick");
  // The modification is old, but the file came here within the tick.
  clock = modified + 1n;
  scene.ask(file, 2, "a change after the reference");
  clock = stamp;
  scene.ask(file, 2, "a change inside the reference's tick");
  scene.ask(file, 2, "nothing was kept");
  clock = stamp + 1n;
  scene.ask(file, 1, "the reference passed both stamps");
  scene.ask(file, 0, "kept");
  clock = stamp;
  scene.ask(file, 2, "a kept baseline after the clock went back");
  clock = undefined;
  scene.ask(file, 1, "the refused baseline was dropped");
  scene.ask(file, 0, "kept again");
}

/** An input that moves between the observations of one read. */
function assertRacesAreRefused(root: string): void {
  let onRead: (() => void) | undefined;
  let refused = false;
  let resolutions = 0;
  const scene = open(root, "races", {
    readFile(location) {
      const run = onRead;
      if (path.basename(location) === "input.ts") {
        if (refused) throw refusal("EACCES");
        onRead = undefined;
        if (run !== undefined) {
          const bytes = fs.existsSync(location)
            ? NATIVE.readFile(location)
            : undefined;
          run();
          if (bytes !== undefined) return bytes;
        }
      }
      return NATIVE.readFile(location);
    },
    realpath(location) {
      const physical = NATIVE.realpath(location);
      if (path.basename(location) !== "resolved.ts") return physical;
      return path.join(
        path.dirname(physical),
        resolutions++ === 0 ? "one" : "two",
        "resolved.ts",
      );
    },
  });
  const file = path.join(scene.directory, "input.ts");

  onRead = () => write(file, "appeared\n", 4);
  assert.equal(scene.ask(file, 3, "appeared during the read")?.stat, "file");
  scene.ask(file, 1, "read once it stands");
  scene.ask(file, 0, "kept once it stands");

  write(file, "before\n", 3);
  onRead = () => write(file, "after\n", 2);
  scene.ask(file, 3, "written during the read");
  scene.ask(file, 1, "read after the write");
  scene.ask(file, 0, "kept after the write");

  write(file, "refused\n", 1);
  refused = true;
  const unreadable = scene.ask(file, 3, "unreadable content");
  assert.deepEqual(
    [unreadable?.stat, unreadable?.graphReadHash],
    ["file", null],
  );
  scene.ask(file, 3, "unreadable content is not kept");
  refused = false;
  scene.ask(file, 1, "readable again");

  const resolved = path.join(scene.directory, "resolved.ts");
  for (const name of ["one", "two"]) {
    fs.mkdirSync(path.join(scene.directory, name));
    write(path.join(scene.directory, name, "resolved.ts"), name, 1);
  }
  write(resolved, "resolved\n", 1);
  scene.ask(resolved, 3, "resolved differently during the read");
  scene.ask(resolved, 1, "read once the name holds still");
  scene.ask(resolved, 0, "kept once the name holds still");
}

/** Every set of facts is its own question, in whatever order they come. */
function assertRoundsKeepFactsApart(root: string): void {
  const scene = open(root, "facts", {
    buildEnvironments: supplyBuildEnvironments("environment").readings,
  });
  const directory = path.join(scene.directory, "source");
  fs.mkdirSync(directory);
  write(path.join(directory, "main.go"), "package main\n", 1);
  const questions = [
    { options: undefined, facts: [] },
    { options: { accessibleEntries: true }, facts: ["accessibleEntries"] },
    { options: { tree: true }, facts: ["tree"] },
    {
      options: { accessibleEntries: true, tree: true },
      facts: ["accessibleEntries", "tree"],
    },
    { options: { nativePredicates: ["entry"] as const }, facts: ["entry"] },
    {
      options: { nativePredicates: ["entry", "directory"] as const },
      facts: ["directory", "entry"],
    },
    {
      options: {
        accessibleEntries: true,
        nativePredicates: ["directory", "entry"] as const,
      },
      facts: ["accessibleEntries", "directory", "entry"],
    },
  ];
  for (const ordered of [questions, [...questions].reverse()]) {
    const round = scene.witnesses.round();
    const answers = ordered.map(({ options, facts }) => {
      const baseline = round(directory, options);
      assert.ok(baseline);
      assert.deepEqual(
        [
          ...["accessibleEntries", "tree"].filter((fact) => fact in baseline),
          ...Object.keys(baseline.nativePredicates ?? {}),
        ].sort(),
        facts,
      );
      return baseline;
    });
    assert.equal(new Set(answers).size, questions.length);
    ordered.forEach(({ options }, index) =>
      assert.equal(round(directory, options), answers[index]),
    );
    assert.equal(
      round(directory, { nativePredicates: ["directory", "entry"] }),
      round(directory, { nativePredicates: ["entry", "directory"] }),
      "the order of the predicates asks nothing new",
    );
  }

  // One round shares its listing, and the next one lists again.
  const names = (ask: ReturnType<WatchInputWitnesses["round"]>) =>
    ask(directory, { accessibleEntries: true })?.accessibleEntries?.files;
  const round = scene.witnesses.round();
  assert.deepEqual(names(round), ["main.go"]);
  write(path.join(directory, "other.go"), "package main\n", 1);
  assert.deepEqual(names(round), ["main.go"]);
  assert.deepEqual(names(scene.witnesses.round()), ["main.go", "other.go"]);
}
