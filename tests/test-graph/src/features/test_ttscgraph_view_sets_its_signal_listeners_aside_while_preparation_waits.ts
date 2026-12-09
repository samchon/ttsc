import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies the graph viewer's termination listeners step aside while its
 * preparation waits for another process, so a signal then ends it at once.
 *
 * The viewer installed SIGINT and SIGTERM listeners with process.on and then
 * prepared synchronously: capability discovery can wait up to ten minutes for
 * another process's source plugin build. A listener runs only when the event
 * loop turns, and the shared waits set aside only listeners held through
 * HeldTerminationSignals, so the viewer ignored a signal for that long.
 *
 * 1. Start the real viewer on an ephemeral port in a child process.
 * 2. Run the shared sleep a plugin build wait runs: the viewer's two listeners
 *    are installed before it, aside right after it, and back once the event
 *    loop turned.
 *
 * @evidence contracts/testing.md#behavioral-verification The authored viewer entry installs its own listeners and the production sleep that waitForPluginBinary and the plugin build lock run sets them aside; process.listeners is Node's own record of what a signal would reach.
 * @evidence contracts/testing.md#independent-expectations Two listeners, SIGINT and SIGTERM, follow from the viewer's documented Ctrl+C and termination handling, not from the code under test.
 * @evidence contracts/testing.md#distinguishing-cases The listeners are counted before the wait, right after it and after the event loop turns, so a viewer holding them with process.on, or one that never gets them back, fails a different count.
 * @evidence contracts/testing.md#execution-ownership The test owns its project below the checkout's ignored `.cache` and one child that ends before the viewer's preparation starts, so no producer runs; the project is removed in finally.
 */
export function test_ttscgraph_view_sets_its_signal_listeners_aside_while_preparation_waits(): void {
  // 1. A viewer of a plain project, in its own process.
  const project = TestProject.physicalPath(
    TestProject.tmpdir(
      "ttsc-graph-view-signals-",
      path.join(TestProject.WORKSPACE_ROOT, ".cache"),
    ),
  );
  try {
    fs.writeFileSync(
      path.join(project, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { types: [] }, include: ["src"] }),
    );
    const source = (relative: string): string =>
      fileURLToPath(
        new URL(`../../../../packages/${relative}`, import.meta.url),
      );
    const result = childProcess.spawnSync(
      process.execPath,
      [
        "--import",
        new URL("../../../../config/register-unit-loader.mjs", import.meta.url)
          .href,
        fileURLToPath(
          new URL(
            "../../fixtures/view-held-signals/viewer.cjs",
            import.meta.url,
          ),
        ),
      ],
      {
        env: {
          ...process.env,
          PROJECT: project,
          SLEEP_MODULE: source("ttsc/src/internal/OwnedSynchronousProcess.ts"),
          TTSC_GRAPH_BINARY: process.execPath,
          VIEW_MODULE: source("graph/src/view.ts"),
        },
        encoding: "utf8",
        timeout: 60_000,
      },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);

    // 2. Aside while the wait runs, back once the loop turns.
    assert.deepEqual(JSON.parse(result.stdout), {
      installed: 2,
      waiting: 0,
      turned: 2,
    });
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
}
