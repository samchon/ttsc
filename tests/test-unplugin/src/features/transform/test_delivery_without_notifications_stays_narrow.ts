import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { TRANSFORM_CLOCK_REFERENCE_DIRECTORIES } from "../../../../../packages/unplugin/src/core/transform/clock/TRANSFORM_CLOCK_REFERENCE_DIRECTORIES";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { admitDeliveryFrontier } from "../../../../../packages/unplugin/src/core/transform/tracker/admitDeliveryFrontier";
import { settleProjectMutationEvents } from "../../../../../packages/unplugin/src/core/transform/tracker/settleProjectMutationEvents";
import { TtscGenerationProof } from "../../../../../packages/unplugin/src/core/transform/validation/TtscGenerationProof";
import { matchesCachedSource } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCachedSource";
import { matchesExternalInputRealpaths } from "../../../../../packages/unplugin/src/core/transform/validation/matchesExternalInputRealpaths";
import { TestProject } from "../../../../utils/src/TestProject";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies a delivery whose trackers prove nothing still costs only its own
 * module's inputs and one project walk per round (samchon/ttsc#1971), and that
 * a drain which waits out a backend's latency is not waited for
 * (samchon/ttsc#1968).
 *
 * Failed watches, a host that declares polling and an undrained FSEvents stream
 * each used to mean a proof of every input of the program, or a wait of about
 * 100 ms per module.
 *
 * 1. Give two modules one external declaration each, with trackers that failed,
 *    that the host gave up and that are latent.
 * 2. Deliver one module and expect one metadata read of its declaration, none of
 *    the other's, one walk per round and no drain of a latent tracker.
 * 3. Change the module's declaration, add a program file and report a membership
 *    event, and expect each to reject the delivery. Prove the recorded real
 *    paths, and expect one resolution per directory until a link replaces a
 *    file.
 * 4. Settle a module outside the program and a generation with more inputs than
 *    the wait is worth, and expect a drain.
 *
 * @evidence contracts/testing.md#behavioral-verification The production settling, admission and validator decide each delivery over real files, counted through the cache filesystem seam.
 * @evidence contracts/testing.md#independent-expectations The authored graph fixes which declaration each module depends on, so the counts and verdicts are known without the validator.
 * @evidence contracts/testing.md#distinguishing-cases Failed, withdrawn and latent trackers are run through the same rows; an edit, a membership change, a heard event, a module outside the program and a generation above the bound contrast with the quiet delivery.
 * @evidence contracts/testing.md#execution-ownership Unit test: literal tracker records run in process; no watcher, compiler or host starts.
 */
export async function test_delivery_without_notifications_stays_narrow(): Promise<void> {
  for (const kind of ["failed", "withdrawn", "latent"] as const) {
    const fixture = createCachedDeliveryUnitFixture();
    const root = path.dirname(path.dirname(fixture.file));
    const second = path.join(root, "src", "second.ts");
    const secondSource = "export const second = 2;\n";
    const own = path.join(root, "node_modules", "own", "index.d.ts");
    const other = path.join(root, "node_modules", "other", "index.d.ts");
    const sibling = path.join(path.dirname(other), "sibling.d.ts");
    fs.writeFileSync(second, secondSource);
    for (const file of [own, other, sibling]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "export declare const value: 1;\n");
    }
    for (const file of [fixture.file, second, own, other, sibling])
      fs.utimesSync(file, new Date(0), new Date(0));
    const work = { other: 0, own: 0, reads: 0, walks: 0 };
    const resolved: string[] = [];
    const metadata = (file: string) => {
      if (file === own) ++work.own;
      if (file === other) ++work.other;
    };
    const cache = createTtscTransformCache({
      lstat(file) {
        metadata(file);
        return fs.lstatSync(file, { bigint: true });
      },
      readFile(file) {
        if (file === own || file === other) ++work.reads;
        return fs.readFileSync(file);
      },
      readdir(directory) {
        if (directory === path.join(root, "src")) ++work.walks;
        return fs.readdirSync(directory, { withFileTypes: true });
      },
      realpath(file) {
        resolved.push(file);
        return fs.realpathSync.native(file);
      },
      stat(file) {
        metadata(file);
        return fs.statSync(file);
      },
    });
    const filesystem = transformFilesystem(cache);
    const result = {
      ...fixture.good.result,
      graph: {
        edges: { "src/main.ts": [own], "src/second.ts": [other, sibling] },
        configs: [],
        globals: [],
      },
    };
    TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
    let drains = 0;
    const tracker = (covered: string[]): TtscProjectMutationTracker => ({
      changes: new Set<string>(),
      changesOmitted: false,
      close: () => undefined,
      contentAuthoritative: true,
      covered: new Set(covered),
      failed: kind === "failed",
      membershipChanged: false,
      unverified: false,
      ...(kind === "latent"
        ? {
            drain: async () => {
              ++drains;
              return true;
            },
            drainLatent: true,
          }
        : {}),
    });
    try {
      const cached = observeValidationUnitGeneration(root, result);
      TRANSFORM_CLOCK_REFERENCE_DIRECTORIES.set(
        cached,
        TestProject.tmpdir("ttsc-narrow-clock-"),
      );
      if (kind !== "withdrawn") {
        cached.projectMutationTracker = tracker([fixture.file, second]);
        cached.hostInputMutationTracker = tracker([own, other]);
      }
      const settle = (file: string) =>
        settleProjectMutationEvents(
          cached,
          TtscGenerationProof.provesNarrowly(cached, file),
        );
      const validate = (
        file: string,
        source: string,
        frontier: Awaited<ReturnType<typeof settle>>,
      ) => {
        admitDeliveryFrontier(cached, frontier);
        return matchesCachedSource(cached, file, source, undefined, {
          ...TtscGenerationProof.create(cached, file, undefined, true),
          frontier,
        });
      };
      const deliver = async () =>
        validate(fixture.file, fixture.source, await settle(fixture.file));

      // 2. Earn the witnesses, then deliver quietly.
      assert.equal(await deliver(), true, kind);
      Object.assign(work, { other: 0, own: 0, reads: 0, walks: 0 });
      assert.equal(await deliver(), true, kind);
      assert.deepEqual(
        { other: work.other, own: work.own, reads: work.reads },
        { other: 0, own: 1, reads: 0 },
        `${kind}: only the module's own input, by metadata`,
      );
      const walks = work.walks;
      const [first, joined] = await Promise.all([
        settle(fixture.file),
        settle(second),
      ]);
      work.walks = 0;
      assert.equal(validate(fixture.file, fixture.source, first), true, kind);
      assert.equal(validate(second, secondSource, joined), true, kind);
      assert.equal(work.walks, walks, `${kind}: one walk per round`);
      assert.equal(drains, 0, `${kind}: no latent drain`);

      // 3. Evidence of a change still rejects.
      const added = path.join(root, "src", "added.ts");
      fs.writeFileSync(added, "export {};\n");
      assert.equal(await deliver(), false, `${kind}: an added program file`);
      fs.rmSync(added);
      assert.equal(await deliver(), true, `${kind}: restored membership`);
      fs.writeFileSync(other, "export declare const value: 22;\n");
      assert.equal(await deliver(), true, `${kind}: another module's input`);
      fs.writeFileSync(own, "export declare const value: 22;\n");
      assert.equal(await deliver(), false, `${kind}: its own input`);
      fs.writeFileSync(own, "export declare const value: 1;\n");
      assert.equal(await deliver(), true, `${kind}: restored content`);
      if (cached.projectMutationTracker !== undefined) {
        cached.projectMutationTracker.membershipChanged = true;
        assert.equal(await deliver(), false, `${kind}: a heard event`);
        cached.projectMutationTracker.membershipChanged = false;
      }

      // A complete proof resolves a directory once for all its plain files.
      resolved.length = 0;
      assert.equal(matchesExternalInputRealpaths(cached), true, kind);
      assert.deepEqual(
        resolved.filter((file) => file.startsWith(path.dirname(other))),
        [path.dirname(other)],
        `${kind}: one resolution per directory`,
      );
      fs.rmSync(sibling);
      fs.symlinkSync(other, sibling);
      assert.equal(
        matchesExternalInputRealpaths(cached),
        false,
        `${kind}: a file replaced by a link`,
      );

      // 4. A drain is still what a module outside the program waits for, and
      // what costs less than reading a large generation.
      if (kind === "latent") {
        const outside = await settle(path.join(root, "outside.ts"));
        assert.equal(outside.drained, true);
        assert.equal(drains, 2, "both trackers drained");
        const large = {
          ...cached,
          result: {
            ...result,
            graph: {
              ...result.graph,
              candidates: {
                "src/main.ts": Array.from({ length: 8_193 }, (_, index) =>
                  path.join(root, "node_modules", `missing-${index}.ts`),
                ),
              },
            },
          },
        };
        assert.equal(
          (await settleProjectMutationEvents(large, true)).drained,
          true,
        );
      }
    } finally {
      resetTtscTransformCache(cache);
      fixture.dispose();
    }
  }
}
