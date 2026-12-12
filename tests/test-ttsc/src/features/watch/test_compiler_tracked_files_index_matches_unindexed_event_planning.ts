import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { CompilerTrackedFilesIndex } from "../../../../../packages/ttsc/src/launcher/internal/watch/CompilerTrackedFilesIndex";
import { WatchPaths } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchPaths";
import { planCompilerDirectoryWatchEvent } from "../../../../../packages/ttsc/src/launcher/internal/watch/planCompilerDirectoryWatchEvent";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies `CompilerTrackedFilesIndex` and memoized `WatchPaths.pathKey`
 * preserve exact parity with unindexed event planning and `lexicalKey`
 * (samchon/ttsc#2113).
 *
 * Indexed untracked-event rejection must never drop an ASCII case alias, a
 * non-ASCII Unicode spelling, a member-holding directory, an emitted output or
 * a tracked member's extension. Memoized lexical keys must match
 * `identities.lexicalKey` across nested, sibling, mixed-case and non-ASCII
 * paths.
 *
 * 1. Create tracked ASCII, mixed-case and non-ASCII files, plus an output
 *    directory and a member-holding output directory.
 * 2. Compare `WatchPaths.pathKey` with `identities.lexicalKey` on every path.
 * 3. Run `planCompilerDirectoryWatchEvent` with and without `trackedIndex` across
 *    exact hits, case aliases, non-ASCII spellings, untracked files,
 *    member-free outputs, member-holding outputs and directories under
 *    insensitive, sensitive and unknown case policies, requiring exact plan
 *    equality.
 * 4. Use the other path grammar to check unnamed events and parent renames against
 *    the known source, with and without the index.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `CompilerTrackedFilesIndex.create`, `WatchPaths.pathKey` and `planCompilerDirectoryWatchEvent` directly against real temporary paths and explicit case-policy contexts.
 * @evidence contracts/testing.md#independent-expectations Unindexed `planCompilerDirectoryWatchEvent` and `identities.lexicalKey` act as exact reference oracles alongside explicit semantic assertions on each event plan.
 * @evidence contracts/testing.md#distinguishing-cases Covers exact hits, ASCII case aliases under insensitive/sensitive/unknown policies, non-ASCII Unicode files, untracked non-readable logs, untracked `.ts` files, `outDir` without members vs `outDir` holding a member and parent directories holding members.
 * @evidence contracts/testing.md#execution-ownership Unit test under src/features/watch over TestProject-owned files with no watchers, compiler processes or native subscriptions.
 */
export function test_compiler_tracked_files_index_matches_unindexed_event_planning(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-tracked-index-"),
  );
  const srcDir = path.join(root, "src");
  const distEmpty = path.join(root, "dist");
  const distWithMember = path.join(root, "dist-mixed");
  const trackedAscii = path.join(srcDir, "Main.ts");
  const trackedUnicode = path.join(srcDir, "café.ts");
  const trackedCustomExt = path.join(srcDir, "schema.graphql");
  const trackedInDist = path.join(distWithMember, "included.ts");

  for (const dir of [srcDir, distEmpty, distWithMember]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  for (const file of [
    trackedAscii,
    trackedUnicode,
    trackedCustomExt,
    trackedInDist,
  ]) {
    fs.writeFileSync(file, "export const x = 1;\n", "utf8");
  }
  const untrackedLog = path.join(root, "debug.log");
  const untrackedTs = path.join(srcDir, "other.ts");
  const untrackedCustom = path.join(root, "more.graphql");
  const emittedInEmptyDist = path.join(distEmpty, "Main.js");
  const emittedInMixedDist = path.join(distWithMember, "other.ts");
  for (const file of [
    untrackedLog,
    untrackedTs,
    untrackedCustom,
    emittedInEmptyDist,
    emittedInMixedDist,
  ]) {
    fs.writeFileSync(file, "content\n", "utf8");
  }

  for (const [policyName, caseSensitive] of [
    ["insensitive", () => false],
    ["sensitive", () => true],
    ["unknown", () => undefined],
  ] as const) {
    const identities = createProjectInputPathIdentityContext({
      caseSensitive,
      throwOnRealpathError: false,
    });
    const trackedFiles = new Map<string, string>();
    for (const file of [
      trackedAscii,
      trackedUnicode,
      trackedCustomExt,
      trackedInDist,
    ]) {
      const memoKey = WatchPaths.pathKey(file, identities);
      assert.equal(
        memoKey,
        identities.lexicalKey(file),
        `WatchPaths.pathKey diverged from lexicalKey under ${policyName} for ${file}`,
      );
      trackedFiles.set(memoKey, file);
    }
    const index = CompilerTrackedFilesIndex.create(trackedFiles);
    const outputFiles = new Map<string, string>([
      [WatchPaths.pathKey(emittedInEmptyDist, identities), emittedInEmptyDist],
    ]);

    const probes: Array<{ changed: string; event: "change" | "rename" }> = [
      { changed: trackedAscii, event: "change" },
      { changed: path.join(srcDir, "main.ts"), event: "change" },
      { changed: path.join(srcDir, "CAFÉ.ts"), event: "change" },
      { changed: trackedUnicode, event: "change" },
      { changed: untrackedLog, event: "rename" },
      { changed: untrackedTs, event: "rename" },
      { changed: untrackedCustom, event: "rename" },
      { changed: emittedInEmptyDist, event: "rename" },
      { changed: emittedInMixedDist, event: "rename" },
      { changed: srcDir, event: "rename" },
      { changed: distEmpty, event: "rename" },
      { changed: distWithMember, event: "rename" },
    ];

    for (const probe of probes) {
      const base = {
        changed: probe.changed,
        event: probe.event,
        exists: fs.existsSync,
        identities,
        isDirectory: WatchPaths.isDirectory,
        location: root,
        outputFiles,
        outputs: [distEmpty, distWithMember],
        platform: process.platform,
        trackedFiles,
      };
      const unindexed = planCompilerDirectoryWatchEvent(base);
      const indexed = planCompilerDirectoryWatchEvent({
        ...base,
        trackedIndex: index,
      });
      assert.deepEqual(
        indexed,
        unindexed,
        `indexed plan differed from unindexed plan under ${policyName} for ${probe.changed} (${probe.event})`,
      );
    }

    // Explicit sanity checks independent of the oracle.
    const logPlan = planCompilerDirectoryWatchEvent({
      changed: untrackedLog,
      event: "rename",
      exists: fs.existsSync,
      identities,
      isDirectory: WatchPaths.isDirectory,
      location: root,
      outputs: [distEmpty, distWithMember],
      platform: process.platform,
      trackedFiles,
      trackedIndex: index,
    });
    assert.deepEqual(logPlan, { changes: [], rearm: [], refresh: false });

    const customExtPlan = planCompilerDirectoryWatchEvent({
      changed: untrackedCustom,
      event: "rename",
      exists: fs.existsSync,
      identities,
      isDirectory: WatchPaths.isDirectory,
      location: root,
      outputs: [distEmpty, distWithMember],
      platform: process.platform,
      trackedFiles,
      trackedIndex: index,
    });
    assert.equal(
      customExtPlan.refresh,
      true,
      "an untracked file with a tracked member's extension must refresh",
    );
  }

  // Verify explicit non-host platform identities and tracked indexes do not
  // fall back to host path grammar.
  const otherPlatform: NodeJS.Platform =
    process.platform === "win32" ? "linux" : "win32";
  const otherSample =
    otherPlatform === "win32"
      ? "C:\\Work\\Project\\Src\\Main.ts"
      : "/work/project/Src/Main.ts";
  const otherIdentities = createProjectInputPathIdentityContext({
    caseSensitive: () => false,
    platform: otherPlatform,
    realpath: (value) => value,
    throwOnRealpathError: false,
  });
  assert.equal(
    WatchPaths.pathKey(otherSample, otherIdentities),
    otherIdentities.lexicalKey(otherSample),
    "WatchPaths.pathKey must honor the supplied context platform",
  );
  const otherKey = otherIdentities.lexicalKey(otherSample);
  const otherFiles = new Map([[otherKey, otherSample]]);
  const otherIndex = CompilerTrackedFilesIndex.create(
    otherFiles,
    otherPlatform,
  );
  assert.equal(otherIndex.platform, otherPlatform);
  assert.ok(otherIndex.extensions.has(".ts"));
  const otherPath = otherPlatform === "win32" ? path.win32 : path.posix;
  const location = otherPath.dirname(otherSample);
  for (const trackedIndex of [undefined, otherIndex]) {
    const input: Parameters<typeof planCompilerDirectoryWatchEvent>[0] = {
      event: "rename",
      exists: (file: string) => file === otherSample,
      identities: otherIdentities,
      location,
      platform: otherPlatform,
      trackedFiles: otherFiles,
      trackedIndex,
    };
    assert.deepEqual(planCompilerDirectoryWatchEvent(input).changes, [
      otherSample,
    ]);
    assert.equal(
      planCompilerDirectoryWatchEvent({ ...input, changed: location }).refresh,
      true,
      "a renamed parent can remove a tracked source",
    );
  }
}
