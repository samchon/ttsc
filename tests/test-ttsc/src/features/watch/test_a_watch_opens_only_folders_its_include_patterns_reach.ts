import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/** Every folder of the authored workspace that a watch could open. */
const FOLDERS = [
  "app",
  "app/lib",
  "app/lib/part",
  "app/lib/part/deep",
  "app/sub",
  "app/v1.0",
  "app/v1.0/api",
  "shared",
  "shared/pkg",
  "shared/pkg/inner",
  "shared/v1.0",
  "shared/v1.0/api",
];

/**
 * Verifies a watch opens no folder that no `include` pattern can select a file
 * from (samchon/ttsc#4048), and every folder that one can (samchon/ttsc#4052).
 *
 * `*.ts` selects files of one folder. The watch once opened every folder below
 * it as well, which costs one handle each where a watch hears one folder.
 *
 * The compiler reads `v1.0` as the name of a file. While nothing listed the
 * project, the watch once took a folder of that name for one without folders to
 * hear, although another pattern entered it. No other pattern enters a hidden
 * folder or a package, so such a one is still heard alone.
 *
 * The one exception holds the first folder of a pattern that starts outside a
 * listed project. Nothing else tells that this first folder left or was
 * replaced.
 *
 * 1. Fail the first build and the listing after it, for projects with different
 *    patterns. The whole project is watched, since nothing names its members.
 *    Outside it, only the folders of the patterns are open.
 * 2. Report the members of each project. The folders of its patterns and of its
 *    members are open, and no other but the exception.
 * 3. Leave an import of a missing file in a folder that no pattern reaches. That
 *    folder is open as well then. Create the file: one build starts.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology reads a real config and opens recorded watches over real folders.
 * @evidence contracts/testing.md#independent-expectations Each row names the opened folders by hand, from what its patterns can select and from where they start outside the project.
 * @evidence contracts/testing.md#distinguishing-cases A pattern for one folder stands alone, beside, above and below a recursive one, inside and outside the project. A watch that enters every wildcard opens too many folders, and one that never enters below such a pattern misses those of the recursive one. A folder with a dot in its name stands alone, below a recursive pattern and beside one of its own. A hidden folder and a package are named beside a recursive pattern that enters neither.
 * @evidence contracts/testing.md#execution-ownership In-process topologies over a workspace of the test with recorded subscriptions. No process and no timer starts.
 */
export async function test_a_watch_opens_only_folders_its_include_patterns_reach(): Promise<void> {
  const lib = ["app", "app/lib", "app/lib/part", "app/lib/part/deep"];
  const project = [...lib, "app/sub", "app/v1.0", "app/v1.0/api"];
  const dotted = ["shared/v1.0", "shared/v1.0/api"];
  const shared = ["shared", "shared/pkg", "shared/pkg/inner", ...dotted];
  const main = "app/main.ts";
  const rows: {
    include: string[];
    listed: string[];
    members?: string[];
    name: string;
    /** Folders that only the workspace of this row has. */
    own?: string[];
    /** The folders beside the project's that a failed build waits in. */
    waiting?: string[];
  }[] = [
    { name: "one folder", include: ["*.ts"], listed: ["app"] },
    {
      name: "one folder and an imported member",
      include: ["*.ts"],
      members: [main, "app/sub/a.ts"],
      listed: ["app", "app/sub"],
    },
    {
      name: "one folder above a recursive pattern",
      include: ["*.ts", "lib/**/*.ts"],
      listed: lib,
    },
    {
      name: "one folder below a recursive pattern",
      include: ["lib/part/*.ts", "lib/**/*.ts"],
      listed: lib,
    },
    {
      name: "one folder outside",
      include: ["../shared/*.ts"],
      listed: ["app", "shared"],
      waiting: ["shared"],
    },
    {
      name: "one folder outside below a recursive pattern",
      include: ["../shared/pkg/*.ts", "../shared/**/*.ts"],
      listed: ["app", ...shared],
      waiting: shared,
    },
    {
      name: "a dotted folder below a recursive pattern",
      include: ["v1.0", "**/*.ts"],
      listed: project,
    },
    {
      name: "a hidden folder beside a recursive pattern",
      include: [".storybook", "**/*.ts"],
      own: ["app/.storybook", "app/.storybook/inner"],
      listed: [...project, "app/.storybook"],
      waiting: ["app/.storybook"],
    },
    {
      // The folder of the packages itself is open for their links.
      name: "a package beside a recursive pattern",
      include: ["node_modules/pkg.js", "**/*.ts"],
      own: [
        "app/node_modules",
        "app/node_modules/pkg.js",
        "app/node_modules/pkg.js/inner",
      ],
      listed: [...project, "app/node_modules", "app/node_modules/pkg.js"],
      waiting: ["app/node_modules/pkg.js"],
    },
    {
      // Once the project is listed, the folder that holds a base outside it is
      // open as well: only that one tells that the base left or was replaced.
      // For the base `shared` it is the workspace itself, which no row names.
      name: "a dotted folder outside",
      include: ["../shared/v1.0"],
      listed: ["app", "shared", "shared/v1.0"],
      waiting: ["shared/v1.0"],
    },
    {
      name: "a dotted folder outside below a recursive pattern",
      include: ["../shared/v1.0", "../shared/**/*.ts"],
      listed: ["app", ...shared],
      waiting: shared,
    },
    {
      name: "a dotted folder outside with a pattern of its own",
      include: ["../shared/v1.0", "../shared/v1.0/**/*.ts"],
      listed: ["app", "shared", ...dotted],
      waiting: dotted,
    },
  ];
  const ledger = new TestFailureLedger();
  for (const platform of ["linux", "darwin"] as const)
    for (const { include, listed, members, name, own, waiting } of rows)
      await ledger.rowAsync(`${platform}: ${name}`, async () => {
        const folders = [...FOLDERS, ...(own ?? [])];
        const opened = await open(
          platform,
          folders,
          include,
          members ?? [main],
        );
        assert.deepEqual(opened, {
          arrived: ["compiler"],
          awaiting: folders.filter(
            (folder) => folder === "app/sub" || listed.includes(folder),
          ),
          failed: [...project, ...(waiting ?? [])],
          listed,
        });
      });
  ledger.throwIfFailed("a watch opened other folders than its patterns reach");
}

/**
 * The folders one project's watch holds after its first build failed, after the
 * next one reported its members, and while an import waits for a file.
 * `arrived` holds what was told of that file once it came.
 */
async function open(
  platform: "darwin" | "linux",
  folders: string[],
  include: string[],
  members: string[],
): Promise<
  Record<"arrived" | "awaiting" | "failed" | "listed", readonly string[]>
> {
  const base = TestProject.physicalPath(TestProject.tmpdir("ttsc-reach-"));
  const at = (location: string): string =>
    path.join(base, ...location.split("/"));
  for (const folder of folders) fs.mkdirSync(at(folder), { recursive: true });
  for (const member of members) fs.writeFileSync(at(member), "export {};\n");
  const tsconfig = at("app/tsconfig.json");
  fs.writeFileSync(tsconfig, JSON.stringify({ include }));
  const missing = at("app/sub/missing.ts");

  const arrived: string[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    { cwd: at("app"), files: [], projectRoot: at("app"), tsconfig },
    {
      onError: (location, error) => {
        throw new Error(`watch error on ${location}`, { cause: error });
      },
      onInputChange: (change) => {
        if (change.path === missing) arrived.push(change.kind);
      },
      onMembershipCandidates: async () => "same",
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => {
      throw new Error("no inputs were found");
    },
    undefined,
    undefined,
    undefined,
    async () => ({ files: [], places: [{ kind: "file", path: missing }] }),
    { platform, streams: () => true },
  );
  const held = (): string[] =>
    folders.filter((folder) =>
      recorder.watchers.some(
        ({ active, location }) => active && location === at(folder),
      ),
    );
  try {
    topology.refresh(false, undefined, "reportFollows");
    await topology.whenIdle();
    assert.throws(
      () => topology.refresh(true, undefined, "reportFailed"),
      /no inputs were found/,
    );
    await topology.whenIdle();
    const failed = held();

    topology.refresh(true, members.map(at), undefined, Date.now() + 5_000);
    await topology.whenIdle();
    const listed = held();

    topology.followUnresolvedImports("./sub/missing");
    await topology.whenIdle();
    const awaiting = held();
    fs.writeFileSync(missing, "export {};\n");
    deliverWatchEvent(recorder.watchers, missing, "rename");
    await topology.whenIdle();
    return { arrived, awaiting, failed, listed };
  } finally {
    topology.close();
  }
}
