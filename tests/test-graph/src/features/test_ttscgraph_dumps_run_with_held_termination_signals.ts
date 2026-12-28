import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { IGraphHost } from "../../../../packages/graph/src/internal/IGraphHost";
import { launchGraph } from "../../../../packages/graph/src/internal/launchGraph";
import { loadGraph } from "../../../../packages/graph/src/model/loadGraph";
import { HeldTerminationSignals } from "../../../../packages/ttsc/src/system/process/HeldTerminationSignals";
import { TestProject } from "../../../utils/src/TestProject";
import { serveContract } from "./internal/graphContract";
import { settle, suppliedGraphHost } from "./internal/suppliedGraphHost";

const PRODUCER = path.resolve("/producer/ttscgraph");

/**
 * Verifies the loader, the dump command and the viewer run the producer with
 * the held termination listeners, also after a wait set them aside.
 *
 * The search for artifact publishers can wait for a plugin build of another
 * process. A signal then ends this process at once, so nothing temporary may
 * exist yet. The producer runs after that wait. An interrupt without the
 * listeners would end the launcher and leave its files behind.
 *
 * 1. Hold a SIGINT listener. On each path, let the search wait and read the
 *    listener and the temporary directory.
 * 2. Where the producer would start, read both again.
 * 3. After the path ended, require the listener installed once and no file left.
 *
 * @evidence contracts/testing.md#behavioral-verification The real launcher and loader run over a supplied machine; Node's own list of listeners and the temporary directory are read at the wait, at the producer and at the end.
 * @evidence contracts/testing.md#independent-expectations process.listeners is Node's record of what a signal reaches, and the counts are written out. The dump command captures nothing, because it hands its streams through.
 * @evidence contracts/testing.md#distinguishing-cases The search finds no publisher, so no earlier child wait brings the listener back for the producer. The producer answers, refuses and fails to start on every path, and each path is entered after its own wait.
 * @evidence contracts/testing.md#execution-ownership Everything runs in this process with supplied programs and no signal. The hold and the temporary directory are released in finally.
 */
export async function test_ttscgraph_dumps_run_with_held_termination_signals(): Promise<void> {
  const failures = new TestFailureLedger();
  const temporary = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-held-"),
  );
  const cwd = path.join(temporary, "project");
  fs.mkdirSync(cwd);
  const dump = JSON.stringify(serveContract().steps[0]!.dump);
  const listener = (): void => undefined;
  /** The held listeners installed now, and the files beside the project. */
  const state = (): [listeners: number, files: number] => [
    process.listeners("SIGINT").filter((entry) => entry === listener).length,
    fs.readdirSync(temporary).length - 1,
  ];
  const release = HeldTerminationSignals.hold("SIGINT", listener);
  try {
    for (const [name, captures, run] of [
      [
        "loader",
        1,
        async (host: IGraphHost) => {
          try {
            loadGraph({ cwd }, host);
          } catch {
            // What a failed producer says is another case's subject.
          }
        },
      ],
      [
        "dump",
        0,
        async (host: IGraphHost) => launchGraph(["dump", "--cwd", cwd], host),
      ],
      [
        "view",
        1,
        async (host: IGraphHost, statuses: readonly number[]) => {
          launchGraph(["view", "--cwd", cwd, "--no-open"], host);
          // Without its page the viewer ends once it has its graph.
          while (statuses.length === 0) await settle(1);
        },
      ],
    ] as const)
      for (const [ending, answer] of [
        ["answers", { stdout: dump }],
        ["refuses", { status: 3, stderr: "no such config" }],
        ["does not start", { error: new Error("spawnSync ENOENT") }],
      ] as const)
        await failures.rowAsync(`${name}: the producer ${ending}`, async () => {
          const seen: unknown[] = [];
          const machine = suppliedGraphHost({
            temporary,
            env: { TTSC_GRAPH_BINARY: PRODUCER },
            run: ({ binary }) => {
              seen.push([binary, ...state()]);
              return answer;
            },
          });
          await run(
            {
              ...machine.host,
              discover: () => {
                HeldTerminationSignals.wait(
                  new Int32Array(new SharedArrayBuffer(4)),
                  0,
                  0,
                  1,
                );
                seen.push(["the wait", ...state()]);
                return {
                  status: "resolved",
                  plugins: [],
                  isCurrent: () => true,
                };
              },
            },
            machine.statuses,
          );
          assert.deepEqual(seen, [
            ["the wait", 0, 0],
            [PRODUCER, 1, captures],
          ]);
          await settle();
          assert.deepEqual(state(), [1, 0]);
        });
  } finally {
    release();
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  failures.throwIfFailed("a dump ran without the held termination listeners");
}
