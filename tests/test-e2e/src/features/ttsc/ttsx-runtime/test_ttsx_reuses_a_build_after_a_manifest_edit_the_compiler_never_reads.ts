import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ProjectFixtures } from "../../../internal/ttsc/internal/ProjectFixtures";

/**
 * Verifies ttsx reuses a stored build after an edit to a `package.json` member
 * the compiler never reads, and builds again after an edit to one it reads.
 *
 * Every manifest the compiler read was proven by its whole text, so editing the
 * project's `scripts` rebuilt the whole project on the next run (11.5 s for
 * 6000 modules).
 *
 * 1. Run the project twice: sources written just before a compile are not settled
 *    enough to record, so the second run stores what the first only built. A
 *    third run reuses it.
 * 2. Edit the manifest's `scripts` and `description` and run: the stored build is
 *    reused.
 * 3. Edit the manifest's `version` and run: the stored build is not reused.
 *
 * @evidence contracts/testing.md#behavioral-verification Real ttsx runs with the cache explanation channel on; the printed value and each run's decision show whether the stored build was reused.
 * @evidence contracts/testing.md#independent-expectations Which members matter follows the pinned compiler's manifest fields: `scripts` and `description` are not among them, `version` is.
 * @evidence contracts/testing.md#distinguishing-cases The old launcher misses after the `scripts` edit; a launcher that ignored manifests entirely reuses after the `version` edit.
 * @evidence contracts/testing.md#execution-ownership This named E2E entry owns five launcher runs over one TestProject fixture with prepared binaries.
 * @evidence contracts/e2e.md#necessary-boundary The decision depends on the installed compiler's own trace, the record the launcher stores and the replay a later launcher runs, together.
 * @evidence contracts/e2e.md#shared-execution One project serves every run, so the store carries over between them as it does for a user.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The manifest is rewritten before the run that observes it, and each run completes before the next starts.
 * @evidence contracts/e2e.md#preserved-coverage Execution output is asserted in every run alongside the decision.
 */
export function test_ttsx_reuses_a_build_after_a_manifest_edit_the_compiler_never_reads() {
  const manifest = (change: Record<string, unknown>): string =>
    JSON.stringify(
      {
        name: "manifest-edit",
        version: "1.0.0",
        private: true,
        scripts: { start: "ttsx src/main.ts" },
        ...change,
      },
      null,
      2,
    );
  const root = ProjectFixtures.create({
    "package.json": manifest({}),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "commonjs",
        strict: true,
        outDir: "lib",
        types: [],
      },
      include: ["src"],
    }),
    "src/lib.ts": `export const value: string = "v1";\n`,
    "src/main.ts": `import { value } from "./lib";\nconsole.log(value);\n`,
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
  const run = (): string[] => {
    const result = TestProject.spawn(
      TestProject.TTSX_BIN,
      ["--cwd", root, "src/main.ts"],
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
    assert.equal(result.stdout.trim(), "v1");
    return String(result.stderr)
      .split(/\r?\n/)
      .filter((line) => line.startsWith("ttsx cache: "))
      .map(
        (line) =>
          (
            JSON.parse(line.slice("ttsx cache: ".length)) as {
              outcome: string;
            }
          ).outcome,
      );
  };

  run();
  run();
  assert.deepEqual(run(), ["reused"], "the settled build is reused");

  TestProject.writeFiles(root, {
    "package.json": manifest({
      description: "edited",
      scripts: { start: "node lib/main.js" },
    }),
  });
  assert.deepEqual(
    run(),
    ["reused"],
    "an edit the compiler never reads keeps the build",
  );

  TestProject.writeFiles(root, {
    "package.json": manifest({ version: "2.0.0" }),
  });
  const read = run();
  assert.ok(
    !read.includes("reused"),
    `an edit the compiler reads builds again: ${JSON.stringify(read)}`,
  );
}
