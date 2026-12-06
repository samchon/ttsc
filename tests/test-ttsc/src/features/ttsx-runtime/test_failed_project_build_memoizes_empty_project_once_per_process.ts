import assert from "node:assert/strict";

import { MemoizedProjectBuild } from "../../../../../packages/ttsc/src/launcher/internal/runtime/MemoizedProjectBuild";
import { OwnedProjectSource } from "../../../../../packages/ttsc/src/launcher/internal/runtime/OwnedProjectSource";

/**
 * Verifies a failing or empty owning project is built once per process across
 * multiple served source files and falls back to single-root builds for each.
 *
 * A project with `files: []` throws `EmptyProjectEmitError` on its first file.
 * Without per-process failure memoization, every subsequent file under that
 * tsconfig would re-run the failing whole-project compilation before falling
 * back to its single-root build.
 *
 * 1. Serve two distinct sources (`tools/a.ts`, `tools/b.ts`) owned by an empty
 *    project whose builder throws a classified empty-project error; require
 *    exactly one project build attempt and independent root builds for both.
 * 2. Serve two distinct sources owned by a project whose builder throws an
 *    unclassified build failure; require one project build attempt, exact error
 *    identity on both calls and zero root builds.
 * 3. Verify a memoized success is reused while its validity guard holds and
 *    rebuilt once the guard withdraws reuse.
 *
 * @evidence contracts/testing.md#behavioral-verification Composes production MemoizedProjectBuild and OwnedProjectSource.serve over two distinct source paths under the same tsconfig and asserts exact build counts, fallback targets, served outputs and rethrown error identities.
 * @evidence contracts/testing.md#independent-expectations Expected build counts (1 project build, 2 root builds), served identities and exact error references are authored literals derived from the per-process memoization contract.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts classified EmptyProjectEmitError recovery across two files, unclassified build failure propagation without root fallback, and guarded success reuse versus revalidation miss.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc unit runner calls this named export in-process with no compiler subprocess or filesystem access.
 */
export function test_failed_project_build_memoizes_empty_project_once_per_process(): void {
  const tsconfig = "/workspace/pkg/tsconfig.json";
  const fileA = "/workspace/pkg/tools/a.ts";
  const fileB = "/workspace/pkg/tools/b.ts";

  class EmptyProjectEmitError extends Error {}

  // 1. Empty project fails once, then both files fall back to single-root builds.
  const emptyMemo = new MemoizedProjectBuild<{ kind: string; file?: string }>();
  const emptyError = new EmptyProjectEmitError(
    `ttsx: dependency build of ${tsconfig} emitted no files`,
  );
  let emptyProjectBuilds = 0;
  const rootBuilds: string[] = [];

  const serveEmpty = (source: string) =>
    OwnedProjectSource.serve(source, {
      owningTsconfig: () => tsconfig,
      ensureProjectBuilt: (config) =>
        emptyMemo.run(config, () => {
          ++emptyProjectBuilds;
          throw emptyError;
        }),
      isEmptyProjectEmitError: (error) =>
        error instanceof EmptyProjectEmitError,
      serve: (built, real) =>
        built.kind === "root" && built.file === real ? `served:${real}` : null,
      ensureRootBuilt: (config, real) => {
        assert.equal(config, tsconfig);
        rootBuilds.push(real);
        return { kind: "root", file: real };
      },
    });

  assert.equal(serveEmpty(fileA), `served:${fileA}`);
  assert.equal(serveEmpty(fileB), `served:${fileB}`);
  assert.equal(
    emptyProjectBuilds,
    1,
    "empty project must be built once across tools/a.ts and tools/b.ts",
  );
  assert.deepEqual(rootBuilds, [fileA, fileB]);

  // 2. Non-empty project error is memoized once and never falls back to root builds.
  const fatalMemo = new MemoizedProjectBuild<{ kind: string }>();
  const fatalError = new Error("tsconfig syntax error");
  let fatalProjectBuilds = 0;
  let fatalRootBuilds = 0;

  const serveFatal = (source: string) =>
    OwnedProjectSource.serve(source, {
      owningTsconfig: () => tsconfig,
      ensureProjectBuilt: (config) =>
        fatalMemo.run(config, () => {
          ++fatalProjectBuilds;
          throw fatalError;
        }),
      isEmptyProjectEmitError: (error) =>
        error instanceof EmptyProjectEmitError,
      serve: () => null,
      ensureRootBuilt: () => {
        ++fatalRootBuilds;
        return { kind: "root" };
      },
    });

  assert.throws(
    () => serveFatal(fileA),
    (caught) => caught === fatalError,
  );
  assert.throws(
    () => serveFatal(fileB),
    (caught) => caught === fatalError,
  );
  assert.equal(fatalProjectBuilds, 1);
  assert.equal(fatalRootBuilds, 0);

  // 3. Guarded success reuses while valid and rebuilds when the guard withdraws.
  const guardedMemo = new MemoizedProjectBuild<{ gen: number }>();
  let gen = 0;
  let reusable = true;
  const first = guardedMemo.run(
    tsconfig,
    () => ({ gen: ++gen }),
    () => reusable,
  );
  const second = guardedMemo.run(
    tsconfig,
    () => ({ gen: ++gen }),
    () => reusable,
  );
  assert.equal(second, first);
  assert.equal(gen, 1);

  reusable = false;
  const third = guardedMemo.run(
    tsconfig,
    () => ({ gen: ++gen }),
    () => reusable,
  );
  assert.notEqual(third, first);
  assert.equal(third.gen, 2);
}
