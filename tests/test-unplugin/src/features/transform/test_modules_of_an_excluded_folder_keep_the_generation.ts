import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { beginTtscTransformBuild } from "../../../../../packages/unplugin/src/core/transform/cache/beginTtscTransformBuild";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies a module in a folder that the config excludes compiles nothing and
 * shares the pass's proof, while a file that `files` lists stays a member.
 *
 * The program never holds such a module, so its delivery depends on the program
 * alone. Judged by `include` only, it looked like a member without an output:
 * each one replaced the generation and compiled the whole project again.
 *
 * 1. Exclude a folder by `exclude` and by `outDir`, compile a pass by a program
 *    module, and deliver two modules of the folder without a compile or a
 *    walk.
 * 2. Open the next pass by an excluded module: it walks the project once for the
 *    modules after it.
 * 3. List a file of the excluded folder in `files`, let the compiler return no
 *    output for it, and see the compiler asked again.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc runs whole over a real project and cache. The supplied compiler records each request, and the directory listing that the cache reads through counts the walks.
 * @evidence contracts/testing.md#independent-expectations TypeScript leaves an excluded file out of the root files and takes each `files` entry as it is. No source imports the folder, so its modules can change nothing and need no compile.
 * @evidence contracts/testing.md#distinguishing-cases The two ways to exclude a folder stand beside a listed file of the same folder. A pass opened by a program module contrasts with one opened by an excluded module.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. Each row owns a temporary project, no process or watch starts, and a supplied notice takes the reports of missing outputs.
 */
export async function test_modules_of_an_excluded_folder_keep_the_generation(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const [name, config] of [
    ["a folder in `exclude`", { exclude: ["extra"] }],
    ["the output folder", { compilerOptions: { outDir: "extra" } }],
  ] as const)
    await ledger.rowAsync(name, () => assertExcluded(config));
  await ledger.rowAsync("a file that `files` lists", assertListed);
  ledger.throwIfFailed("an excluded folder was judged by `include` alone");
}

async function assertExcluded(config: object): Promise<void> {
  const { deliver, project } = createProject(config);
  try {
    beginTtscTransformBuild(project.cache);
    assert.equal((await deliver("a.ts")).compiles, 1);
    const generation = [...project.cache.values()];
    assert.equal(generation.length, 1);
    for (const module of ["../extra/e0.ts", "../extra/e1.ts"])
      assert.deepEqual(
        await deliver(module),
        { code: undefined, compiles: 0, reads: 0 },
        "an excluded module compiles nothing",
      );

    beginTtscTransformBuild(project.cache);
    const opening = await deliver("../extra/e0.ts");
    assert.equal(opening.compiles, 0);
    assert.ok(opening.reads > 0, "a new pass proves the program again");
    for (const module of ["../extra/e1.ts", "b.ts"]) {
      const { compiles, reads } = await deliver(module);
      assert.deepEqual({ compiles, reads }, { compiles: 0, reads: 0 }, module);
    }
    assert.deepEqual([...project.cache.values()], generation);
  } finally {
    project.release();
  }
}

async function assertListed(): Promise<void> {
  const { deliver, project } = createProject({
    exclude: ["extra"],
    files: ["extra/e0.ts"],
    include: ["src"],
  });
  try {
    beginTtscTransformBuild(project.cache);
    assert.equal((await deliver("a.ts")).compiles, 1);
    assert.equal((await deliver("../extra/e1.ts")).compiles, 0);
    assert.notEqual(
      (await deliver("../extra/e0.ts")).compiles,
      0,
      "a missing output of a member is no answer",
    );
  } finally {
    project.release();
  }
}

/** A project with two modules in `extra`, which its sources never import. */
function createProject(config: object) {
  let reads = 0;
  const project = createSuppliedCompilerProject({
    readdir: (directory) => {
      reads += 1;
      return fs.readdirSync(directory, { withFileTypes: true });
    },
  });
  fs.mkdirSync(path.join(project.root, "extra"));
  for (const name of ["e0.ts", "e1.ts"])
    fs.writeFileSync(
      path.join(project.root, "extra", name),
      "export const extra = 1;\n",
    );
  fs.writeFileSync(
    path.join(project.root, "tsconfig.json"),
    JSON.stringify(config),
  );
  return {
    /** Request one module, and count the compiles and listings it causes. */
    deliver: async (name: string) => {
      const before = reads;
      const code = await project.request(name, {}, { notice: () => {} });
      return {
        code,
        compiles: project.asked().length,
        reads: reads - before,
      };
    },
    project,
  };
}
