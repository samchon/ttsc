import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { WorkspaceProjectWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/WorkspaceProjectWatch";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a delegated project's lost project-input root reaches the launcher.
 *
 * Each delegated workspace project owns its own watch topology. When that
 * topology stops observing a root, the launcher must print the loss as it does
 * for the consumer's own topology; otherwise the delegated lane goes dark with
 * no message.
 *
 * 1. Reach a consumer that delegates one project and let its watch register.
 * 2. Report two unobserved roots from that project's topology and require the same
 *    roots, in order, at the launcher callback.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives the real WorkspaceProjectWatch.checksAsync with an injected session and topology, then raises the delegated topology's own unavailable callback and observes the launcher callback.
 * @evidence contracts/testing.md#independent-expectations The reported roots are authored literals built from the TestProject directory, not read from WorkspaceProjectWatch state.
 * @evidence contracts/testing.md#distinguishing-cases The delegated project registers exactly one topology, and only the unavailable callback is raised, so a forwarded change or error cannot satisfy the assertion.
 * @evidence contracts/testing.md#execution-ownership Unit test discovered once under src/features/watch; the session and topology are in-memory fakes supplied through Operations, with no compiler, native process or OS watcher.
 */
export async function test_workspace_project_watch_reports_unobserved_project_input_roots(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-watch-unavailable-"),
  );
  const consumer = path.join(root, "tsconfig.json");
  const delegated = path.join(root, "packages", "api", "tsconfig.json");
  fs.mkdirSync(path.dirname(delegated), { recursive: true });
  fs.writeFileSync(consumer, "{}");
  fs.writeFileSync(delegated, "{}");

  const topologies: WatchTopologyWorkerProtocol.Callbacks[] = [];
  const reported: Array<readonly string[]> = [];
  const watch = new WorkspaceProjectWatch(
    {},
    {
      onChange: () => {},
      onError: (location, error) => {
        throw new Error(`unexpected watch error on ${location}`, {
          cause: error,
        });
      },
      onFailure: (error) => {
        throw new Error("unexpected terminal watch failure", { cause: error });
      },
      onProjectInputWatchUnavailable: (roots) => reported.push([...roots]),
    },
    {
      check: () => {
        throw new Error("the asynchronous cycle runs no one-shot check");
      },
      checkAsync: async () => {
        throw new Error("the asynchronous cycle uses its resident session");
      },
      createSession: () => ({
        close: async () => {},
        run: async () => ({
          diagnostics: [],
          status: 0,
          stderr: "",
          stdout: "",
        }),
      }),
      createTopology: (_options, callbacks) => {
        topologies.push(callbacks);
        return {
          beginBuild: () => 0,
          close: async () => {},
          endBuild: () => {},
          followUnresolvedImports: async () => {},
          membershipRevision: 0,
          refresh: async () => {},
          setDescriptorInputs: async () => {},
          setExtraInputs: async () => {},
          setProjectInputs: async () => {},
          flushNotifications: async () => {},
          whenIdle: async () => {},
        };
      },
    },
  );
  try {
    await watch.checksAsync()(consumer, [delegated]);
    assert.equal(topologies.length, 1, "the delegated project registers");

    const lost = [path.join(root, "docs"), path.join(root, "schemas")];
    topologies[0]!.onProjectInputWatchUnavailable?.(lost);
    assert.deepEqual(
      reported,
      [lost],
      "a delegated project's unobserved roots must reach the launcher",
    );
  } finally {
    await watch.close();
  }
}
