import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { prepareExecution } from "../../../../../packages/ttsc/src/launcher/internal/prepareExecution";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a runtime project build selects the files its config selects, though
 * it moves the outputs out of the project.
 *
 * A config without an `exclude` leaves out its `outDir` and `declarationDir`.
 * The compiler computes that default from the output directories in effect, and
 * a runtime build overrides `outDir` with its private directory, so the
 * project's own `dist` entered the Program: a stale declaration there failed
 * the check, and every write to `dist` by the user's own build moved an input
 * of the runtime build, so each later run compiled again.
 *
 * 1. Lay out a project whose config declares `outDir` and `declarationDir` and no
 *    `exclude`, with a broken declaration and a script in each output
 *    directory.
 * 2. Prepare an entry: the build checks the project without the output directories
 *    and stores the build.
 * 3. Write into both output directories, as the project's own build would, and
 *    prepare again: the stored build is restored.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual prepareExecution with the project's installed TypeScript-Go, advances its publications as the launcher does, and observes the second preparation restore instead of compile.
 * @evidence contracts/testing.md#independent-expectations The output directories hold a declaration that cannot type-check, so a build that reads them fails; a restore leaves no publication to advance.
 * @evidence contracts/testing.md#distinguishing-cases Both output directories are covered, and writes into each separate a listing that skips them from one that records them.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary project and runtime cache, links the workspace compiler into the project as an installation does, and removes each run directory it claims.
 */
export async function test_runtime_project_build_keeps_the_default_exclude_of_its_config(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsx-default-exclude-"),
  );
  const write = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  write("package.json", '{"name":"default-exclude","private":true}');
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        module: "commonjs",
        strict: true,
        types: [],
        allowJs: true,
        declaration: true,
        rootDir: "src",
        outDir: "dist",
        declarationDir: "types",
      },
    }),
  );
  write("src/main.ts", "export const value: number = 1;\n");
  for (const directory of ["dist", "types"]) {
    write(`${directory}/stale.d.ts`, "declare const broken: number = 1;\n");
    write(`${directory}/stale.js`, "exports.stale = 1;\n");
  }
  fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
  fs.symlinkSync(
    fs.realpathSync.native(
      path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
    ),
    path.join(root, "node_modules", "typescript"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const cacheDir = path.join(root, "node_modules", ".cache", "ttsc");
  const prepare = (): RuntimeBuildCache.Publication[] => {
    const prepared = prepareExecution(path.join(root, "src", "main.ts"), {
      cwd: root,
      cacheDir,
    });
    try {
      return [...prepared.publications];
    } finally {
      for (const publication of prepared.publications) publication.park();
      fs.rmSync(prepared.cleanupDir, { recursive: true, force: true });
    }
  };

  // 2. The check leaves the output directories out and stores the build.
  const stored = prepareExecution(path.join(root, "src", "main.ts"), {
    cwd: root,
    cacheDir,
  });
  try {
    assert.equal(stored.publications.length, 1, "the project build is fresh");
    for (const publication of stored.publications)
      for (;;) {
        const progress = publication.step();
        if (progress === true) break;
        if (progress !== false) await progress;
      }
  } finally {
    fs.rmSync(stored.cleanupDir, { recursive: true, force: true });
  }

  // 3. The project's own build writes its outputs; the stored build holds.
  for (const directory of ["dist", "types"]) {
    write(`${directory}/main.js`, "exports.value = 1;\n");
    write(`${directory}/main.d.ts`, "export declare const value: number;\n");
  }
  assert.deepEqual(prepare(), [], "the stored build is restored");
}
