import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runExternalEmitProvenance } from "../../../../../packages/ttsc/src/compiler/internal/build/runExternalEmitProvenance";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an emit names the files of its Program only from a list that the
 * producer printed, because a watch reads the answer as membership.
 *
 * 1. Run a producer that prints its list, unasked and asked.
 * 2. Ask an observed host, which prints no list, and a producer under
 *    `explainFiles`, whose explanation takes the place of the list.
 *
 * @evidence contracts/testing.md#behavioral-verification The production adapter runs the supplied emit, and its answer and the arguments of the emit are compared.
 * @evidence contracts/testing.md#independent-expectations The files are the two of the fixture, in the order in which the supplied producer prints them.
 * @evidence contracts/testing.md#distinguishing-cases The same list stands in the output of every reporting producer, so only the request and the explanation tell the answers apart.
 * @evidence contracts/testing.md#execution-ownership The emit and its probes are supplied functions over one test-owned folder; no program is started.
 */
export function test_only_a_listing_producer_names_its_program_files(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-provenance-listing-"),
  );
  TestProject.writeFiles(root, {
    "dist/.keep": "",
    "probe.mjs": "// never run\n",
    "src/first.ts": "export const first = 1;\n",
    "src/second.ts": "export const second = 2;\n",
    "tsconfig.json": "{}",
  });
  const args = ["-p", path.join(root, "tsconfig.json")];
  const files = ["first.ts", "second.ts"].map((name) =>
    path.join(root, "src", name),
  );

  const ledger = new TestFailureLedger();
  for (const [name, writes, explained, asked, expected] of [
    ["nobody asked", "reported", false, undefined, undefined],
    ["a listing producer", "reported", false, true, files],
    ["an observed host", "observed", false, true, undefined],
    ["an explaining producer", "reported", true, true, undefined],
  ] as const)
    ledger.row(name, () => {
      const compilerOptions = {
        explainFiles: explained,
        outDir: "dist",
        rootDir: "src",
      };
      const runs: (readonly string[])[] = [];
      const { programFiles } = runExternalEmitProvenance({
        args,
        binary: path.join(root, "probe.mjs"),
        cwd: root,
        env: {},
        reportProgramFiles: asked,
        run: (actual) => {
          runs.push([...actual]);
          return {
            completedNormally: true,
            result: {
              diagnostics: [],
              status: 0,
              stderr: "",
              stdout: `${files.join("\n")}\n`,
            },
          };
        },
        runProbe: (_binary, probed) => ({
          signal: null,
          status: 0,
          stderr: "",
          stdout: probed.includes("--showConfig")
            ? JSON.stringify({ compilerOptions })
            : `${files.join("\n")}\n`,
        }),
        writes,
      });
      assert.deepEqual(programFiles, expected);
      // An explanation would stand where the lists do, so none are asked for.
      assert.deepEqual(runs, [
        writes === "observed" || explained
          ? args
          : [...args, "--listFiles", "true", "--listEmittedFiles", "true"],
      ]);
    });
  ledger.throwIfFailed("files of an emitted Program");
}
