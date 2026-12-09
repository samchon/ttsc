import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runExternalEmitProvenance } from "../../../../../packages/ttsc/src/compiler/internal/build/runExternalEmitProvenance";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a provenance run reports the Program it listed only when asked.
 *
 * A reporting producer lists its Program's sources in its own emitting run, so
 * a watch owner that asks reads them as membership instead of listing the
 * project again; every other caller's result stays as it was.
 *
 * 1. Run a reporting producer that lists an entry and its import, asking and not
 *    asking for the Program's files.
 * 2. Run it under `explainFiles`, whose explanation replaces that list, and run an
 *    observed host that lists nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification Executes the production adapter with a supplied emitting run and read-only probes over real fixture files; the result's programFiles is the observed outcome.
 * @evidence contracts/testing.md#independent-expectations The emitting run's literal source lines define the Program; the request flag, the shown explainFiles setting and the write mode decide whether a report is expected.
 * @evidence contracts/testing.md#distinguishing-cases Asked versus not asked, a listed versus an explained Program and a reporting producer versus an observed host separate the report from its absence while the listed Program stays the same.
 * @evidence contracts/testing.md#execution-ownership One source unit calls the adapter with supplied process operations; TestProject owns the temporary files and no compiler or host is launched.
 */
export function test_external_emit_provenance_reports_its_program_files_when_asked(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-provenance-program-"),
  );
  fs.mkdirSync(path.join(root, "src"));
  fs.mkdirSync(path.join(root, "dist"));
  const binary = path.join(root, "supplied-probe.mjs");
  const config = path.join(root, "tsconfig.json");
  const source = path.join(root, "src", "main.ts");
  const imported = path.join(root, "src", "imported.ts");
  const output = path.join(root, "dist", "main.js");
  fs.writeFileSync(binary, "// supplied probe identity; never executed\n");
  fs.writeFileSync(config, "{}");
  fs.writeFileSync(source, 'export * from "./imported";\n');
  fs.writeFileSync(imported, "export const value = 1;\n");
  const run = (options: {
    explainFiles?: boolean;
    reportProgramFiles?: boolean;
    writes?: "observed";
  }) =>
    runExternalEmitProvenance({
      args: ["-p", config],
      binary,
      cwd: root,
      env: {},
      reportProgramFiles: options.reportProgramFiles,
      runProbe: (_binary, args) => ({
        error: undefined,
        signal: null,
        status: 0,
        stderr: "",
        stdout: args.includes("--showConfig")
          ? JSON.stringify({
              compilerOptions: {
                outDir: "dist",
                rootDir: "src",
                ...(options.explainFiles ? { explainFiles: true } : {}),
              },
              files: ["./src/main.ts"],
            })
          : `${source}\n${imported}\n`,
      }),
      run: () => {
        fs.writeFileSync(output, "export {};\n");
        return {
          completedNormally: true,
          result: {
            diagnostics: [],
            status: 0,
            stderr: "",
            stdout:
              options.writes === "observed"
                ? "host output\n"
                : `${source}\n${imported}\nTSFILE: ${output}\n`,
          },
        };
      },
      ...(options.writes === undefined ? {} : { writes: options.writes }),
    });

  // 1. Asked, the listed Program is the report.
  assert.deepEqual(run({ reportProgramFiles: true }).programFiles, [
    source,
    imported,
  ]);
  assert.equal(run({}).programFiles, undefined);

  // 2. An explanation or a host that lists nothing reports no Program.
  assert.equal(
    run({ explainFiles: true, reportProgramFiles: true }).programFiles,
    undefined,
  );
  assert.equal(
    run({ reportProgramFiles: true, writes: "observed" }).programFiles,
    undefined,
  );
}
