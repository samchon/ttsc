import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/**
 * Verifies an entry outside the project's `include` is restored from its own
 * stored build, without building or restoring the project it runs beside.
 *
 * Such an entry is compiled alone, through a config that inherits the project's
 * options. That build was never stored, so every run compiled it again after
 * building the whole project, whose output the run then discarded; after an
 * edit under `include`, every run compiled both.
 *
 * 1. Run a script outside `include` that imports a project source, twice: sources
 *    written just before a compile are not settled enough to record, so the
 *    second run stores what the first only built.
 * 2. Run it again: only the entry's own build is reused, and the project is not
 *    asked about at all.
 * 3. Edit the imported source and run it: the project is looked up but never
 *    built, and the entry is built alone.
 * 4. Bring the script into `include` and run it twice: the project builds and
 *    serves it, and the run after that no longer asks about the entry alone.
 *
 * @evidence contracts/testing.md#behavioral-verification Real ttsx runs with the cache explanation channel on; the printed values and each run's decisions per project show which builds were reused, looked up or produced.
 * @evidence contracts/testing.md#independent-expectations The scenario decides which inputs changed before each run, so which build may be reused, looked up or produced follows from it, not from the launcher's code.
 * @evidence contracts/testing.md#distinguishing-cases The old launcher reports the project in every run and records it after the edit; a launcher that kept serving the entry alone after it entered `include` keeps naming the entry-alone config.
 * @evidence contracts/testing.md#execution-ownership This named E2E entry owns six launcher runs over one TestProject fixture with prepared binaries.
 * @evidence contracts/e2e.md#necessary-boundary The decision depends on the installed compiler's own file selection, the runtime build store and the launcher's run lifecycle together.
 * @evidence contracts/e2e.md#shared-execution One project serves every run, so the store carries over between them as it does for a user.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Sources and config are rewritten before the run that observes them, and each run completes before the next starts.
 * @evidence contracts/e2e.md#preserved-coverage Execution output is asserted in every run alongside the decisions.
 */
export function test_ttsx_restores_an_entry_outside_include_without_its_project() {
  const config = (include: string[]): string =>
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "commonjs",
        strict: true,
        outDir: "lib",
        types: [],
      },
      include,
    });
  const library = (value: string): string =>
    `export const value: string = ${JSON.stringify(value)};\n`;
  const root = TestProject.createProject({
    "package.json": JSON.stringify({ name: "outside-entry", private: true }),
    "tsconfig.json": config(["src"]),
    "src/lib.ts": library("v1"),
    "scripts/run.ts": [
      `import { value } from "../src/lib";`,
      `console.log(value);`,
      ``,
    ].join("\n"),
  });
  // The project's own installed compiler, which the runtime build store
  // accepts; the harness's seeded binary has no package authority.
  fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
  fs.symlinkSync(
    fs.realpathSync.native(
      path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
    ),
    path.join(root, "node_modules", "typescript"),
    "junction",
  );
  const run = (expected: string): { project: string[]; alone: string[] } => {
    const result = TestProject.spawn(
      TestProject.TTSX_BIN,
      ["--cwd", root, "scripts/run.ts"],
      {
        cwd: root,
        env: {
          TTSC_EXPLAIN_CACHE: "1",
          TTSC_BINARY: undefined,
          TTSC_TSGO_BINARY: undefined,
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), expected);
    const decisions = String(result.stderr)
      .split(/\r?\n/)
      .filter((line) => line.startsWith("ttsx cache: "))
      .map(
        (line) =>
          JSON.parse(line.slice("ttsx cache: ".length)) as {
            outcome: string;
            project?: string;
          },
      );
    const named = (alone: boolean) =>
      decisions
        .filter(
          (decision) =>
            /[\\/]\.ttsx-entry\.[0-9a-f]+\.tsconfig\.json$/.test(
              decision.project ?? "",
            ) === alone,
        )
        .map((decision) => decision.outcome);
    return {
      project: named(false),
      alone: named(true),
    };
  };

  run("v1");
  run("v1");

  const warm = run("v1");
  assert.deepEqual(warm.project, [], "the project is not asked about");
  assert.ok(warm.alone.includes("reused"), "the entry's own build is reused");

  TestProject.writeFiles(root, { "src/lib.ts": library("v2") });
  const edited = run("v2");
  assert.ok(
    edited.project.every((outcome) => outcome === "miss"),
    `the project is only looked up: ${JSON.stringify(edited.project)}`,
  );
  assert.ok(edited.alone.length !== 0, "the entry is built alone");

  TestProject.writeFiles(root, {
    "tsconfig.json": config(["src", "scripts"]),
  });
  const included = run("v2");
  assert.ok(
    included.project.some((outcome) => outcome !== "miss"),
    "the project now builds the entry",
  );
  const after = run("v2");
  assert.deepEqual(after.alone, [], "the entry alone is no longer asked for");
}
