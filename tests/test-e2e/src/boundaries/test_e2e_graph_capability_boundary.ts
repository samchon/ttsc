import { TestProject } from "@ttsc/testing";
import path from "node:path";

import { case_capability_worker_environment_preserves_runtime_authority } from "../features/graph/scenes/case_capability_worker_environment_preserves_runtime_authority";
import { FixtureFiles } from "../internal/FixtureFiles";

/**
 * Verifies the installed SDK's capability worker adopts the caller environment.
 *
 * 1. Place the dependency-free fixture under the selected compiler project.
 * 2. Run the real worker against all environment and freshness transitions.
 * 3. Require the original resolver's close acknowledgement.
 *
 * @evidence contracts/testing.md#behavioral-verification The existing actor loads the installed SDK export, sends resolution and freshness requests to its real worker, and joins the original resolver.
 * @evidence contracts/testing.md#independent-expectations The fixture's empty package declares no plugins. Its literal environment names and values distinguish Windows aliases from POSIX names and define the expected freshness of each answer.
 * @evidence contracts/testing.md#distinguishing-cases An admitted unchanged proof, invalidation, restored proof, blank option and relative runtime contrasts remain independent requests within the same SDK worker.
 * @evidence contracts/testing.md#execution-ownership The candidate invokes the original capability scene with an isolated fixture inside the verified compiler project and the actual installed entry module.
 * @evidence contracts/e2e.md#necessary-boundary SDK module resolution, live worker adoption and opaque currentness RPC depend on the installed Node and compiler runtimes.
 * @evidence contracts/e2e.md#shared-execution The packed SDK and selected compiler already exist. One capability actor and one worker run every environment row, without building a plugin.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The nested fixture keeps independent config and package metadata. The worker actor owns environment mutations. If closure remains unconfirmed, fixture and SDK retention pass to their existing owners.
 * @evidence contracts/e2e.md#preserved-coverage The original capability actor executes every legacy freshness, alias and close assertion against the installed SDK without opening the shared E2E workspace.
 */
export function test_e2e_graph_capability_boundary(options: {
  project: string;
  sdkModule: string;
  retain(reason: string): void;
}): void {
  const root = TestProject.tmpdir("graph-capability-", options.project);
  TestProject.writeFiles(
    path.join(root, "tools", "capability-environment"),
    FixtureFiles.read("shared/tools/capability-environment"),
  );
  case_capability_worker_environment_preserves_runtime_authority(
    { root, cache: path.join(root, "cache") },
    options.sdkModule,
    (reason) => {
      TestProject.retainTemporaryDirectory(root, reason);
      options.retain(reason);
    },
  );
}
