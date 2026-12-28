import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { declareTtscTransformPolling } from "../../../../../packages/unplugin/src/core/transform/cache/declareTtscTransformPolling";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { selectCachedGenerationAction } from "../../../../../packages/unplugin/src/core/transform/cache/selectCachedGenerationAction";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import {
  generationNotificationsAvailable,
  retainGenerationNotifications,
} from "../../../../../packages/unplugin/src/core/transform/generation/retainGenerationNotifications";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { createProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createProjectMutationTracker";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies a generation that lost its watches stays while the files are
 * unchanged, and goes with the next edit.
 *
 * Without watches no event names an edit. Trusting their silence would serve
 * old output, and dropping the generation would compile on every delivery.
 *
 * 1. Let the watches fail after they opened, refuse one at its registration, and
 *    declare polling after they opened.
 * 2. Assert the unchanged files are served from the same generation.
 * 3. Edit the source without an event, and assert a new compile is asked for.
 *
 * @evidence contracts/testing.md#behavioral-verification The trackers, their retention and selectCachedGenerationAction run over a real project behind a scripted watch provider.
 * @evidence contracts/testing.md#independent-expectations The test edits the source itself and sends no event, so only a look at the file can find the edit.
 * @evidence contracts/testing.md#distinguishing-cases A failure after opening, a refusal at registration and polling declared later, each with unchanged and with edited files.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary projects. No native watcher and no compiler runs, and every tracker is closed.
 */
export async function test_a_lost_watch_leaves_the_full_proof_in_charge(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const variant of [
    "a failure after opening",
    "a refused registration",
    "polling declared later",
  ] as const)
    await ledger.rowAsync(variant, async () => {
      const refused = variant === "a refused registration";
      const polling = variant === "polling declared later";
      const fixture = createCachedDeliveryUnitFixture();
      const root = path.dirname(path.dirname(fixture.file));
      const tsconfig = path.join(root, "tsconfig.json");
      const failures: (() => void)[] = [];
      let closed = 0;
      let phase = "project";
      const cache = createTtscTransformCache({
        watch: (_directory, _listener, onError) => {
          if (refused && phase === "host")
            throw Object.assign(new Error("host registration refused"), {
              code: "ENOSPC",
            });
          failures.push(onError);
          return { close: () => void ++closed };
        },
      });
      const filesystem = transformFilesystem(cache);
      const result = {
        ...fixture.good.result,
        hostInputs: [tsconfig],
        hostInputHashes: {
          [tsconfig]: createHash("sha256")
            .update(fs.readFileSync(tsconfig))
            .digest("hex"),
        },
        hostInputRealpaths: { [tsconfig]: fs.realpathSync.native(tsconfig) },
      };
      TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
      const cached = observeValidationUnitGeneration(root, result);
      const project = await createProjectMutationTracker(
        cached.projectDirectories!,
        new Set([fixture.file]),
        filesystem,
        cached.membershipPolicy,
      );
      phase = "host";
      const host = await createHostInputMutationTracker(
        [tsconfig],
        filesystem,
        new Set([tsconfig]),
        "all",
        root,
      );
      const attached = () => [
        cached.projectMutationTracker,
        cached.hostInputMutationTracker,
      ];
      try {
        const available = generationNotificationsAvailable(
          project,
          host,
          undefined,
        );
        assert.equal(available, !refused);
        retainGenerationNotifications({
          cached,
          project,
          host,
          candidate: undefined,
          retainProjectMembership: true,
          retainNotifications: true,
          stableProjectSnapshot: true,
          notificationsAvailable: available,
        });
        assert.deepEqual(
          attached(),
          refused ? [undefined, undefined] : [project, host],
        );
        const generation = Promise.resolve(cached);
        cache.set(fixture.key, generation);
        if (polling) {
          declareTtscTransformPolling(cache, true);
          assert.equal(closed, 0, "the declaration alone closes nothing");
          const delivered = await fixture.api.transformTtsc(
            fixture.file,
            fixture.source,
            fixture.options,
            undefined,
            cache,
          );
          assert.equal(delivered?.code, fixture.code);
          assert.deepEqual(attached(), [undefined, undefined]);
          assert.ok(closed > 0, "the next delivery closes the watches");
        } else if (!refused) {
          assert.ok(failures.length > 0);
          for (const fail of failures) fail();
          assert.deepEqual([project.failed, host.failed], [true, true]);
        }
        const decide = () =>
          selectCachedGenerationAction({
            environment: {},
            cache,
            cached,
            epoch: undefined,
            file: fixture.file,
            generation,
            key: fixture.key,
            source: fixture.source,
          });
        assert.equal(decide(), "serve", "unchanged files");
        assert.equal(cache.get(fixture.key), generation);
        fs.appendFileSync(fixture.file, "// edited without an event\n");
        assert.equal(decide(), "capture", "an edit nobody reported");
        assert.equal(cache.has(fixture.key), false);
      } finally {
        project.close();
        host.close();
        resetTtscTransformCache(cache);
        fixture.dispose();
      }
    });
  ledger.throwIfFailed("a generation that lost its watches");
}
