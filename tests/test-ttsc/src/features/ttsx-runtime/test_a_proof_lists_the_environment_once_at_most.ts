import assert from "node:assert/strict";
import path from "node:path";

import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the proof of a build lists the variables of the environment once at
 * most, however many of them the build read.
 *
 * On Windows a name has no fixed letter case, so a variable is looked for among
 * all of them. One listing for each recorded name would grow with both numbers
 * in every warm run.
 *
 * 1. Record eight variables of a build, some of them unset.
 * 2. Prove the build with the same environment, and count its listings.
 *
 * @evidence contracts/testing.md#behavioral-verification The production proof reads the recorded variables, and a forwarding view of the environment counts the listings.
 * @evidence contracts/testing.md#independent-expectations One listing answers every name on Windows, and elsewhere each name is read directly.
 * @evidence contracts/testing.md#distinguishing-cases The proof holds, so every recorded name was asked for before it ended.
 * @evidence contracts/testing.md#execution-ownership An in-process unit; the environment is supplied, and no process starts.
 */
export function test_a_proof_lists_the_environment_once_at_most(): void {
  const root = TestProject.tmpdir("ttsx-environment-proof-");
  const environmentInputs: Record<string, string | null> = {};
  const values: NodeJS.ProcessEnv = {};
  for (let i = 0; i < 8; i++) {
    const set = i % 2 === 0;
    environmentInputs[`TTSC_TEST_TRACKED_${i}`] = set ? "on" : null;
    if (set) values[`TTSC_TEST_TRACKED_${i}`] = "on";
  }
  let listings = 0;
  const environment = new Proxy(values, {
    ownKeys(target) {
      ++listings;
      return Reflect.ownKeys(target);
    },
  });
  const proven = RuntimeInputProof.holds(
    {
      diagnostics: [],
      environmentInputs,
      graph: {
        configs: [],
        edges: {},
        globals: [],
        inputObservations: {},
        useCaseSensitiveFileNames: true,
      },
      status: 0,
      stderr: "",
      stdout: "",
    },
    root,
    path.join(root, "emit"),
    environment,
  );
  assert.equal(proven, true);
  assert.ok(
    listings <= (process.platform === "win32" ? 1 : 0),
    `${listings} listings`,
  );
}
