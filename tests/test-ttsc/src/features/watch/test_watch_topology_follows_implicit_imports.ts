import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { CompilerProjectSelection } from "../../../../../packages/ttsc/src/compiler/internal/project/CompilerProjectSelection";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies reports without diagnostics follow implicit imports (#3541).
 *
 * 1. Compare JSX runtimes with and without tags or an explicit import source.
 * 2. Compare checked and unchecked modules, scripts and declarations under
 *    importHelpers.
 * 3. Repeat each report and reset options on the command line.
 *
 * @evidence contracts/testing.md#behavioral-verification The topology and joining scan read each source and effective options. The lookup callback counts questions after empty reports.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go's GetJSXImplicitImportBase honors jsxImportSource under preserve. Its loader adds tslib for JavaScript, isolated files and external modules except declarations.
 * @evidence contracts/testing.md#distinguishing-cases Adjacent controls vary one option, source kind or module indicator. A repeated report must reuse the answer.
 * @evidence contracts/testing.md#execution-ownership The unit runner calls this export. Recorded subscriptions and authored compiler answers run in process.
 */
export async function test_watch_topology_follows_implicit_imports(): Promise<void> {
  const jsx = { jsx: "preserve", jsxImportSource: "view", noCheck: true };
  const automatic = {
    jsx: "react-jsx",
    jsxImportSource: "../view",
    strict: true,
  };
  const helpers = {
    importHelpers: true,
    module: "nodenext",
    moduleDetection: "legacy",
  };
  const script = "const n = 1;";
  const view = "const view = <a />;";
  const cases: [string, string, object, string[], number][] = [
    ["tsx", "export {};", automatic, [], 1],
    ["tsx", "export {};", { ...automatic, noCheck: true }, [], 1],
    ["js", script, { ...automatic, allowJs: true, checkJs: true }, [], 1],
    ["ts", script, automatic, [], 0],
    ["tsx", view, jsx, [], 1],
    ["tsx", view, jsx, ["--jsxImportSource", "null"], 0],
    ["ts", script, jsx, [], 0],
    ["ts", script, helpers, [], 0],
    ["ts", "export {};", helpers, [], 1],
    ["ts", "export {};", { ...helpers, noCheck: true }, [], 1],
    ["ts", script, { ...helpers, noCheck: true }, [], 0],
    ["ts", "export {};", helpers, ["--importHelpers", "null"], 0],
    ["ts", script, { ...helpers, isolatedModules: true }, [], 1],
    ["ts", script, { ...helpers, verbatimModuleSyntax: true }, [], 1],
    ["ts", script, helpers, ["--moduleDetection", "force"], 1],
    ["ts", script, helpers, ["--moduleDetection", "auto"], 1],
    ["d.ts", "export {};", helpers, [], 0],
    ["js", script, { ...helpers, allowJs: true }, [], 1],
  ];
  const counts: number[] = [];
  const listings: boolean[] = [];
  for (const [ext, text, compilerOptions, passthrough] of cases) {
    const file = `main.${ext}`;
    const root = TestProject.physicalPath(
      TestProject.createProject({
        "package.json": '{"type":"module"}',
        "tsconfig.json": JSON.stringify({ compilerOptions, files: [file] }),
        [file]: text,
      }),
    );
    const files = [path.join(root, file)];
    const tsconfig = path.join(root, "tsconfig.json");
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
      const rules = SourceImports.redirects(
        CompilerProjectSelection.read({ cwd: root, passthrough, tsconfig }),
      );
      const joining = new JoiningSourceScan();
      const change = { changed: files, complete: true } as const;
      listings.push(joining.joins(change, files, rules));
      assert.equal(joining.joins(change, files, rules), false, ext);
      topology.refresh(false);
      for (let i = 0; i < 2; ++i) {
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
    cases.map((row) => row[4]),
    "empty reports lost implicit imports",
  );
  assert.deepEqual(
    listings,
    cases.map((row) => row[4] === 1),
  );
}
