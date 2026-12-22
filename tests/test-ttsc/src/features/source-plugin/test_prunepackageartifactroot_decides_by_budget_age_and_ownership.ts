import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourceNativeRetirement } from "../../../../../packages/ttsc/src/internal/SourceNativeRetirement";
import { prunePackageArtifactRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/prunePackageArtifactRoot";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the package artifact root goes only when it is due and wholly owned.
 *
 * 1. Prune at the idle, size and entry limits, and one step past each. A root
 *    without a recorded use is not idle.
 * 2. Prune an expired root at the deepest known level, and one level below it.
 * 3. Prune expired roots with a linked and an unknown entry, a root of another
 *    name, one beside another cache and one that is a link: all stay. A root
 *    counted within a day is not counted again unless a build may have added to
 *    it.
 * 4. Prune an expired root under a pending, then an unknown native owner, and
 *    after a joined one. Prune one without a heartbeat, and one whose native
 *    owner appears once the pass began: both stay. No pass leaves a record.
 *
 * @evidence contracts/testing.md#behavioral-verification Each row calls the shipped collector on real directories and checks whether the root and what a link leads to exist afterwards.
 * @evidence contracts/testing.md#independent-expectations Thirty days, sixteen GiB, 100000 entries by a smaller stand-in and six levels are written out as literals.
 * @evidence contracts/testing.md#distinguishing-cases Every refusal has a neighbor that differs in one property and is removed.
 * @evidence contracts/testing.md#execution-ownership TestExecutor runs this unit on temporary directories. Sizes and an entry of another kind are supplied, so every system decides them; no process starts.
 */
export function test_prunepackageartifactroot_decides_by_budget_age_and_ownership(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-artifact-prune-"),
  );
  const now = 1_800_000_000_000;
  const day = 24 * 60 * 60 * 1_000;
  const month = 30 * day;
  const limit = 16 * 1024 * 1024 * 1024;
  let serial = 0;

  /** One cache base with an artifact root last used `idle` ago. */
  const seed = (idle: number, name: string = "package-artifacts") => {
    const base = path.join(root, `cache-${serial++}`);
    const cache = path.join(base, "go-build");
    const artifacts = path.join(base, name);
    const body = path.join(artifacts, "base", "body");
    fs.mkdirSync(cache, { recursive: true });
    fs.mkdirSync(path.dirname(body), { recursive: true });
    fs.writeFileSync(body, "body");
    fs.writeFileSync(path.join(artifacts, ".last-used"), `${now - idle}\n`);
    return { artifacts, body, cache };
  };
  type Options = Parameters<typeof prunePackageArtifactRoot>[3];
  const survives = (
    entry: { artifacts: string; cache: string },
    options?: Options,
  ): boolean => {
    let running = 0;
    prunePackageArtifactRoot(entry.cache, entry.artifacts, now, {
      force: true,
      startHeartbeat: () => (++running, { stop: () => --running }),
      ...options,
    });
    assert.equal(running, 0, "the pass left its heartbeat running");
    const records = maintenance(entry);
    if (fs.existsSync(records))
      assert.deepEqual(fs.readdirSync(records), [], "a record would block Go");
    return fs.existsSync(entry.artifacts);
  };
  const maintenance = (entry: { cache: string }): string =>
    path.join(entry.cache, ".ttsc-maintenance");

  assert.equal(survives(seed(month)), true, "idle for exactly the limit");
  assert.equal(survives(seed(month + 1)), false, "idle past the limit");
  const undated = seed(month + 1);
  fs.rmSync(path.join(undated.artifacts, ".last-used"));
  assert.equal(survives(undated), true, "no use is recorded");

  const sized = (total: number): boolean => {
    const entry = seed(0);
    const marker = fs.statSync(path.join(entry.artifacts, ".last-used")).size;
    return survives(entry, {
      inspect: (file) =>
        file === entry.body
          ? supplied("file", total - marker)
          : fs.lstatSync(file),
    });
  };
  assert.equal(sized(limit), true, "exactly the size limit");
  assert.equal(sized(limit + 1), false, "one byte over the size limit");

  // The marker, `base` and `base/body`.
  assert.equal(survives(seed(0), { maxEntries: 3 }), true, "the entry limit");
  assert.equal(survives(seed(0), { maxEntries: 2 }), false, "one entry more");

  const nested = (levels: number): boolean => {
    const entry = seed(month + 1);
    fs.mkdirSync(
      path.join(
        entry.artifacts,
        ...Array.from({ length: levels }, (_, level) => `level-${level}`),
      ),
      { recursive: true },
    );
    return survives(entry);
  };
  assert.equal(nested(6), false, "the deepest known level");
  assert.equal(nested(7), true, "a level no writer makes");

  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "foreign"), "foreign");
  const link = (location: string): void =>
    fs.symlinkSync(
      outside,
      location,
      process.platform === "win32" ? "junction" : "dir",
    );
  const linked = seed(month + 1);
  link(path.join(linked.artifacts, "linked"));
  assert.equal(survives(linked), true, "an entry that leads elsewhere");

  const unknown = seed(month + 1);
  assert.equal(
    survives(unknown, {
      inspect: (file) =>
        file === unknown.body ? supplied("other", 0) : fs.lstatSync(file),
    }),
    true,
    "an entry that is no file, directory or link",
  );
  assert.equal(
    survives(unknown, { force: false }),
    true,
    "the same root with known entries, counted already",
  );
  assert.equal(survives(unknown), false, "the same root after another build");

  // A build that adds nothing here counts nothing within a day.
  const counted = seed(0);
  let entries = 0;
  const daily = (at: number): number => {
    entries = 0;
    prunePackageArtifactRoot(counted.cache, counted.artifacts, at, {
      inspect: (file) => (++entries, fs.lstatSync(file)),
      startHeartbeat: () => ({ stop: () => undefined }),
    });
    return entries;
  };
  assert.deepEqual(
    [now, now + day - 1, now + day].map(daily),
    // The marker of the first count is an entry of the second.
    [3, 0, 4],
  );

  assert.equal(
    survives(seed(month + 1, "artifacts")),
    true,
    "a root of another name",
  );
  const other = seed(month + 1);
  assert.equal(
    survives({ artifacts: other.artifacts, cache: seed(0).cache }),
    true,
    "the root of another cache",
  );
  assert.equal(survives(other), false, "the same root beside its own cache");

  const alias = seed(month + 1);
  fs.rmSync(alias.artifacts, { recursive: true });
  fs.writeFileSync(path.join(outside, ".last-used"), "1\n");
  link(alias.artifacts);
  assert.equal(survives(alias), true, "a root that is a link");
  assert.equal(
    fs.readFileSync(path.join(outside, "foreign"), "utf8"),
    "foreign",
  );

  for (const outcome of ["unknown", "joined"] as const) {
    const owned = seed(month + 1);
    SourceNativeRetirement.run(
      SourceNativeRetirement.createScope(`artifact-${outcome}`),
      () => {
        SourceNativeRetirement.registerSharedRoot(owned.artifacts);
        SourceNativeRetirement.begin("build");
        assert.equal(survives(owned), true, "a pending native owner");
        assert.equal(
          fs.existsSync(maintenance(owned)),
          false,
          "a pass that cannot remove anything holds no build up",
        );
        SourceNativeRetirement.settle("build", outcome);
        assert.equal(survives(owned), outcome === "unknown", outcome);
      },
    );
  }

  const unfresh = seed(month + 1);
  assert.equal(
    survives(unfresh, { startHeartbeat: () => undefined }),
    true,
    "no heartbeat can start",
  );
  assert.equal(survives(unfresh), false, "the same root with a heartbeat");
  const late = seed(month + 1);
  assert.equal(
    survives(late, {
      startHeartbeat: () => {
        const guards = path.join(late.artifacts, ".ttsc-native-retirements");
        fs.mkdirSync(guards);
        fs.writeFileSync(path.join(guards, "guard.json"), "{}");
        return { stop: () => undefined };
      },
    }),
    true,
    "a native owner that came while the pass began",
  );
}

/** Metadata of an entry this system may not be able to create. */
function supplied(
  kind: "file" | "other",
  size: number,
): Pick<fs.Stats, "isDirectory" | "isFile" | "size"> {
  return {
    isDirectory: () => false,
    isFile: () => kind === "file",
    size,
  };
}
