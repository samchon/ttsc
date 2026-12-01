import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { TRANSFORM_CLOCK_REFERENCE_DIRECTORIES } from "../../../../../packages/unplugin/src/core/transform/clock/TRANSFORM_CLOCK_REFERENCE_DIRECTORIES";
import type { TtscDeliveryFrontier } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscDeliveryFrontier";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { settleProjectMutationEvents } from "../../../../../packages/unplugin/src/core/transform/tracker/settleProjectMutationEvents";
import { TtscGenerationProof } from "../../../../../packages/unplugin/src/core/transform/validation/TtscGenerationProof";
import { matchesCachedSource } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCachedSource";
import { TestProject } from "../../../../utils/src/TestProject";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies a drain round shares no verdict that rests on a tracker's silence
 * (samchon/ttsc#1967).
 *
 * Trackers drain separately. A delivery that joins while one tracker is still
 * draining drains the finished ones again, so it can hear a change the earlier
 * member did not. The earlier member's silence predates that change, unlike a
 * read it makes after the round ended.
 *
 * 1. Hold the project tracker's drain, let the host tracker's finish, then change
 *    an input the host tracker covers.
 * 2. Join the round, release the project tracker and deliver the first member
 *    before the change is heard.
 * 3. Let the joined member's own host drain report the change, and expect it to
 *    reject: for a module's input, a universal input and an input the complete
 *    snapshot took from the tracker.
 *
 * @evidence contracts/testing.md#behavioral-verification The production settling forms the round over trackers whose drains the case resolves, and the production validator decides both deliveries over real files.
 * @evidence contracts/testing.md#independent-expectations The change precedes the joined delivery's start and its own drain reports it, so that delivery has to reject whatever the first one concluded.
 * @evidence contracts/testing.md#distinguishing-cases A module input, a universal input and the complete snapshot's external input each take another shared verdict; the first member of every row accepts.
 * @evidence contracts/testing.md#execution-ownership Unit test: literal tracker records with authored drains run in process; no watcher, compiler or host starts.
 */
export async function test_drain_round_shares_no_proof_that_rests_on_silence(): Promise<void> {
  for (const row of ["input", "universal", "snapshot"] as const) {
    const fixture = createCachedDeliveryUnitFixture();
    const root = path.dirname(path.dirname(fixture.file));
    const external = path.join(root, "node_modules", "external", "index.d.ts");
    const other = path.join(root, "node_modules", "other", "index.d.ts");
    const descriptor = path.join(root, "node_modules", "plugin", "index.mjs");
    for (const file of [external, other, descriptor]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "export declare const value: 1;\n");
    }
    const cache = createTtscTransformCache();
    const result = {
      ...fixture.good.result,
      hostInputs: [descriptor],
      hostInputHashes: {
        [descriptor]: createHash("sha256")
          .update(fs.readFileSync(descriptor))
          .digest("hex"),
      },
      hostInputRealpaths: {
        [descriptor]: fs.realpathSync.native(descriptor),
      },
      graph: {
        edges: { "src/main.ts": [external, other] },
        configs: [],
        globals: [],
      },
    };
    TRANSFORM_RESULT_FILESYSTEM.set(result, transformFilesystem(cache));
    try {
      const cached = observeValidationUnitGeneration(root, result);
      TRANSFORM_CLOCK_REFERENCE_DIRECTORIES.set(
        cached,
        TestProject.tmpdir("ttsc-silence-clock-"),
      );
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
      const pending: (() => void)[] = [];
      const project = tracker([fixture.file]);
      project.drain = () =>
        new Promise((resolve) => pending.push(() => resolve(true)));
      const host = tracker([external, descriptor]);
      let hostDrains = 0;
      let report: (() => void) | undefined;
      const changed = row === "universal" ? descriptor : external;
      host.drain = () =>
        ++hostDrains === 1
          ? Promise.resolve(true)
          : new Promise((resolve) => {
              report = () => {
                host.changes.add(changed);
                resolve(true);
              };
            });
      const candidate = tracker([]);
      candidate.drain = () => Promise.resolve(true);
      cached.projectMutationTracker = project;
      cached.hostInputMutationTracker = host;
      cached.candidateMutationTracker = candidate;
      const deliver = (frontier: TtscDeliveryFrontier) =>
        matchesCachedSource(cached, fixture.file, fixture.source, undefined, {
          ...TtscGenerationProof.create(cached, fixture.file, undefined, true),
          frontier,
        });

      const first = settleProjectMutationEvents(cached);
      await new Promise((resolve) => setImmediate(resolve));
      fs.appendFileSync(changed, "\n// changed\n");
      const joined = settleProjectMutationEvents(cached);
      assert.ok(report, `${row}: the joined member drains the host again`);
      for (const release of pending) release();
      if (row === "snapshot") candidate.unverified = true;
      assert.equal(deliver(await first), true, `${row}: the silent member`);
      report();
      assert.equal(
        deliver(await joined),
        false,
        `${row}: a change the joined member heard`,
      );
    } finally {
      resetTtscTransformCache(cache);
      fixture.dispose();
    }
  }
}
