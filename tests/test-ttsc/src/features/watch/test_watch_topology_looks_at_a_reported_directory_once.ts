import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { createCaseSensitivityObservations } from "../../../../../packages/ttsc/src/internal/pathIdentity/createCaseSensitivityObservations";
import { DirectoryReadings } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryReadings";
import { IncludedDirectories } from "../../../../../packages/ttsc/src/launcher/internal/watch/IncludedDirectories";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies the first report of a project looks at each source directory once,
 * and that a look before the walk of the `include` patterns hides nothing.
 *
 * The case probe, the links of the members, the walk of the patterns and the
 * watch for nearer packages each asked for the same directories again.
 *
 * 1. Report the members of a project with nested, linked and empty directories:
 *    each directory is listed once, and the whole refresh keeps the
 *    observations it began with.
 * 2. Walk the patterns over a listing that is older than a directory in it: the
 *    next question finds that directory.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology and walk read a real project; the topology's reader, its case probe's reader and its observations are counted where it takes them.
 * @evidence contracts/testing.md#independent-expectations The authored tree fixes the directories, and one look at each is the requirement.
 * @evidence contracts/testing.md#distinguishing-cases Directories with members, one without and one behind a link; a directory created after the listing against those in it.
 * @evidence contracts/testing.md#execution-ownership In-process owners over a test-owned folder with recorded subscriptions; no compiler or native watcher starts.
 */
export async function test_watch_topology_looks_at_a_reported_directory_once(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-one-look-"),
  );
  const at = (...names: string[]): string => path.join(root, ...names);
  const name = (location: string): string =>
    path.relative(root, location).replaceAll("\\", "/");
  for (const directory of [
    at("app", "src", "a", "b"),
    at("app", "src", "empty"),
    at("outside"),
  ])
    fs.mkdirSync(directory, { recursive: true });
  fs.symlinkSync(at("outside"), at("app", "src", "linked"), "junction");
  const members = [
    at("app", "src", "main.ts"),
    at("app", "src", "a", "one.ts"),
    at("app", "src", "a", "b", "two.ts"),
  ];
  for (const file of members) fs.writeFileSync(file, "export {};\n");
  const tsconfig = at("app", "tsconfig.json");
  fs.writeFileSync(
    tsconfig,
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
  );
  await waitPastFileTimeSlack(root);

  // 1.
  const asked = new Map<string, number>();
  const count = (location: string): void => {
    asked.set(name(location), (asked.get(name(location)) ?? 0) + 1);
  };
  let observations = 0;
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    { cwd: at("app"), files: [], projectRoot: at("app"), tsconfig },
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
    ((location: string, options: { withFileTypes: true }) => {
      count(location);
      return fs.readdirSync(location, options);
    }) as typeof fs.readdirSync,
    () => assert.fail("the build's report names the members"),
    (options) => {
      ++observations;
      return createCaseSensitivityObservations({
        // A probe with a reader of its own looks beside the topology's.
        readdir: (location) => {
          count(location);
          return fs.readdirSync(location);
        },
        ...options,
      });
    },
    undefined,
    async () => assert.fail("nothing lists the compiler's inputs"),
    undefined,
    { platform: "linux", streams: () => true },
  );
  try {
    topology.refresh(false, undefined, "reportFollows");
    await topology.whenIdle();
    observations = 0;
    asked.clear();
    const startedAt = Date.now();
    topology.refresh(true, members, undefined, startedAt, startedAt);
    assert.deepEqual(
      [...asked].filter(([, count]) => count !== 1),
      [],
      "no directory is listed again",
    );
    for (const directory of [
      "app/src",
      "app/src/a",
      "app/src/a/b",
      "app/src/empty",
      "app/src/linked",
    ])
      assert.ok(asked.has(directory), directory);
    assert.equal(observations, 1, "the refresh begins one set");
    await topology.whenIdle();
  } finally {
    topology.close();
  }

  // 2.
  const readings = new DirectoryReadings();
  const roots = new IncludedDirectories(
    [readProjectConfig({ cwd: at("app"), tsconfig })],
    () => false,
    readings,
  );
  const next = (): string[] =>
    roots
      .next(readings)
      .map(({ directory }) => name(directory))
      .sort();
  assert.deepEqual(next(), [
    "app/src",
    "app/src/a",
    "app/src/a/b",
    "app/src/empty",
    "app/src/linked",
  ]);
  fs.mkdirSync(at("app", "src", "late"));
  assert.deepEqual(next(), ["app/src/late"]);
  assert.deepEqual(next(), []);
}
