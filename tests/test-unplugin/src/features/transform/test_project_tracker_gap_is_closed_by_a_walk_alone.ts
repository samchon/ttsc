import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { TRANSFORM_CLOCK_REFERENCE_DIRECTORIES } from "../../../../../packages/unplugin/src/core/transform/clock/TRANSFORM_CLOCK_REFERENCE_DIRECTORIES";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { TtscGenerationProof } from "../../../../../packages/unplugin/src/core/transform/validation/TtscGenerationProof";
import { matchesCachedSource } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCachedSource";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies a project tracker that alone lost its authority is re-proven by a
 * project walk, without re-proving external inputs (samchon/ttsc#1964).
 *
 * A directory created and deleted under the project root leaves the project
 * tracker `unverified`. The complete snapshot used to answer that gap by also
 * resolving every external input, which no notification had stopped proving.
 *
 * 1. Observe a generation whose module imports a hard-linked external declaration
 *    that host notifications cannot cover.
 * 2. Deliver repeatedly with only the project tracker unverified, and count the
 *    external declaration's real-path resolutions.
 * 3. Add a program file during the gap and expect rejection.
 * 4. Withdraw the host tracker's authority and expect the complete snapshot.
 *
 * @evidence contracts/testing.md#behavioral-verification The production delivery validator, matchesCachedSource, decides each delivery over a real project, a real hard link and the cache filesystem seam.
 * @evidence contracts/testing.md#independent-expectations The complete snapshot resolves every graph input's real path and the walk resolves none outside the project, so zero and nonzero resolution counts are the authored expectations; a real added file is an independent membership change.
 * @evidence contracts/testing.md#distinguishing-cases A project-only gap, a gap with a membership change and a host-tracker gap are separate rows.
 * @evidence contracts/testing.md#execution-ownership Unit test: literal tracker records supply authority to the production validator in process; no watcher, compiler or host runs.
 */
export function test_project_tracker_gap_is_closed_by_a_walk_alone(): void {
  const fixture = createCachedDeliveryUnitFixture();
  const root = path.dirname(path.dirname(fixture.file));
  const store = path.join(root, "store", "index.d.ts");
  const external = path.join(root, "node_modules", "external", "index.d.ts");
  fs.mkdirSync(path.dirname(store), { recursive: true });
  fs.mkdirSync(path.dirname(external), { recursive: true });
  fs.writeFileSync(store, "export declare const value: 1;\n");
  fs.linkSync(store, external);
  for (const file of [fixture.file, store, external])
    fs.utimesSync(file, new Date(0), new Date(0));
  nextFilesystemTick();
  const probes = TestProject.tmpdir("ttsc-walk-gap-clock-");
  let resolutions = 0;
  const filesystem = transformFilesystem(
    createTtscTransformCache({
      realpath(file) {
        if (file === external || file === path.dirname(external)) ++resolutions;
        return fs.realpathSync.native(file);
      },
    }),
  );
  const result = {
    ...fixture.good.result,
    graph: { edges: { "src/main.ts": [external] }, configs: [], globals: [] },
  };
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
    const cached = observeValidationUnitGeneration(root, result);
    TRANSFORM_CLOCK_REFERENCE_DIRECTORIES.set(cached, probes);
    const project = tracker([fixture.file]);
    const host = tracker([]);
    cached.projectMutationTracker = project;
    cached.hostInputMutationTracker = host;
    const deliver = () =>
      matchesCachedSource(
        cached,
        fixture.file,
        fixture.source,
        undefined,
        TtscGenerationProof.create(cached, fixture.file, undefined, true),
      );

    // 1. Earn the external declaration's metadata witness once.
    assert.equal(deliver(), true);

    // 2. A project-only gap walks the project and leaves the external alone.
    resolutions = 0;
    for (let round = 0; round < 3; round++) {
      project.unverified = true;
      assert.equal(deliver(), true, `round ${round}`);
      assert.equal(project.unverified, false, `round ${round}: restored`);
    }
    assert.equal(resolutions, 0, "no external real-path resolution");

    // 3. A program file added during the gap is a membership change.
    fs.writeFileSync(path.join(root, "src", "added.ts"), "export {};\n");
    project.unverified = true;
    assert.equal(deliver(), false, "the walk sees the added file");
    fs.rmSync(path.join(root, "src", "added.ts"));

    // 4. A host-tracker gap still selects the complete snapshot.
    project.unverified = false;
    host.unverified = true;
    resolutions = 0;
    assert.equal(deliver(), true);
    assert.ok(resolutions > 0, "the complete snapshot resolves the external");
  } finally {
    fixture.dispose();
  }
}
