import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { notifyFailedGenerationInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyFailedGenerationInputs";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";

/**
 * Verifies a failed compile that reports no input still hands its selected
 * config to the host.
 *
 * The host runs a failed module again when one of its watched files moves. A
 * failure can come before the compiler lists anything, and an edit of the
 * config is then the usual repair.
 *
 * 1. Take the failure of a project whose envelope has no graph, no host input and
 *    no consulted config.
 * 2. Assert one handoff with that config alone and its current state.
 *
 * @evidence contracts/testing.md#behavioral-verification notifyFailedGenerationInputs runs over the authored envelope and a real config file.
 * @evidence contracts/testing.md#independent-expectations The config was read to start the compile, so it is an input whatever the compiler says. Node hashes its bytes apart from the product.
 * @evidence contracts/testing.md#distinguishing-cases Every optional list is absent, so no other source of inputs can supply the config.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler runs.
 */
export function test_a_failed_envelope_hands_over_its_selected_config(): void {
  const fixture = createCachedDeliveryUnitFixture();
  try {
    const root = path.dirname(path.dirname(fixture.file));
    const tsconfig = path.join(root, "tsconfig.json");
    const handoffs: {
      failed: boolean | undefined;
      inputs: { evidence: unknown; file: string }[];
    }[] = [];
    notifyFailedGenerationInputs(
      {
        addWatchFiles: (inputs, failed) =>
          handoffs.push({
            failed,
            inputs: inputs.map(({ evidence, file }) => ({
              evidence: {
                missing: evidence?.missing,
                state: evidence?.state,
              },
              file,
            })),
          }),
      },
      {
        authority: GenerationAuthority.INCOMPLETE,
        inputHashes: {},
        membershipPolicy: fixture.good.membershipPolicy,
        projectRoot: root,
        result: { type: "failure", typescript: {}, diagnostics: [] },
        tsconfig,
      },
      fixture.file,
      {
        consulted: [],
        filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
        tsconfig,
      },
    );
    assert.deepEqual(handoffs, [
      {
        failed: true,
        inputs: [
          {
            evidence: {
              missing: false,
              state: {
                codec: "host",
                hash: createHash("sha256")
                  .update(fs.readFileSync(tsconfig))
                  .digest("hex"),
              },
            },
            file: tsconfig,
          },
        ],
      },
    ]);
  } finally {
    fixture.dispose();
  }
}
