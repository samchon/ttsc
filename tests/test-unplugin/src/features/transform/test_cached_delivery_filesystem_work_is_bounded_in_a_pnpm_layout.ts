import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { TRANSFORM_CLOCK_REFERENCE_DIRECTORIES } from "../../../../../packages/unplugin/src/core/transform/clock/TRANSFORM_CLOCK_REFERENCE_DIRECTORIES";
import { selectExternalInputPaths } from "../../../../../packages/unplugin/src/core/transform/envelope/selectExternalInputPaths";
import { compilerInputTextHash } from "../../../../../packages/unplugin/src/core/transform/inputs/compilerInputTextHash";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { captureExternalInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/captureExternalInputSnapshot";
import { TestProject } from "../../../../utils/src/TestProject";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies a cached delivery's filesystem work on external inputs is exactly
 * one metadata probe per input no notification covers, in the layout pnpm
 * installs (samchon/ttsc#1969).
 *
 * Pnpm hard-links every dependency file from its store and reaches each
 * dependency through a directory link, so no watcher can vouch for those inputs
 * or for the absent candidates below the links. #1246, #1398 and #1619 each
 * removed per-delivery work that scaled with the program, and later changes
 * brought it back; each regression surfaced only in a user's app.
 *
 * 1. Observe a two-module generation importing a hard-linked declaration below a
 *    dependency link, with one absent candidate below the link.
 * 2. Deliver through the actual coordinator and count external work.
 * 3. Repeat after the project tracker lost its authority.
 * 4. Deliver both modules concurrently.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc serves a ready generation through settling, admission and validation over a real hard link and a real directory link, counted through the cache filesystem seam.
 * @evidence contracts/testing.md#independent-expectations The bounds follow from the issue: no content read or real-path resolution of an unchanged input, and exactly one metadata probe per uncovered input per delivery or per drain round, so neither a repeated nor a skipped proof passes.
 * @evidence contracts/testing.md#distinguishing-cases A sequential delivery, a delivery after a project tracker gap and two concurrent deliveries of one drain round are separate rows.
 * @evidence contracts/testing.md#execution-ownership Unit test: the delivery coordinator runs in process over a ready cache owner with literal tracker records; no compiler, watcher or host runs.
 */
export async function test_cached_delivery_filesystem_work_is_bounded_in_a_pnpm_layout(): Promise<void> {
  const fixture = createCachedDeliveryUnitFixture();
  const root = path.dirname(path.dirname(fixture.file));
  const second = path.join(root, "src", "second.ts");
  fs.writeFileSync(second, fixture.source);
  const store = path.join(root, "store", "index.d.ts");
  const real = path.join(root, "node_modules", ".pnpm", "dep@1.0.0");
  const declaration = path.join(real, "node_modules", "dep", "index.d.ts");
  const linked = path.join(root, "node_modules", "dep");
  const candidate = path.join(linked, "stream.ts");
  fs.mkdirSync(path.dirname(store), { recursive: true });
  fs.mkdirSync(path.dirname(declaration), { recursive: true });
  fs.writeFileSync(store, "export declare const value: 1;\n");
  fs.linkSync(store, declaration);
  fs.symlinkSync(
    path.dirname(declaration),
    linked,
    process.platform === "win32" ? "junction" : "dir",
  );
  for (const file of [fixture.file, second, declaration])
    fs.utimesSync(file, new Date(0), new Date(0));
  const probes = TestProject.tmpdir("ttsc-pnpm-layout-clock-");

  const external = [declaration, candidate];
  const work = { metadata: 0, reads: 0, realpaths: 0 };
  const count = (file: string, kind: keyof typeof work) => {
    if (external.includes(path.resolve(file))) ++work[kind];
  };
  const cache = createTtscTransformCache({
    lstat(file) {
      count(file, "metadata");
      return fs.lstatSync(file, { bigint: true });
    },
    stat(file) {
      count(file, "metadata");
      return fs.statSync(file);
    },
    statBigInt(file) {
      count(file, "metadata");
      return fs.statSync(file, { bigint: true });
    },
    realpath(file) {
      count(file, "realpaths");
      return fs.realpathSync.native(file);
    },
    readFile(file) {
      count(file, "reads");
      return fs.readFileSync(file);
    },
  });
  const filesystem = transformFilesystem(cache);
  const relative = (file: string) =>
    path.relative(root, file).split(path.sep).join("/");
  const edges = {
    "src/main.ts": [declaration],
    "src/second.ts": [declaration],
  };
  const typescript = {
    "src/main.ts": fixture.code,
    "src/second.ts": fixture.code,
  };
  // The project half is observed without the absent candidate, whose content
  // the observation helper would read; the delivered result records it.
  const observed = {
    ...fixture.good.result,
    typescript,
    graph: { edges, configs: [], globals: [] },
  };
  const result = {
    ...observed,
    graph: {
      ...observed.graph,
      candidates: {
        "src/main.ts": [relative(candidate)],
        "src/second.ts": [relative(candidate)],
      },
      inputObservations: { [relative(candidate)]: { fileExists: false } },
      inputHashes: {
        [relative(declaration)]: compilerInputTextHash(
          fs.readFileSync(declaration),
        ),
      },
      inputRealpaths: { [relative(declaration)]: declaration },
    },
  };
  TRANSFORM_RESULT_FILESYSTEM.set(observed, filesystem);
  TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
  const tracker = (covered: string[]): TtscProjectMutationTracker => ({
    changes: new Set<string>(),
    changesOmitted: false,
    close: () => undefined,
    contentAuthoritative: true,
    covered: new Set(covered),
    failed: false,
    membershipChanged: false,
    unverified: false,
  });
  try {
    const cached = observeValidationUnitGeneration(root, observed);
    cached.result = result;
    const selected = selectExternalInputPaths({
      filesystem,
      membershipPolicy: cached.membershipPolicy,
      projectRoot: root,
      result,
    });
    const snapshot = captureExternalInputSnapshot(cached, selected, undefined);
    assert.equal(snapshot.complete, true);
    cached.externalInputPaths = selected;
    cached.externalInputHashes = snapshot.hashes;
    cached.externalInputObservations = snapshot.observations;
    cached.externalInputRealpaths = snapshot.realpaths;
    assert.ok(selected.includes(declaration) && selected.includes(candidate));
    TRANSFORM_CLOCK_REFERENCE_DIRECTORIES.set(cached, probes);
    const project = tracker([fixture.file, second]);
    cached.projectMutationTracker = project;
    cached.hostInputMutationTracker = tracker([]);
    cache.set(fixture.key, Promise.resolve(cached));
    const deliver = async (file: string) => {
      const output = await fixture.api.transformTtsc(
        file,
        fixture.source,
        fixture.options,
        undefined,
        cache,
      );
      assert.equal(output?.code, fixture.code, path.basename(file));
    };
    const measured = async (label: string, run: () => Promise<unknown>) => {
      work.metadata = work.reads = work.realpaths = 0;
      await run();
      assert.equal(work.reads, 0, `${label}: no content read`);
      assert.equal(work.realpaths, 0, `${label}: no real-path resolution`);
      assert.equal(
        work.metadata,
        external.length,
        `${label}: one metadata probe per uncovered input`,
      );
    };

    // 1-2. Earn the declaration's witness, then deliver sequentially.
    await deliver(fixture.file);
    await measured("sequential", () => deliver(second));

    // 3. A project tracker gap re-proves the walk, not the externals.
    project.unverified = true;
    await measured("after a project tracker gap", () => deliver(fixture.file));

    // 4. Two deliveries of one drain round probe each input once.
    await measured("one drain round", () =>
      Promise.all([deliver(fixture.file), deliver(second)]),
    );
  } finally {
    resetTtscTransformCache(cache);
    fixture.dispose();
  }
}
