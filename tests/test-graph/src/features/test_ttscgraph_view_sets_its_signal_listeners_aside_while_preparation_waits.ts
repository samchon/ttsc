import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runView } from "../../../../packages/graph/src/view";
import { OwnedSynchronousProcess } from "../../../../packages/ttsc/src/internal/OwnedSynchronousProcess";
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
 * 1. Start the viewer on an ephemeral port in this process.
 * 2. Run the shared sleep a plugin build wait runs: the viewer's two listeners are
 *    installed before it, aside right after it, and back once the event loop
 *    turned.
 * 3. Call its interrupt listener before preparation starts: the viewer closes its
 *    server, releases both listeners and leaves the interrupt status.
 *
 * @evidence contracts/testing.md#behavioral-verification The authored viewer installs its own listeners and the production sleep that waitForPluginBinary and the plugin build lock run sets them aside; process.listeners is Node's own record of what a signal would reach.
 * @evidence contracts/testing.md#independent-expectations Two listeners, SIGINT and SIGTERM, and status 130 follow from the viewer's documented Ctrl+C and termination handling, not from the code under test.
 * @evidence contracts/testing.md#distinguishing-cases The listeners are counted before the wait, right after it, after the event loop turns and after the interrupt, so a viewer holding them with process.on, one that never gets them back and one that keeps them each fail a different count.
 * @evidence contracts/testing.md#execution-ownership The test calls the viewer in process and sends no signal. The interrupt precedes the viewer's preparation, so no producer runs; the test joins the server's close, then restores the exit status and environment and removes its project.
 */
export async function test_ttscgraph_view_sets_its_signal_listeners_aside_while_preparation_waits(): Promise<void> {
  const project = TestProject.tmpdir("ttsc-graph-view-signals-");
  const signals = ["SIGINT", "SIGTERM"] as const;
  const before = new Set(
    signals.flatMap((signal) => process.listeners(signal)),
  );
  const held = () =>
    signals.flatMap((signal) =>
      process.listeners(signal).filter((listener) => !before.has(listener)),
    );
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  const binary = process.env.TTSC_GRAPH_BINARY;
  const status = process.exitCode;
  try {
    fs.writeFileSync(path.join(project, "tsconfig.json"), "{}");

    // 1. A viewer of a plain project. The producer it names is never started.
    process.env.TTSC_GRAPH_BINARY = process.execPath;
    assert.equal(
      runView(["--cwd", project, "--port", "0", "--no-open"]),
      undefined,
    );

    // 2. Aside while the wait runs, back once the loop turns. The listener is
    // called in that same turn, before the preparation the viewer queued.
    const installed = held();
    OwnedSynchronousProcess.sleep(1);
    const waiting = held().length;
    const turned = await new Promise<number>((resolve) =>
      setImmediate(() => {
        const count = held().length;
        installed[0]?.("SIGINT", 2);
        resolve(count);
      }),
    );
    assert.deepEqual(
      { installed: installed.length, waiting, turned },
      { installed: 2, waiting: 0, turned: 2 },
    );

    // 3. The interrupt ends the viewer.
    while (held().length !== 0) await turn();
    assert.equal(process.exitCode, 130);
  } finally {
    process.exitCode = status;
    if (binary === undefined) delete process.env.TTSC_GRAPH_BINARY;
    else process.env.TTSC_GRAPH_BINARY = binary;
    fs.rmSync(project, { recursive: true, force: true });
  }
}
