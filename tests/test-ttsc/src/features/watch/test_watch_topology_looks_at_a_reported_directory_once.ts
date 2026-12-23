import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { createCaseSensitivityObservations } from "../../../../../packages/ttsc/src/internal/pathIdentity/createCaseSensitivityObservations";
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
 * The links of the members, the walk of the patterns and the wait for their
 * bases each asked for the same directories again.
 *
 * 1. Report the members of a project with nested, linked and empty directories:
 *    each directory is listed once, and the whole refresh keeps the observations
 *    it began with.
 * 2. Walk the patterns over a listing that is older than a directory in it: the
 *    next question finds that directory.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology and walk read a real project; the listings are counted at the topology's own reader, and its observations where it begins them.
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
  const listed: string[] = [];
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
      listed.push(name(location));
      return fs.readdirSync(location, options);
    }) as typeof fs.readdirSync,
    () => assert.fail("the build's report names the members"),
    () => {
      ++observations;
      return createCaseSensitivityObservations();
    },
    undefined,
    async () => assert.fail("nothing lists the compiler's inputs"),
    undefined,
    { platform: "linux", streams: () => true },
  );
  try {
    topology.refresh(false, undefined, "reportFollows");
    await topology.whenIdle();
    listed.length = 0;
    observations = 0;
    const startedAt = Date.now();
    topology.refresh(true, members, undefined, startedAt, startedAt);
    assert.deepEqual(listed.sort(), [
      "app/src",
      "app/src/a",
      "app/src/a/b",
      "app/src/empty",
      "app/src/linked",
    ]);
    assert.equal(observations, 1, "the refresh begins one set");
    await topology.whenIdle();
  } finally {
    topology.close();
  }

  // 2.
  const since = Date.now();
  const late = at("app", "src", "late");
  fs.mkdirSync(late);
  await waitPastFileTimeSlack(root);
  const roots = new IncludedDirectories(
    [readProjectConfig({ cwd: at("app"), tsconfig })],
    () => false,
    {
      readdir: (directory) =>
        fs
          .readdirSync(directory, { withFileTypes: true })
          .filter((entry) => entry.name !== "late"),
      since,
    },
  );
  const answers = [roots.next(), roots.next(), roots.next()].map((found) =>
    found.map(({ directory }) => name(directory)).sort(),
  );
  assert.deepEqual(answers, [
    [
      "app/src",
      "app/src/a",
      "app/src/a/b",
      "app/src/empty",
      "app/src/linked",
    ],
    ["app/src/late"],
    [],
  ]);
}
