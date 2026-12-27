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
 * Verifies a new selection rechecks the same silent imports (#3542).
 *
 * 1. List the exported declaration and change only export map precedence.
 * 2. Reset the option and repeat with the legacy candidate listed instead.
 * 3. Exercise paths, moduleSuffixes and rootDirs one at a time.
 *
 * @evidence contracts/testing.md#behavioral-verification A warm topology and a joining scan read each revised selection against the same members. The lookup callback counts new questions after empty reports.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go's loadModuleFromSpecificNodeModulesDirectory skips exports when disabled. A reset restores exports. Each mapping option independently invalidates an ordinary candidate proof.
 * @evidence contracts/testing.md#distinguishing-cases Both root and subpath invert the selected member. Repeated reports and the reverse transition distinguish a new question from stale or unconditional probing.
 * @evidence contracts/testing.md#execution-ownership The exported unit owns temporary files, recorded subscriptions and in-process answers.
 */
export async function test_watch_topology_switches_export_lookup(): Promise<void> {
  const disabled = { resolvePackageJsonExports: false };
  const reset = "--resolvePackageJsonExports null";
  const cases: [string, string, object, number[]][] = [
    ["dep", "node_modules/dep/api.d.ts", disabled, [0, 1, 1]],
    ["dep/sub", "node_modules/dep/api.d.ts", disabled, [0, 1, 1]],
    ["dep", "node_modules/dep/root.d.ts", disabled, [1, 1, 2]],
    ["dep/sub", "node_modules/dep/sub.d.ts", disabled, [1, 1, 2]],
    ["node:fs", "own.ts", { paths: { "node:*": ["./*.ts"] } }, [0, 1, 1]],
    ["./own", "own.ts", { moduleSuffixes: [".native", ""] }, [0, 1, 1]],
    ["./own", "own.ts", { rootDirs: [".", "gen"] }, [0, 1, 1]],
  ];
  for (const [name, member, override, expected] of cases) {
    const root = TestProject.physicalPath(
      TestProject.createProject({
        "tsconfig.json": "{}",
        "flags.rsp": "",
        "main.ts": `import "${name}";`,
        "own.ts": "export {};",
        "own.native.ts": "export {};",
        "gen/own.ts": "export {};",
        "fs.ts": "export {};",
        "node_modules/dep/package.json": JSON.stringify({
          exports: { ".": "./api.d.ts", "./sub": "./api.d.ts" },
          types: "./root.d.ts",
        }),
        "node_modules/dep/api.d.ts": "export {};",
        "node_modules/dep/root.d.ts": "export {};",
        "node_modules/dep/sub.d.ts": "export {};",
      }),
    );
    const files = [path.join(root, "main.ts"), path.join(root, member)];
    const passthrough = ["@flags.rsp"];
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
      const counts: number[] = [];
      const joining = new JoiningSourceScan();
      const change = { changed: [files[0]!], complete: true } as const;
      const decisions: boolean[] = [];
      for (const step of [0, 1, 2]) {
        const restore = step === 2 && override === disabled;
        fs.writeFileSync(path.join(root, "flags.rsp"), restore ? reset : "");
        const compilerOptions = step === 1 || restore ? override : {};
        fs.writeFileSync(
          tsconfig,
          JSON.stringify({ compilerOptions, files: ["main.ts"] }),
        );
        topology.refresh(false);
        const rules = SourceImports.redirects(
          CompilerProjectSelection.read({ cwd: root, passthrough, tsconfig }),
        );
        decisions.push(joining.joins(change, files, rules));
        assert.equal(joining.joins(change, files, rules), false, name);
        for (let i = 0; i < 2; ++i) {
          topology.followUnresolvedImports("");
          await topology.whenIdle();
        }
        counts.push(asked);
      }
      assert.deepEqual(
        counts,
        expected,
        "the warm watch kept an answer from a different selection",
      );
      assert.deepEqual(
        decisions,
        expected.map((count, i) => count !== (expected[i - 1] ?? 0)),
        name,
      );
    } finally {
      topology.close();
    }
  }
}
