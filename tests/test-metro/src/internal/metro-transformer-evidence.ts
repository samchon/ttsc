import assert from "node:assert/strict";
import path from "node:path";

import {
  type TransformEvidence,
  buildTransformEvidence,
  runWithTransformEvidence,
} from "../../../../packages/metro/src/core/transformEvidence";
import { TestMetroRuntime } from "./metro-runtime";

/**
 * Verifies the Babel transformer records explicit evidence even when a file
 * bypasses the ttsc pass.
 *
 * 1. Run a JavaScript delivery through a fresh transformer inside one evidence
 *    slot with an echoing fake upstream.
 * 2. Assert the upstream still receives the unchanged source.
 * 3. Assert the slot received the versioned empty evidence value instead of
 *    leaving the worker wrapper to synthesize a missing record.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls packages/metro/src/transformer transform for a JavaScript file inside production runWithTransformEvidence and asserts the upstream echo plus explicit empty evidence in the call slot.
 * @evidence contracts/testing.md#independent-expectations The source is forwarded unchanged to the fake upstream, and the expected empty evidence is the authored protocol value version 1 with empty inputs and environment.
 * @evidence contracts/testing.md#distinguishing-cases A pass-through JavaScript delivery with no ttsc inputs contrasts with transformed TypeScript evidence owned by the cross-restart cache regression.
 * @evidence contracts/testing.md#execution-ownership Unit layer: calls the authored transformer and evidence context in-process with a fake CommonJS upstream; no native compile, consumer install or Metro host starts.
 */
export async function assertTransformerRecordsEvidenceForPassthroughFiles(): Promise<void> {
  const src = "export const value = 1;\n";
  const filename = path.join("/workspace/app", "src", "app.js");
  await TestMetroRuntime.withTransformerEnv(
    { upstreamTransformer: TestMetroRuntime.fakeUpstreamPathOnDisk() },
    async (mod) => {
      const slot: { evidence?: TransformEvidence } = {};
      const result = (await runWithTransformEvidence(slot, () =>
        mod.transform({ filename, options: {}, src }),
      )) as { ast: Record<string, unknown> };
      assert.equal(result.ast.__fakeUpstream, true);
      assert.equal(result.ast.src, src);
      assert.deepEqual(
        slot.evidence,
        buildTransformEvidence(undefined, undefined, false),
      );
    },
  );
}
