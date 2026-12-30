import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { notifyFailedGenerationInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyFailedGenerationInputs";
import { notifyWatchInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyWatchInputs";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a healthy and a failed delivery name every input under the spelling
 * the host delivered, and that a failure proves only the configs it just read.
 *
 * The host compares the names with its own files. A failed compile proved no
 * source, so a proof attached to one would hide the edit that repairs it.
 *
 * 1. Deliver a project that is configured through a link, by the link and by its
 *    real path.
 * 2. Fail each delivery with and without a config that only chose the project.
 * 3. Assert the names, the proof of each config, and one read for each config.
 *
 * @evidence contracts/testing.md#behavioral-verification notifyWatchInputs and notifyFailedGenerationInputs deliver to a recording host.
 * @evidence contracts/testing.md#independent-expectations Every name is a literal below the delivered spelling, and Node hashes the configs apart from the product.
 * @evidence contracts/testing.md#distinguishing-cases The link against the real path, a healthy against a failed delivery, a source against a config, and one config named twice.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project and a link to it. No compiler and no watcher runs.
 */
export function test_a_failed_delivery_names_inputs_as_its_host_does(): void {
  const parent = TestProject.physicalPath(TestProject.tmpdir("ttsc-failed-"));
  const physical = path.join(parent, "project");
  const linked = path.join(parent, "linked");
  TestProject.writeFiles(physical, {
    "package.json": "{}",
    "plugin.cjs": "",
    "src/main.ts": "export const value = 1;\n",
    "src/types.d.ts": "export declare const typed: number;\n",
    "tsconfig.json": '{"include":["src"]}',
    "tsconfig.routing.json": '{"references":[{"path":"./tsconfig.json"}]}\n',
  });
  fs.symlinkSync(
    physical,
    linked,
    process.platform === "win32" ? "junction" : "dir",
  );
  const hash = (name: string): string =>
    createHash("sha256")
      .update(fs.readFileSync(path.join(physical, name)))
      .digest("hex");
  const tsconfig = path.join(linked, "tsconfig.json");
  const routing = path.join(linked, "tsconfig.routing.json");
  const result: ITtscCompilerTransformation.ISuccess = {
    type: "success",
    typescript: { "src/main.ts": "export const value = 1;\n" },
    hostInputs: ["package.json", "plugin.cjs", "tsconfig.json"],
    dependencies: { "src/main.ts": ["src/types.d.ts"] },
  };
  const cached = {
    authority: GenerationAuthority.INCOMPLETE,
    projectRoot: linked,
    tsconfig,
    result,
    membershipPolicy: readProjectMembershipPolicy(tsconfig),
    inputHashes: Object.fromEntries(
      ["src/main.ts", "src/types.d.ts", "tsconfig.json"].map((name) => [
        name,
        hash(name),
      ]),
    ),
  };
  const ledger = new TestFailureLedger();
  for (const [name, spelling] of [
    ["the link", linked],
    ["the real path", physical],
  ] as const) {
    const under = (names: readonly string[]): string[] =>
      names.map((relative) => path.join(spelling, relative)).sort();
    const delivered = path.join(spelling, "src", "main.ts");
    ledger.row(`a healthy delivery by ${name}`, () => {
      const watched: string[] = [];
      notifyWatchInputs(
        { addWatchFile: (input) => void watched.push(input) },
        cached,
        delivered,
        {
          consulted: [],
          filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
          tsconfig,
        },
      );
      assert.deepEqual(
        watched.sort(),
        under([
          "package.json",
          "plugin.cjs",
          "src/types.d.ts",
          "tsconfig.json",
        ]),
      );
    });
    for (const consulted of [[], [routing, tsconfig]])
      ledger.row(
        `a failed delivery by ${name}, ${consulted.length} consulted`,
        () => {
          const configs = [
            "tsconfig.json",
            ...(consulted.length === 0 ? [] : ["tsconfig.routing.json"]),
          ];
          const batches: { failed: unknown; inputs: TtscWatchInput[] }[] = [];
          let reads = 0;
          notifyFailedGenerationInputs(
            {
              addWatchFiles: (inputs, failed) =>
                void batches.push({ failed, inputs: [...inputs] }),
            },
            cached,
            delivered,
            {
              consulted,
              tsconfig,
              filesystem: {
                ...DEFAULT_FILESYSTEM_OPERATIONS,
                readFile: (location: string) => {
                  if (location === tsconfig || location === routing) ++reads;
                  return DEFAULT_FILESYSTEM_OPERATIONS.readFile(location);
                },
              },
            },
          );
          assert.equal(batches.length, 1, "one batch for each delivery");
          const [{ failed, inputs }] = batches as [(typeof batches)[number]];
          assert.equal(failed, true);
          assert.equal(reads, configs.length, "each config is read once");
          assert.deepEqual(
            inputs.map((input) => input.file).sort(),
            under(["src/main.ts", "src/types.d.ts", ...configs]),
          );
          const evidenceOf = (relative: string) =>
            inputs.find((input) => input.file === path.join(spelling, relative))
              ?.evidence;
          for (const source of ["src/main.ts", "src/types.d.ts"])
            assert.equal(
              evidenceOf(source),
              undefined,
              `${source} is unproven`,
            );
          for (const config of configs) {
            const evidence = evidenceOf(config);
            assert.ok(evidence, `${config} is proven`);
            assert.equal(evidence.missing, false);
            assert.deepEqual(evidence.state, {
              codec: "host",
              hash: hash(config),
            });
            assert.equal(
              fs.realpathSync.native(evidence.identity),
              path.join(physical, config),
            );
          }
        },
      );
  }
  ledger.throwIfFailed("the names of delivered inputs");
}
