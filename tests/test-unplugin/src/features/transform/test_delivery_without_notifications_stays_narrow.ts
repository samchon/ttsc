import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { TRANSFORM_CLOCK_REFERENCE_DIRECTORIES } from "../../../../../packages/unplugin/src/core/transform/clock/TRANSFORM_CLOCK_REFERENCE_DIRECTORIES";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { settleProjectMutationEvents } from "../../../../../packages/unplugin/src/core/transform/tracker/settleProjectMutationEvents";
import { TtscGenerationProof } from "../../../../../packages/unplugin/src/core/transform/validation/TtscGenerationProof";
import { matchesCachedSource } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCachedSource";
import { matchesExternalInputRealpaths } from "../../../../../packages/unplugin/src/core/transform/validation/matchesExternalInputRealpaths";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies a delivery whose trackers prove nothing still costs only its own
 * module's inputs and one project walk per round (samchon/ttsc#1971).
 *
 * Failed watches and a host that declares polling each used to mean a proof of
 * every input of the program per module.
 *
 * 1. Give two modules one external declaration each, with trackers that failed and
 *    with none.
 * 2. Deliver one module and expect one metadata read of its declaration, none of
 *    the other's and one walk per round.
 * 3. Change the module's declaration, add a program file and report a membership
 *    event, and expect each to reject the delivery. Prove the recorded real
 *    paths, and expect one resolution per directory until a link replaces a
 *    file.
 *
 * @evidence contracts/testing.md#behavioral-verification The production settling and validator decide each delivery over real files, counted through the cache filesystem seam.
 * @evidence contracts/testing.md#independent-expectations The authored graph fixes which declaration each module depends on, so the counts and verdicts are known without the validator.
 * @evidence contracts/testing.md#distinguishing-cases Failed and withdrawn trackers are run through the same rows; an edit, a membership change and a heard event contrast with the quiet delivery.
 * @evidence contracts/testing.md#execution-ownership Unit test: literal tracker records run in process; no watcher, compiler or host starts.
 */
export async function test_delivery_without_notifications_stays_narrow(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const kind of ["failed", "withdrawn"] as const) {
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
    nextFilesystemTick();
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
    const tracker = (covered: string[]): TtscProjectMutationTracker => ({
      changes: new Set<string>(),
      changesOmitted: false,
      close: () => undefined,
      contentAuthoritative: true,
      covered: new Set(covered),
      failed: true,
      membershipChanged: false,
      unverified: false,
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
      const settle = () => settleProjectMutationEvents(cached);
      const validate = (
        file: string,
        source: string,
        frontier: Awaited<ReturnType<typeof settle>>,
      ) => {
        return matchesCachedSource(cached, file, source, undefined, {
          ...TtscGenerationProof.create(cached, file, undefined, true),
          frontier,
        });
      };
      const deliver = async () =>
        validate(fixture.file, fixture.source, await settle());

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
      const [first, joined] = await Promise.all([settle(), settle()]);
      work.walks = 0;
      assert.equal(validate(fixture.file, fixture.source, first), true, kind);
      assert.equal(validate(second, secondSource, joined), true, kind);
      assert.equal(work.walks, walks, `${kind}: one walk per round`);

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
    } catch (cause) {
      ledger.add(new Error(kind, { cause }));
    } finally {
      resetTtscTransformCache(cache);
      fixture.dispose();
    }
  }
  ledger.throwIfFailed("a delivery without notifications went wrong");
}
