import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runBuild } from "../../../../../packages/ttsc/src/compiler/internal/build/runBuild";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import type { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a project without plugins emits the sources of its workspace
 * packages through the transforms those packages declare, and through nothing
 * else.
 *
 * The compiler alone would write such a package untransformed. A compiler run
 * after the transform host would replace the transformed outputs with those.
 *
 * 1. Build with a package that declares a transform: the files are listed, and its
 *    host emits all of them. Its end is the build's end.
 * 2. Build with a package that declares none: the compiler emits.
 *
 * @evidence contracts/testing.md#behavioral-verification The production build runs whole over a real workspace; the plugin load and the programs are supplied and record each request.
 * @evidence contracts/testing.md#independent-expectations The fixture's folders decide who owns each source, and the authored status of the host is the expected one.
 * @evidence contracts/testing.md#distinguishing-cases A host that passes, one that fails, and a package whose chain is empty differ only in the authored load or status.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned workspace; no program starts.
 */
export function test_plain_project_emits_its_packages_through_their_transforms(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-packages-"));
  const at = (...parts: string[]): string => path.join(root, ...parts);
  TestProject.writeFiles(root, {
    "hosts/chain": "",
    "hosts/tsc": "",
    "package.json": "{}",
    "packages/engine/package.json": "{}",
    "packages/engine/src/index.ts": "export {};",
    "packages/engine/tsconfig.json": "{}",
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "src/index.ts": "export {};",
    "tsconfig.json": "{}",
  });
  const entry = at("src", "index.ts");
  const engine = at("packages", "engine", "src", "index.ts");
  const config = at("packages", "engine", "tsconfig.json");
  const chain: Omit<ITtscLoadedNativePlugin, "binary"> = {
    capabilities: { fileTransformProjects: true },
    config: { transform: "chain" },
    kind: "linked",
    name: "chain",
    source: at("chain"),
    stage: "transform",
  };
  const ledger = new TestFailureLedger();
  for (const [name, plugins, status, programs] of [
    ["a transform", [chain], 0, ["tsc lists", "chain build"]],
    ["a failing transform", [chain], 3, ["tsc lists", "chain build"]],
    ["no transform", [], 0, ["tsc lists", "tsc emits"]],
  ] as const)
    ledger.row(`a package with ${name}`, () => {
      const log: string[] = [];
      const loads: (string | undefined)[] = [];
      let owners: unknown;
      const result = runBuild({
        binary: at("hosts", "tsc"),
        cwd: root,
        edges: {
          node: () => process.execPath,
          plugins: function* (request) {
            loads.push(request.tsconfig);
            return {
              descriptorReadsDeclared: true,
              discoveryInputsComplete: true,
              hostInputHashes: {},
              hostInputRealpaths: {},
              hostInputs: [],
              project: readProjectConfig({ tsconfig: request.tsconfig }),
              workspace: {
                environment: () => undefined,
                link: () => at("hosts", "chain"),
                plugins,
              },
            } as unknown as ReturnType<typeof loadProjectPlugins>;
          },
          spawn: (binary, args, spawned) => {
            const lists = args.includes("--listFilesOnly");
            const compiles = path.basename(binary) === "tsc";
            log.push(
              `${path.basename(binary)} ${compiles ? (lists ? "lists" : "emits") : args[0]}`,
            );
            if (!compiles) {
              const plan = JSON.parse(
                fs.readFileSync(
                  spawned!.env!.TTSC_LINKED_TRANSFORM_PROJECTS!,
                  "utf8",
                ),
              ) as {
                projects: { sources: string[]; tsconfig: string }[];
                unowned: string[];
              };
              owners = {
                [at("tsconfig.json")]: plan.unowned,
                ...Object.fromEntries(
                  plan.projects
                    .slice(1)
                    .map(({ sources, tsconfig }) => [tsconfig, sources]),
                ),
              };
            }
            return {
              output: [],
              pid: 7,
              signal: null,
              status: compiles ? 0 : status,
              stderr: "",
              stdout: lists ? `${entry}\n${engine}\n` : "",
            };
          },
        },
        emit: true,
        quiet: true,
        tsconfig: at("tsconfig.json"),
      });
      assert.deepEqual(log, programs);
      assert.deepEqual(loads, [config]);
      assert.equal(result.status, status);
      assert.deepEqual(
        owners,
        plugins.length === 0
          ? undefined
          : { [at("tsconfig.json")]: [entry], [config]: [engine] },
      );
    });
  ledger.throwIfFailed("a workspace package was emitted by the wrong program");
}
