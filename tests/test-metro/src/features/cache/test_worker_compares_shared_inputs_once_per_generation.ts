import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import {
  computeProjectFingerprint,
  createSnapshotRecorder,
  prepareSnapshot,
  readSnapshotState,
  resolveProjectView,
} from "../../../../../packages/metro/src/core/fingerprint";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { notifyWatchInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyWatchInputs";
import { watchInputEvidenceMatchesBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/watchInputEvidenceMatchesBaseline";
import { createCachedDeliveryUnitFixture } from "../../../../test-unplugin/src/internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a worker compares an input that modules share once per generation.
 *
 * Every module of a program watches its global declarations, so a comparison
 * per module would cost their product.
 *
 * 1. Deliver four modules that share two declarations, and require two comparisons
 *    and an untainted snapshot.
 * 2. Deliver them from a generation with other evidence, and require two more
 *    comparisons and a tainted snapshot.
 *
 * @evidence contracts/testing.md#behavioral-verification Count real baseline comparisons across distinct module deliveries through notifyWatchInputs.
 * @evidence contracts/testing.md#independent-expectations Two shared declarations each need one comparison per generation.
 * @evidence contracts/testing.md#distinguishing-cases Changed evidence in a new generation must refute the key even after earlier successful deliveries.
 * @evidence contracts/testing.md#execution-ownership The fixture owns the temporary project and compiler cache.
 */
export function test_worker_compares_shared_inputs_once_per_generation(): void {
  const fixture = createCachedDeliveryUnitFixture();
  try {
    const root = fixture.good.projectRoot;
    const project = resolveProjectView({ projectRoot: root });
    const shared = ["src/shared1.d.ts", "src/shared2.d.ts"];
    for (const file of shared) {
      fs.writeFileSync(path.join(root, file), fixture.source);
      fixture.good.inputHashes[file] = fixture.good.inputHashes["src/main.ts"]!;
    }
    const run = prepareSnapshot(root);
    computeProjectFingerprint({ projectRoot: root, runId: run });
    let comparisons = 0;
    const recorder = createSnapshotRecorder(run, (evidence, baseline) => {
      if (
        shared.some((name) => evidence.identity.endsWith(path.basename(name)))
      )
        ++comparisons;
      return watchInputEvidenceMatchesBaseline(evidence, baseline);
    });
    const deliver = () => {
      const result: ITtscCompilerTransformation.ISuccess = {
        ...fixture.good.result,
        graph: { edges: {}, configs: [], globals: shared },
      };
      const cached = { ...fixture.good, result };
      for (let i = 0; i < 4; i++) {
        const hooks = {
          reuseWatchInputs: true as const,
          addWatchFiles: (
            inputs: Parameters<typeof recorder.recordMany>[0]["inputs"],
          ) => recorder.recordMany({ project, inputs }),
        };
        notifyWatchInputs(hooks, cached, path.join(root, "src", i + ".ts"), {
          consulted: [],
          tsconfig: fixture.good.tsconfig!,
          filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
        });
      }
    };
    deliver();
    assert.equal(comparisons, 2);
    assert.equal(readSnapshotState(root)?.tainted, false);
    fixture.good.inputHashes[shared[0]!] = "0".repeat(64);
    deliver();
    assert.equal(comparisons, 4);
    assert.equal(readSnapshotState(root)?.tainted, true);
  } finally {
    fixture.dispose();
  }
}
