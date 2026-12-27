import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies silent imports use the effective resolution options (#3537).
 *
 * 1. Report a builtin with and without exact and wildcard path mappings.
 * 2. Prefer a suffixed source over a listed member by config or response file.
 * 3. Reverse the order of an override and a reset. Repeat every report.
 *
 * @evidence contracts/testing.md#behavioral-verification The watch reads real project and response files. A resident lookup callback counts questions after reports with no diagnostics.
 * @evidence contracts/testing.md#independent-expectations A matching mapping overrides a builtin. The last suffix assignment wins, and null restores ordinary lookup. Each unchanged question needs one answer.
 * @evidence contracts/testing.md#distinguishing-cases Matching and unrelated names, direct and response overrides, a reset and repeated reports distinguish the selection from the source text.
 * @evidence contracts/testing.md#execution-ownership This exported unit owns temporary files, recorded subscriptions and in-process answers. No watch or compiler process starts.
 */
export async function test_watch_topology_rechecks_redirected_imports(): Promise<void> {
  const counts: number[] = [];
  const mapped = { paths: { fs: ["./shim.ts"] } };
  const suffixed = { moduleSuffixes: [".native", ""] };
  const reset = ["--moduleSuffixes", "null"];
  const cases: [string, object, string[], number][] = [
    ["fs", mapped, [], 1],
    ["node:fs", mapped, [], 0],
    ["node:fs", { paths: { "node:*": ["./*.ts"] } }, [], 1],
    ["./feature", suffixed, [], 1],
    ["./feature", suffixed, reset, 0],
    ["./feature", {}, [...reset, "@flags.rsp"], 1],
    ["./feature", {}, ["@flags.rsp", ...reset], 0],
  ];
  for (const [name, compilerOptions, passthrough] of cases) {
    const root = TestProject.physicalPath(
      TestProject.createProject({
        "tsconfig.json": JSON.stringify({
          compilerOptions,
          files: ["main.ts", "feature.ts"],
        }),
        "flags.rsp": "--moduleSuffixes .native",
        "main.ts": `import "${name}";`,
        "feature.ts": "export {};",
      }),
    );
    const tsconfig = path.join(root, "tsconfig.json");
    const files = [path.join(root, "main.ts"), path.join(root, "feature.ts")];
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    let asked = 0;
    const topology = new WatchTopology(
      { cwd: root, files: [], passthrough, projectRoot: root, tsconfig },
      {
        onError: (location, error) => {
          throw new Error(`watch error on ${location}`, { cause: error });
        },
        onInputChange: () => undefined,
        onTopologyChange: () => undefined,
        onUnresolvedLookups: async () => {
          ++asked;
          return { files: [], lines: [] };
        },
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      () => files,
    );
    try {
      topology.refresh(false);
      for (let report = 0; report < 2; report++) {
        topology.followUnresolvedImports("");
        await topology.whenIdle();
      }
      counts.push(asked);
    } finally {
      topology.close();
    }
  }
  assert.deepEqual(
    counts,
    cases.map((row) => row[3]),
    "silent imports skipped the selected resolution options",
  );
}
