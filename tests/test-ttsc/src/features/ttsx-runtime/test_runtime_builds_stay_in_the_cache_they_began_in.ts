import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { prepareExecution } from "../../../../../packages/ttsc/src/launcher/internal/prepareExecution";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies a build keeps the cache it began in when the links to that cache
 * come to point at another one.
 *
 * A plugin descriptor runs between the choice of the cache and the compile, and
 * can move the link to the cache root or to its run index. A path resolved
 * again after that writes into a foreign cache, stores a build no run finds or
 * removes a run of the same name (samchon/ttsc#2350).
 *
 * 1. Name the cache and its run index through links, and move both just before
 *    a compile that fails, and require the cleanup of that run alone.
 * 2. Move both before a compile that succeeds.
 * 3. Finish that build, keep it for the next run and remove the run.
 * 4. Restore the links and require the kept build without a compile.
 *
 * @evidence contracts/testing.md#behavioral-verification The production preparation pins, claims, compiles, parks, adopts and cleans over real links; only the compiler's answers are authored.
 * @evidence contracts/testing.md#independent-expectations The physical directories and the foreign caches' complete contents are written out before the move.
 * @evidence contracts/testing.md#distinguishing-cases A finished and a failed build end differently, and the root's link and the index's link each lead to a run of the same name.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project with its caches. The move happens in a supplied callback and no process starts.
 */
export function test_runtime_builds_stay_in_the_cache_they_began_in(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-moved-"));
  const compiler = new AuthoredCompiler(root);
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const write = (name: string, text: string): void => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
  };
  const link = (name: string, target: string): void => {
    fs.rmSync(at(name), { force: true, recursive: true });
    fs.symlinkSync(
      at(target),
      at(name),
      process.platform === "win32" ? "junction" : "dir",
    );
  };
  write("package.json", '{"name":"app"}');
  write("tsconfig.json", '{"include":["src"]}');
  write("src/main.ts", "export const main = 1;\n");

  // Both links can come to lead to a run of the same name.
  const foreign = ["caches/other", "caches/own/other-index"];
  write("caches/other/project/run/keep.txt", "another cache");
  write("caches/own/other-index/run/keep.txt", "another index");
  fs.mkdirSync(at("caches/own/index"), { recursive: true });
  const contents = (name: string): string[] =>
    fs
      .readdirSync(at(name), { encoding: "utf8", recursive: true })
      .map((entry) => entry.replaceAll(path.sep, "/"))
      .sort();
  const before = foreign.map(contents);
  const untouched = (): void => {
    assert.deepEqual(foreign.map(contents), before);
    assert.equal(fs.existsSync(at("caches/other.lock")), false);
  };
  const own = (): void => {
    link("caches/link", "caches/own");
    link("caches/own/project", "caches/own/index");
  };

  let moves = 0;
  const prepare = () =>
    compiler.run(() =>
      prepareExecution("src/main.ts", {
        cwd: root,
        cacheDir: at("caches/link"),
        env: { TTSC_TSGO_BINARY: undefined },
        runtimeCacheKey: "run",
        onCompile: () => {
          moves++;
          link("caches/link", "caches/other");
          link("caches/own/project", "caches/own/other-index");
        },
      }),
    );

  // 1. A failed build removes its own run, not the one the links lead to.
  const run = at("caches/own/index/run");
  own();
  write("src/main.ts", 'export const main: number = "text";\n');
  compiler.settle();
  assert.throws(prepare, /ttsx: project check failed/);
  assert.equal(moves, 1, "the links moved before the failure");
  assert.equal(fs.existsSync(run), false);
  untouched();

  // 2. Everything the caller goes on with is named by its physical path.
  own();
  write("src/main.ts", "export const main = 1;\n");
  compiler.settle();
  compiler.taken();
  const execution = prepare();
  assert.equal(moves, 2, "the links moved before the compile");
  assert.notEqual(compiler.taken().length, 0);
  assert.equal(execution.runtimeCacheDir, at("caches/own"));
  assert.equal(execution.runtimeRunsDir, at("caches/own/index"));
  assert.equal(execution.cleanupDir, run);
  assert.equal(
    execution.runtimeBuildCacheDir,
    at("caches/own/runtime-builds"),
  );
  assert.equal(execution.orphanCacheDir, at("caches/own/ttsx-orphan"));
  assert.ok(execution.entryFile.startsWith(run + path.sep));
  assert.match(fs.readFileSync(execution.entryFile, "utf8"), /main = 1/);
  untouched();

  // 3. The build is kept in the cache it began in.
  assert.equal(execution.publications.length, 1);
  execution.publications[0]!.park();
  fs.rmSync(execution.cleanupDir, { recursive: true });
  untouched();

  // 4. The next run finds what this one kept. No source is written in between:
  // a kept build does not vouch for a source that moved after it.
  own();
  compiler.settle();
  compiler.taken();
  const again = prepare();
  assert.equal(moves, 2, "nothing compiles again");
  assert.deepEqual(compiler.taken(), []);
  assert.equal(again.cleanupDir, run);
  for (const publication of again.publications) publication.park();
  RuntimeEmitBundle.release();
  fs.rmSync(again.cleanupDir, { recursive: true });
  untouched();
}
