import fs from "node:fs";
import path from "node:path";

import type { TtscBuildResult } from "../../../../packages/ttsc/src/structures/internal/TtscBuildResult";

/**
 * The facts a runtime build's reuse depends on, for an assertion message.
 *
 * A later run reuses a runtime build only when the earlier one recorded a proof
 * its inputs still satisfy. When reuse is missing, these facts name what
 * withheld it: an incomplete observation, a proof failure, an environment read
 * or a store with no record.
 *
 * @param result The earlier build whose record a later run should reuse.
 * @param store The runtime store the build publishes into.
 */
export const runtimeBuildProofFacts = (
  result: TtscBuildResult,
  store: string,
): string =>
  JSON.stringify(
    {
      status: result.status,
      checkFailed: result.checkFailed,
      processCompletedNormally: result.processCompletedNormally,
      observationsComplete: result.observationsComplete,
      emittedSourceProofFailures: result.emittedSourceProofFailures,
      inputProofFailures: result.graph?.inputProofFailures,
      inputObservations:
        result.graph?.inputObservations === undefined
          ? undefined
          : Object.keys(result.graph.inputObservations).length,
      environmentInputs: result.environmentInputs,
      hostInputs: result.hostInputs,
      store: listStore(store),
      stderr: result.stderr,
    },
    null,
    2,
  );

const listStore = (directory: string): string[] => {
  try {
    return fs
      .readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path.relative(directory, path.join(entry.parentPath, entry.name)),
      )
      .sort();
  } catch (error) {
    return [String(error)];
  }
};
