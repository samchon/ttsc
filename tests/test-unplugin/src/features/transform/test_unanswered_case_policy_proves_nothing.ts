import assert from "node:assert/strict";
import path from "node:path";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { failedGenerationEnvironmentChanged } from "../../../../../packages/unplugin/src/core/transform/generation/failedGenerationEnvironmentChanged";
import { graphReplayProof } from "../../../../../packages/unplugin/src/core/transform/generation/graphReplayProof";
import { captureWatchInputBaselines } from "../../../../../packages/unplugin/src/core/transform/watch/captureWatchInputBaselines";
import { captureWatchInputFileBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/captureWatchInputFileBaseline";
import { PERMISSIVE_PROJECT_MEMBERSHIP_POLICY } from "../../../../../packages/unplugin/src/core/tsconfig/PERMISSIVE_PROJECT_MEMBERSHIP_POLICY";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a path whose directory cannot tell its case policy yields no proof
 * and ends no build.
 *
 * On Windows a system command answers the policy, and it can pass its deadline.
 * The name of an absent file then has no identity. The caller has to read the
 * file again, but the build must go on.
 *
 * 1. Refuse the case policy and ask each reader about an absent file.
 * 2. Require an answer that says nothing is known, and no exception.
 * 3. Answer the policy and require the known answer from the same readers.
 *
 * @evidence contracts/testing.md#behavioral-verification Each reader runs whole over a real directory, with the case policy as the only supplied operation.
 * @evidence contracts/testing.md#independent-expectations Without the policy nobody can tell whether two spellings name one file, so no proof can exist. With it, the absent file is known to be absent.
 * @evidence contracts/testing.md#distinguishing-cases The refused and the answered policy differ in nothing else, and give a different answer for every reader.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. No system command starts.
 */
export function test_unanswered_case_policy_proves_nothing(): void {
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(
    TestProject.createProject({ "src/main.ts": "export {};\n" }),
  );
  const absent = path.join(root, "src", "absent.ts");
  const ask = (caseSensitive: () => boolean) => {
    const filesystem = transformFilesystem(
      createTtscTransformCache({ caseSensitive }),
    );
    const cached: TtscCachedProjectTransform = {
      authority: GenerationAuthority.INCOMPLETE,
      inputHashes: {},
      membershipPolicy: PERMISSIVE_PROJECT_MEMBERSHIP_POLICY,
      projectRoot: root,
      result: { type: "failure", diagnostics: [], typescript: {} },
      sourceHashes: {},
      tsconfig: path.join(root, "tsconfig.json"),
    };
    TRANSFORM_RESULT_FILESYSTEM.set(cached.result, filesystem);
    return {
      baseline: captureWatchInputBaselines([absent], filesystem).get(absent)
        ?.stat,
      file: captureWatchInputFileBaseline(absent, filesystem)?.fileExists,
      moved: failedGenerationEnvironmentChanged(
        {
          cached,
          declaredInputs: undefined,
          inputStates: new Map(),
          projectInputHashes: { "src/main.ts": "another content" },
          projectWalkComplete: true,
          projectWalkFailures: "",
        },
        { currentFile: absent, currentSource: "", filesystem },
      ),
      walked: graphReplayProof({
        external: { textHashes: new Map() },
        identities: createHostPathIdentityContext(filesystem),
        projectRoot: root,
        walk: {
          byteOrderMarked: new Set(),
          hashes: { "src/absent.ts": "digest" },
          unstableFiles: new Set(),
        },
      })(absent),
    };
  };
  ledger.row("no answer", () =>
    assert.deepEqual(
      ask(() => {
        throw Object.assign(new Error("deadline"), { code: "ETIMEDOUT" });
      }),
      {
        baseline: undefined,
        file: undefined,
        moved: false,
        walked: undefined,
      },
    ),
  );
  ledger.row("an answer", () =>
    assert.deepEqual(
      ask(() => true),
      {
        baseline: "missing",
        file: false,
        moved: true,
        walked: { codec: "bytes", hash: "digest", lends: true },
      },
    ),
  );
  ledger.throwIfFailed("an unanswered case policy was read as an answer");
}
