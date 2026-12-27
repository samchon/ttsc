import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginCacheRecord } from "../../../../../packages/ttsc/src/plugin/internal/PluginCacheRecord";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { collectPluginSourceFiles } from "../../../../../packages/ttsc/src/plugin/internal/source/collectPluginSourceFiles";
import { pluginSourceDigest } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceDigest";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies a plugin source record keeps the listing its walk read and replays
 * it instead of enumerating the source tree, only while every listed
 * directory's stamps hold on a device whose directory stamps move.
 *
 * A warm plugin load proved the ttsc package, thousands of files, by listing
 * every directory, seconds per process on Windows (samchon/ttsc#1852). A
 * directory's stamps move when an entry is created, removed or renamed in it,
 * so while they hold the population is the recorded one and only file metadata
 * remains to compare. A checksummed record with an authored digest shows
 * whether the digest was reused. Counting the walks the proof asked for
 * distinguishes a replay from a walk.
 *
 * 1. Prepare the identity directory, then open a store after the filesystem clock
 *    has had time to advance. The real probe must move both stamps.
 * 2. A hit records the listing its walk read. A held listing returns the record
 *    without listing any directory. A watch still learns the files (#3192).
 * 3. A store that has not admitted the device walks, and still reuses by
 *    signature.
 * 4. A file added in a nested directory moves that directory's stamps; the proof
 *    walks and reads the content again. Removing that file and setting the
 *    directory's modification time back still leaves its change stamp moved;
 *    the proof walks and reads again.
 *
 * @evidence contracts/testing.md#behavioral-verification PluginContentIdentities.open and sourceDirectory run against a real module tree and a real cache root; the returned digest, the record on disk and the walks the proof asked for are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations pluginSourceDigest called with no store is the oracle for every fresh reading, the corrupted literal for a reused record, and the walk count is none for a replay and one whenever a directory's stamps cannot stand for its entries.
 * @evidence contracts/testing.md#distinguishing-cases An unchanged tree replays; an unadmitted device walks yet reuses; a nested addition and a removal whose directory modification time was set back each walk and read again.
 * @evidence contracts/testing.md#execution-ownership The named unit calls the owning source operations directly over a copied package fixture and a private cache root; no Go process or product host runs.
 */
export function test_plugin_source_listing_replaces_enumeration_while_directory_stamps_hold(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-source-listing-"),
  );
  const module = path.join(root, "plugin");
  const cache = path.join(root, "cache");
  TestProject.copyDirectory(
    path.join(
      TestProject.WORKSPACE_ROOT,
      "packages",
      "ttsc",
      "test",
      "fixtures",
      "unit",
      "plugincontentidentities_reuses_a_digest_only_while_its_metadata_holds",
      "inputs-1",
    ),
    root,
  );
  for (const parts of [["main.go"], ["internal", "mark", "mark.go"]]) {
    const file = path.join(module, ...parts);
    fs.renameSync(`${file}.txt`, file);
  }
  const device = fs.statSync(module, { bigint: true }).dev;
  const settle = (): void => {
    const past = new Date(Date.now() - 3_600_000);
    for (const file of listFiles(module)) fs.utimesSync(file, past, past);
    nextFilesystemTick();
  };
  const open = (): PluginContentIdentities.Store => {
    const store = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: cache,
      env: {},
    });
    assert.ok(store, "a cache outside the sources opens a store");
    return store;
  };
  /** A store whose device premise is the module's, so each step is decided. */
  const admitted = (): PluginContentIdentities.Store => {
    const store = open();
    return { ...store, listings: new Set([...store.listings, device]) };
  };
  const recordFile = (): string => {
    const directory = path.join(cache, "identities");
    const entries = fs
      .readdirSync(directory)
      .filter((name) => name.endsWith(".json"));
    assert.equal(entries.length, 1, "one directory, one record");
    return path.join(directory, entries[0]!);
  };
  const corrupted = "0".repeat(64);
  const corrupt = (): void => {
    const file = recordFile();
    const entry = PluginCacheRecord.read(file) as { digest: string };
    entry.digest = corrupted;
    fs.writeFileSync(file, PluginCacheRecord.encode(file, entry));
  };
  /** The proof's digest and how many times it walked the module. */
  const prove = (store: PluginContentIdentities.Store): [string, number] => {
    let walks = 0;
    const seen = new Set<string>();
    const digest = PluginContentIdentities.sourceDirectory(
      store,
      module,
      (root, visit) => {
        assert.equal(root, module);
        walks += 1;
        return collectPluginSourceFiles(root, visit);
      },
      (file) => seen.add(file),
    );
    assert.ok(seen.has(path.join(module, "main.go")));
    assert.ok(seen.has(path.join(module, "internal", "mark", "mark.go")));
    return [digest, walks];
  };

  // The store can only qualify timestamps on a pre-existing directory. Allow
  // its creation and the probe writes to land in distinct filesystem ticks.
  fs.mkdirSync(path.join(cache, "identities"), { recursive: true });
  settle();
  let shown = false;
  for (let attempt = 0; attempt < 10 && !shown; attempt += 1) {
    if (attempt > 0) nextFilesystemTick();
    shown = open().listings.has(device);
  }
  assert.ok(shown, "a device that moves directory stamps is admitted");

  assert.equal(
    PluginContentIdentities.sourceDirectory(admitted(), module),
    pluginSourceDigest(module),
    "a cold reading records the content digest",
  );
  PluginContentIdentities.sourceDirectory(admitted(), module);
  const listing = JSON.parse(fs.readFileSync(recordFile(), "utf8")).listing;
  assert.ok(listing, "a hit records the listing its walk read");
  assert.deepEqual(
    listing.directories.map(([directory]: [string, string]) => directory),
    ["", "internal", path.join("internal", "mark")],
  );

  corrupt();
  assert.deepEqual(
    prove(admitted()),
    [corrupted, 0],
    "a held listing returns the record without listing a directory",
  );

  const unadmitted = { ...open(), listings: new Set<bigint>() };
  assert.deepEqual(
    prove(unadmitted),
    [corrupted, 1],
    "an unadmitted device walks once and still reuses",
  );

  const added = path.join(module, "internal", "mark", "added.go");
  fs.writeFileSync(added, "package mark\n");
  settle();
  // The second observation around the content read replays the first one's walk.
  assert.deepEqual(
    prove(admitted()),
    [pluginSourceDigest(module), 1],
    "an addition walks once and reads again",
  );

  corrupt();
  const mark = path.join(module, "internal", "mark");
  const stamps = fs.statSync(mark);
  fs.unlinkSync(added);
  fs.utimesSync(mark, stamps.atime, stamps.mtime);
  settle();
  assert.deepEqual(
    prove(admitted()),
    [pluginSourceDigest(module), 1],
    "a modification time set back does not hide a removal",
  );
}

function listFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const location = path.join(directory, entry.name);
    return entry.isDirectory() ? listFiles(location) : [location];
  });
}
