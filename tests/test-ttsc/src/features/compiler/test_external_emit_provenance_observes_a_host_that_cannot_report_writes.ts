import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runExternalEmitProvenance } from "../../../../../packages/ttsc/src/compiler/internal/build/runExternalEmitProvenance";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a compiler host unable to report its writes, a plugin library's
 * own executable such as typia's, still yields emit provenance.
 *
 * A provenance-requiring build used to reject such a host outright ("does not
 * support required emit provenance"), which broke every ttsx run over it. The
 * observed mode runs the host unchanged and attributes the predicted outputs
 * whose metadata moved across the run.
 *
 * 1. Run an observed host that writes one predicted output and leaves another,
 *    already present, untouched.
 * 2. Assert the written output belongs to its source, the untouched one is not
 *    claimed, and the host ran once with its original argv and status.
 * 3. Ask a reporting producer, an observed host and a producer under
 *    `explainFiles` for the Program: only the first lists it, and names it only
 *    when asked.
 * 4. Assert a layout the probes cannot cover leaves ownership unknown while the
 *    host still runs once.
 *
 * @evidence contracts/testing.md#behavioral-verification Executes the exact authored provenance adapter and its private declarations with real source, config and output files; the supplied read-only probe responses stand in for tsgo while the fixture writer stands in for the foreign host.
 * @evidence contracts/testing.md#independent-expectations Literal rootDir/outDir layout predicts each output; which file the fixture writer touched sets the expected ownership, and status 7 and stderr are preserved independently.
 * @evidence contracts/testing.md#distinguishing-cases Observed and reported JavaScript and JSON project marker writes, an unrelated JSON asset, an untouched existing output, an unsupported outFile layout, and a listed Program against one nobody asked for, one explained and one not reported remain distinct.
 * @evidence contracts/testing.md#execution-ownership The source unit calls the production adapter with supplied probe and writer operations. Real path identity and file observations drive ownership.
 */
export function test_external_emit_provenance_observes_a_host_that_cannot_report_writes(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-provenance-observed-host-"),
  );
  fs.mkdirSync(path.join(root, "src"));
  fs.mkdirSync(path.join(root, "dist"));
  const binary = path.join(root, "supplied-probe.mjs");
  const config = path.join(root, "tsconfig.json");
  fs.writeFileSync(binary, "// fixture operation identity; never executed\n");
  fs.writeFileSync(config, "{}");
  const written = path.join(root, "src", "written.ts");
  const untouched = path.join(root, "src", "untouched.ts");
  fs.writeFileSync(written, "export const written = 1;\n");
  fs.writeFileSync(untouched, "export const untouched = 2;\n");
  const writtenOutput = path.join(root, "dist", "written.js");
  const untouchedOutput = path.join(root, "dist", "untouched.js");
  const markerName =
    process.platform === "win32" ? "package.JSON" : "package.json";
  const marker = path.join(root, "src", markerName);
  const unmarked = path.join(root, "src", "settings.json");
  const markerOutput = path.join(root, "dist", markerName);
  const unmarkedOutput = path.join(root, "dist", "settings.json");
  fs.writeFileSync(marker, '{"name":"example"}');
  fs.writeFileSync(unmarked, '{"unmarked":true}');
  fs.writeFileSync(untouchedOutput, "// emitted by an earlier build\n");

  const observe = (
    shown: { compilerOptions: Record<string, unknown> },
    writes: "observed" | "reported" = "observed",
    reportProgramFiles?: boolean,
  ) => {
    const args = ["-p", config];
    const runs: (readonly string[])[] = [];
    const result = runExternalEmitProvenance({
      runProbe: (_binary: string, probeArgs: readonly string[]) => ({
        status: 0,
        signal: null,
        stdout: probeArgs.includes("--showConfig")
          ? JSON.stringify(shown)
          : [written, untouched, marker, unmarked].join("\n") + "\n",
        stderr: "",
      }),

      args,
      binary,
      cwd: root,
      env: {},
      reportProgramFiles,
      run: (actual) => {
        runs.push([...actual]);
        fs.writeFileSync(writtenOutput, "// foreign host output\n");
        fs.writeFileSync(markerOutput, '{ "name": "example" }\n');
        fs.writeFileSync(unmarkedOutput, '{ "unmarked": true }\n');
        return {
          completedNormally: true,
          result: {
            status: 7,
            diagnostics: [],
            stdout:
              writes === "observed"
                ? "host output without a write report\n"
                : [
                    ...[writtenOutput, markerOutput, unmarkedOutput].map(
                      (file) => `TSFILE: ${file}`,
                    ),
                    written,
                    untouched,
                    marker,
                    unmarked,
                    "",
                  ].join("\n"),
            stderr: "fixture diagnostic preserved",
          },
        };
      },
      writes,
    });
    // An explanation would stand where the lists do, so none are asked for.
    assert.deepEqual(runs, [
      writes === "observed" || shown.compilerOptions.explainFiles === true
        ? args
        : [...args, "--listFiles", "true", "--listEmittedFiles", "true"],
    ]);
    assert.equal(result.status, 7);
    assert.equal(result.stderr, "fixture diagnostic preserved");
    if (writes === "observed")
      assert.equal(result.stdout, "host output without a write report\n");
    return result;
  };

  const layout = { rootDir: "src", outDir: "dist" };
  for (const mode of ["observed", "reported"] as const) {
    const result = observe({ compilerOptions: layout }, mode);
    assert.equal(result.programFiles, undefined, `${mode}: nobody asked`);
    assert.deepEqual(
      { ...result.emittedSources },
      {
        [writtenOutput]: [fs.realpathSync.native(written)],
        [markerOutput]: [fs.realpathSync.native(marker)],
      },
    );
    assert.equal(result.emittedSourceProofFailures, undefined);
  }

  // Asked, only a producer that lists its own sources names its Program.
  assert.deepEqual(
    observe({ compilerOptions: layout }, "reported", true).programFiles,
    [written, untouched, marker, unmarked],
  );
  assert.equal(
    observe({ compilerOptions: layout }, "observed", true).programFiles,
    undefined,
    "an observed host lists nothing",
  );
  assert.equal(
    observe(
      { compilerOptions: { ...layout, explainFiles: true } },
      "reported",
      true,
    ).programFiles,
    undefined,
    "an explanation takes the place of the list",
  );

  fs.rmSync(writtenOutput);
  const unsupported = observe({
    compilerOptions: { outFile: "dist/bundle.js" },
  });
  assert.equal(
    unsupported.emittedSources,
    undefined,
    "an unsupported layout leaves ownership unknown",
  );
}
