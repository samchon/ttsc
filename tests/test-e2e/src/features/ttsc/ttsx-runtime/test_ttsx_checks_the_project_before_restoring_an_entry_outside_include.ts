import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ProjectFixtures } from "../../../internal/ttsc/internal/ProjectFixtures";

/**
 * Verifies an entry outside the project's `include` is restored from its own
 * stored build only after the whole project passed its check, as an uncached
 * run checks it.
 *
 * Such an entry is compiled alone, through a config that inherits the project's
 * options, and that build is stored. A run that served it without the project
 * let a type error elsewhere in the project through: the cached run exited 0
 * where an uncached one stopped before the program.
 *
 * 1. Run a script outside `include` that imports a project source three times:
 *    sources written just before a compile are not settled enough to record, so
 *    the second run stores what the first only built, and the third reuses the
 *    project's stored build and the entry's.
 * 2. Add a type error to a project source the script never imports, and run it:
 *    the run stops before the program with the error.
 * 3. Remove the error and edit the imported source: both builds are produced
 *    again.
 * 4. Bring the script into `include` and run it: the project serves it, and the
 *    entry alone is not asked for.
 *
 * @evidence contracts/testing.md#behavioral-verification Real ttsx runs with the cache explanation channel on; the printed values, the exit status, the diagnostic and each run's decisions per project show what was checked, reused and produced.
 * @evidence contracts/testing.md#independent-expectations The scenario decides which inputs changed before each run, so which build may be reused or produced, and whether the run may start the program, follows from it, not from the launcher's code.
 * @evidence contracts/testing.md#distinguishing-cases A launcher that serves the entry alone without the project reports no project decision in the warm run and runs the program despite the type error; one that keeps asking for the entry alone after it entered `include` reports the entry-alone config.
 * @evidence contracts/testing.md#execution-ownership This named E2E entry owns six launcher runs over one TestProject fixture with prepared binaries.
 * @evidence contracts/e2e.md#necessary-boundary The decision depends on the installed compiler's own file selection and diagnostics, the runtime build store and the launcher's run lifecycle together.
 * @evidence contracts/e2e.md#shared-execution One project serves every run, so the store carries over between them as it does for a user.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Sources and config are rewritten before the run that observes them, and each run completes before the next starts.
 * @evidence contracts/e2e.md#preserved-coverage Execution output is asserted in every run alongside the decisions.
 */
export function test_ttsx_checks_the_project_before_restoring_an_entry_outside_include() {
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
  const other = `export const other: number = 1;\n`;
  const root = ProjectFixtures.create({
    "package.json": JSON.stringify({ name: "outside-entry", private: true }),
    "tsconfig.json": config(["src"]),
    "src/lib.ts": library("v1"),
    "src/other.ts": other,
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
  const spawn = () =>
    TestProject.spawn(TestProject.TTSX_BIN, ["--cwd", root, "scripts/run.ts"], {
      cwd: root,
      env: {
        TTSC_EXPLAIN_CACHE: "1",
        TTSC_BINARY: undefined,
        TTSC_TSGO_BINARY: undefined,
      },
    });
  const run = (expected: string): { project: string[]; alone: string[] } => {
    const result = spawn();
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
  assert.deepEqual(warm.project, ["reused"], "the project is checked");
  assert.deepEqual(warm.alone, ["reused"], "the entry's own build is reused");

  TestProject.writeFiles(root, {
    "src/other.ts": `export const other: number = "one";\n`,
  });
  const failed = spawn();
  assert.notEqual(failed.status, 0, "a type error stops the run");
  assert.equal(failed.stdout.trim(), "", "the program never starts");
  assert.match(String(failed.stderr), /TS2322/);

  TestProject.writeFiles(root, {
    "src/other.ts": other,
    "src/lib.ts": library("v2"),
  });
  const edited = run("v2");
  for (const [name, outcomes] of [
    ["project", edited.project],
    ["entry", edited.alone],
  ] as const)
    assert.ok(
      outcomes.length !== 0 && !outcomes.includes("reused"),
      `the ${name} is produced again: ${JSON.stringify(outcomes)}`,
    );

  TestProject.writeFiles(root, {
    "tsconfig.json": config(["src", "scripts"]),
  });
  const included = run("v2");
  assert.ok(included.project.length !== 0, "the project now builds the entry");
  assert.deepEqual(included.alone, [], "the entry alone is not asked for");
}
