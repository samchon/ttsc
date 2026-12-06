import { TestProject } from "@ttsc/testing";
import path from "node:path";

import { deadCompilerClaimCorpus } from "../batch/deadCompilerClaimCorpus";

/**
 * Verifies an interrupted native compiler claim can be recovered in isolation.
 *
 * 1. Stage the original claim fixture and its actual native producer.
 * 2. Run the holder and successor through the shared claim corpus.
 * 3. Retain both the project and configured shared cache on unresolved ownership.
 *
 * @evidence contracts/testing.md#behavioral-verification The original corpus launches the actual native holder and waits for independently acquired retirement before admitting the successor.
 * @evidence contracts/testing.md#independent-expectations The original fixture supplies literal transformed output, an observed owner-token transition and three distinct native invocations.
 * @evidence contracts/testing.md#distinguishing-cases The interrupted holder, preserved residual claim, two completed successor epochs and released final claim retain their original controls.
 * @evidence contracts/testing.md#execution-ownership The Windows candidate compatibility runner awaits this case independently of Metro and emits a required receipt.
 * @evidence contracts/e2e.md#necessary-boundary Controlled actual native holder death and successor publication require both real workers and original kernel lifetime observations.
 * @evidence contracts/e2e.md#shared-execution One isolated fixture and existing shared Go/plugin cache serve all three native invocations without preparing a full Metro workspace.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The project and cache remain allocated when the original corpus refuses restoration or reuse. The existing test project owner releases settled allocations at exit.
 * @evidence contracts/e2e.md#preserved-coverage Preserves the dead-claim assertions under compiler.native-claim-recovery with the original source fixtures. Independent Metro transport and adapter checks live under metro.worker-session-records, metro.compiler-project-roots and metro.workspace-corpus.
 */
export async function case_compiler_dead_claim(): Promise<void> {
  const allocated = TestProject.tmpdir("ttsc-compiler-dead-claim-");
  const root = TestProject.physicalPath(allocated);
  TestProject.copyDirectory(
    path.join(
      import.meta.dirname,
      "../../fixtures/shared/tools/native-dead-claim",
    ),
    root,
  );
  TestProject.copyDirectory(
    path.join(
      TestProject.WORKSPACE_ROOT,
      "packages/unplugin/test/fixtures/native-transform-producer",
    ),
    path.join(root, "native-producer"),
  );
  await deadCompilerClaimCorpus({
    root,
    cache: TestProject.sharedPluginCache(),
    retain: (reason) => {
      TestProject.retainTemporaryDirectory(allocated, reason);
      TestProject.retainSharedPluginCache(reason);
    },
  });
}
