import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { prunePluginCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/prunePluginCacheRoot";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies which binaries a full plugin cache gives up, and when it looks
 * again.
 *
 * Past its limit the cache drops the least recently used entries down to a
 * target, except for a cohort of recently used ones that fits the target.
 *
 * 1. Fill the cache past the limit with a large, a second large and a small recent
 *    entry: the cohort takes the first and the small one, so the second goes.
 *    Date the last two beyond the recent window: the small, oldest one goes
 *    too. Stay between target and limit: nothing goes.
 * 2. Keep the cache over its limit through an entry in use: the next pass is due
 *    after the recent window instead of a day later. An entry whose removal is
 *    refused does not save the next one. Date entries without a use record by
 *    their binary, or by their directory when there is none.
 * 3. Leave coordination directories to their own rules, though the cache may hold
 *    nothing. Name an entry in use that lies outside the cache or is a link:
 *    the pass removes nothing and records no pass.
 * 4. Publish binaries within a day of a pass: the entries are read again only once
 *    the sum passes the limit or its record is damaged, and the binary just
 *    published stays, though it is the oldest (samchon/ttsc#2794). Cut, empty
 *    or link the record, or move the marker as another ttsc version does: the
 *    size is unknown and the entries are read. Nothing is written through the
 *    link. Name an entry that is gone: the pass begins and ends before any
 *    lock. Let another build publish and pass while a pass runs: the next sum
 *    holds its binary, and no binary twice.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped collector runs over real directories; the surviving names and the recorded pass time are compared.
 * @evidence contracts/testing.md#independent-expectations Entry sizes and ages are authored in bytes and milliseconds, and the survivors follow from the documented limit, target and recent window by hand.
 * @evidence contracts/testing.md#distinguishing-cases The large entry carries its bytes in a nested directory, the cohort skips an entry that does not fit, the same sizes differ only in age, and each kind of missing use record has an old and a fresh row.
 * @evidence contracts/testing.md#execution-ownership The case passes its clock and limits in, owns its directory and starts nothing. Owners that protect an entry belong to the ownership cases.
 */
export function test_pruneplugincacheroot_evicts_by_size_and_last_use(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-prune-size-"));
  const second = 1_000;
  const minute = 60 * second;
  const day = 24 * 60 * minute;
  const now = Math.floor(Date.now() / second) * second;
  const directory = (cache: string, name: string): string => {
    const location = path.join(root, cache, name);
    fs.mkdirSync(location, { recursive: true });
    return location;
  };
  /** An entry of `size` bytes, with its use record, last used `age` ago. */
  const seed = (
    cache: string,
    name: string,
    size: number,
    age: number,
  ): string => {
    const entry = directory(cache, name);
    const record = `${now - age}\n`;
    fs.writeFileSync(path.join(entry, ".last-used"), record);
    fs.mkdirSync(path.join(entry, "nested"));
    fs.writeFileSync(
      path.join(entry, "nested", "data"),
      "x".repeat(size - record.length),
    );
    return entry;
  };
  const entries = (cache: string): string[] =>
    fs
      .readdirSync(path.join(root, cache))
      .filter((name) => !name.startsWith(".") && !name.includes(".lock"))
      .sort();
  const passed = (cache: string): string =>
    fs.readFileSync(path.join(root, cache, ".gc-last-run"), "utf8");
  const prune = (
    cache: string,
    options: Parameters<typeof prunePluginCacheRoot>[1] = {},
  ): void =>
    prunePluginCacheRoot(path.join(root, cache), {
      force: true,
      maxBytes: 100,
      now,
      protectedAgeMs: 5 * minute,
      targetBytes: 80,
      ...options,
    });

  // 1. The cohort.
  seed("cohort", "first", 60, second);
  seed("cohort", "second", 60, 2 * second);
  seed("cohort", "small", 20, 3 * second);
  prune("cohort");
  assert.deepEqual(entries("cohort"), ["first", "small"]);
  assert.equal(passed("cohort"), `${now}\n`);

  seed("window", "first", 60, second);
  seed("window", "second", 60, 6 * minute);
  seed("window", "small", 20, 7 * minute);
  prune("window");
  assert.deepEqual(entries("window"), ["first"]);

  // Between the target and the limit.
  seed("between", "first", 60, 6 * minute);
  seed("between", "second", 30, 7 * minute);
  prune("between");
  assert.deepEqual(entries("between"), ["first", "second"]);
  assert.equal(passed("between"), `${now}\n`);

  // 2. Still over the limit.
  const used = seed("over", "used", 120, 7 * minute);
  seed("over", "idle", 20, 6 * minute);
  prune("over", { protectedEntries: [used] });
  assert.deepEqual(entries("over"), ["used"]);
  assert.equal(passed("over"), `${now - day + 5 * minute}\n`);

  // An entry that cannot be removed frees nothing, so the next one goes too.
  const kept = seed("refused", "kept", 60, 8 * minute);
  // A reader record that cannot be judged.
  fs.writeFileSync(path.join(kept, ".binary-users"), "");
  seed("refused", "next", 60, 7 * minute);
  prune("refused");
  assert.deepEqual(entries("refused"), ["kept"]);

  // No use record.
  const date = (file: string, age: number): void => {
    const time = new Date(now - age);
    fs.utimesSync(file, time, time);
  };
  for (const [name, binary, binaryAge, directoryAge] of [
    ["binary-fresh", "plugin", 0, 31 * day],
    ["binary-old", "plugin", 31 * day, 0],
    ["windows-fresh", "plugin.exe", 0, 31 * day],
    ["windows-old", "plugin.exe", 31 * day, 0],
    ["neither-fresh", undefined, 0, 0],
    ["neither-old", undefined, 0, 31 * day],
  ] as const) {
    const entry = directory("undated", name);
    if (binary !== undefined) {
      fs.writeFileSync(path.join(entry, binary), "");
      date(path.join(entry, binary), binaryAge);
    }
    date(entry, directoryAge);
  }
  prune("undated");
  assert.deepEqual(entries("undated"), [
    "binary-fresh",
    "neither-fresh",
    "windows-fresh",
  ]);

  // 3. Coordination directories are no binaries.
  const coordination = (
    [
      ["gone.lock", 29 * day],
      ["gone.lock.v2", 29 * day],
      ["gone.lock.other", 31 * day],
    ] as const
  ).map(([name, age]) => {
    const location = directory("locks", name);
    date(location, age);
    return location;
  });
  prune("locks", { maxBytes: 0, targetBytes: 0 });
  assert.deepEqual(
    coordination.map((location) => fs.existsSync(location)),
    [true, true, true],
  );

  // An entry in use that this cache does not hold.
  const outside = directory("elsewhere", "entry");
  for (const cache of ["outside", "linked"]) {
    seed(cache, "old", 20, 31 * day);
    const link = path.join(root, cache, "link");
    if (cache === "linked") fs.symlinkSync(outside, link, "junction");
    prune(cache, {
      protectedEntries: [cache === "linked" ? link : outside],
    });
    assert.equal(fs.existsSync(path.join(root, cache, "old")), true, cache);
    assert.equal(
      fs.existsSync(path.join(root, cache, ".gc-last-run")),
      false,
      cache,
    );
  }
  prune("outside");
  assert.deepEqual(entries("outside"), []);

  // 4. A build adds its binary to what the last pass left.
  const count = (
    cache: string,
    added: string,
    options?: Parameters<typeof prunePluginCacheRoot>[1],
  ): string[] => {
    const work: string[] = [];
    prune(cache, {
      added,
      force: false,
      onWork: (kind) => void work.push(kind),
      ...options,
    });
    return work;
  };
  const publish = (name: string, size: number, age: number): string[] =>
    count("grown", seed("grown", name, size, age));
  const counted = ["resolve"];
  const collected = ["resolve", "snapshot", "locks"];
  assert.deepEqual(publish("first", 30, 9 * minute), collected, "no pass yet");
  assert.deepEqual(publish("second", 30, 8 * minute), counted);
  assert.deepEqual(publish("third", 40, 7 * minute), counted, "the limit");
  assert.deepEqual(publish("fourth", 20, 6 * minute), collected);
  assert.deepEqual(entries("grown"), ["fourth", "third"]);
  assert.deepEqual(publish("fifth", 40, 0), counted, "60 bytes were left");
  fs.writeFileSync(path.join(root, "grown", ".gc-size"), "\n");
  assert.deepEqual(publish("sixth", 20, 10 * minute), collected);
  assert.deepEqual(entries("grown"), ["fifth", "fourth", "sixth"]);

  // A size that may be too low is not known.
  const outer = path.join(root, "outer-size");
  for (const [cache, spoil] of [
    ["cut", (size) => fs.appendFileSync(size, "+9")],
    ["empty", (size) => fs.writeFileSync(size, "")],
    [
      "linked-size",
      (size) => {
        fs.renameSync(size, outer);
        fs.linkSync(outer, size);
      },
    ],
    // Another ttsc version made a pass and counted nothing.
    ["other", (_, marker) => fs.writeFileSync(marker, `${now - second}\n`)],
    ["future", (_, marker) => fs.writeFileSync(marker, `${now + day}\n`)],
  ] satisfies [string, (size: string, marker: string) => void][]) {
    assert.deepEqual(count(cache, seed(cache, "one", 20, 0)), collected, cache);
    assert.deepEqual(count(cache, seed(cache, "two", 20, 0)), counted, cache);
    spoil(
      path.join(root, cache, ".gc-size"),
      path.join(root, cache, ".gc-last-run"),
    );
    const held = cache === "linked-size" && fs.readFileSync(outer, "utf8");
    assert.deepEqual(count(cache, seed(cache, "three", 20, 0)), collected);
    assert.deepEqual(count(cache, seed(cache, "four", 20, 0)), counted, cache);
    if (held !== false) assert.equal(fs.readFileSync(outer, "utf8"), held);
  }
  // The entry the caller protects has no real path, so the pass ends there. It
  // deletes nothing and comes to no lock.
  assert.deepEqual(
    count("cut", path.join(root, "cut", "gone")),
    ["resolve", "snapshot"],
    "an entry that cannot be read",
  );

  // Another build publishes and passes after this pass read the entries.
  const first = seed("busy", "first", 40, 9 * minute);
  let meanwhile: string[] = [];
  count("busy", first, {
    onWork: (kind) => {
      if (kind === "locks")
        meanwhile = count("busy", seed("busy", "second", 30, 8 * minute));
    },
  });
  assert.deepEqual(meanwhile, collected);
  assert.deepEqual(count("busy", seed("busy", "third", 30, 0)), counted);
  assert.deepEqual(count("busy", seed("busy", "fourth", 20, 0)), collected);
  assert.deepEqual(entries("busy"), ["fourth", "second", "third"]);
}
