import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { OwnedSynchronousProcess } from "../../../../../packages/ttsc/src/internal/OwnedSynchronousProcess";
import { spawnSyncWithLowDescriptors } from "../../../../../packages/ttsc/src/internal/spawnSyncWithLowDescriptors";
import { PluginBuildLockProtocol } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildLockProtocol";
import { spawnGoTool } from "../../../../../packages/ttsc/src/plugin/internal/source/spawnGoTool";
import { HeldTerminationSignals } from "../../../../../packages/ttsc/src/system/process/HeldTerminationSignals";
import { runSynchronously } from "../../../../../packages/ttsc/src/system/process/runSynchronously";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies every synchronous wait for a child process runs with the held
 * termination listeners, also right after a lock wait set them aside.
 *
 * A terminal interrupt ends the child and with it the wait, and then the
 * listeners clean up. Without them the interrupt ends the launcher by the
 * default action and leaves its run behind (samchon/ttsc#2077).
 *
 * 1. Hold a SIGINT listener. Before each kind of child wait, sleep through the
 *    plugin build lock's wait and require the listener aside.
 * 2. In the place of the child, require the listener installed exactly once, and
 *    the one command that wait launches.
 * 3. After the event loop turned, require it still installed exactly once.
 *
 * @evidence contracts/testing.md#behavioral-verification The production command with files, low-descriptor broker, Go tool and piped question run up to the point where the child starts; the task's own command relay stands there and reads Node's listeners.
 * @evidence contracts/testing.md#independent-expectations process.listeners is Node's own record of what a signal reaches, and one hold means one listener.
 * @evidence contracts/testing.md#distinguishing-cases Each child wait follows its own lock wait, so one that restores the listeners cannot hide another that does not, and the Go tool is launched by the rules of either system, directly and through a command wrapper; the count shows a second installation.
 * @evidence contracts/testing.md#execution-ownership The relay answers in place of every child, so no process starts; the hold is released in finally.
 */
export async function test_child_waits_run_with_held_termination_signals(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-held-child-");
  const listener = (): void => undefined;
  const installed = (): number =>
    process.listeners("SIGINT").filter((entry) => entry === listener).length;
  const release = HeldTerminationSignals.hold("SIGINT", listener);
  const wrapper = path.join(root, "go.cmd");
  fs.writeFileSync(wrapper, "@echo off\n");
  const output = {
    stdout: path.join(root, "stdout"),
    stderr: path.join(root, "stderr"),
  };
  const command = { deadlineMs: "none", origin: "unit" } as const;
  try {
    for (const [name, wait, expected] of [
      [
        "command with files",
        () =>
          runSynchronously("tool", [], {
            ...command,
            output: {
              stderrFd: -1,
              stderrPath: output.stderr,
              stdoutFd: -1,
              stdoutPath: output.stdout,
            },
          }),
        "tool",
      ],
      [
        "low-descriptor broker",
        () => spawnSyncWithLowDescriptors("tool", [], {}, output),
        process.execPath,
      ],
      ...(
        [
          ["linux", "/go/bin/go", "/go/bin/go"],
          ["win32", "C:\\go\\bin\\go.exe", "C:\\go\\bin\\go.exe"],
          ["win32", wrapper, "C:\\cmd.exe"],
        ] as const
      ).map(
        ([platform, binary, started]) =>
          [
            `Go tool ${binary}`,
            () =>
              spawnGoTool(binary, ["version"], {
                encoding: "utf8",
                env: { COMSPEC: "C:\\cmd.exe" },
                platform,
              }),
            started,
          ] as const,
      ),
      [
        "piped question",
        () => runSynchronously("question", [], { ...command, output: "pipes" }),
        "question",
      ],
    ] as const) {
      const launched: string[] = [];
      OwnedSynchronousProcess.run(
        {
          cancel: new SharedArrayBuffer(4),
          launch: (started) => {
            launched.push(started);
            assert.equal(installed(), 1, `${name}: the child wait`);
            return {
              output: [null, "", ""],
              pid: 1,
              signal: null,
              status: 0,
              stderr: "",
              stdout: "",
            };
          },
        },
        () => {
          PluginBuildLockProtocol.sleepSync(1);
          assert.equal(installed(), 0, `${name}: the lock wait before it`);
          wait();
        },
      );
      assert.deepEqual(launched, [expected], name);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(installed(), 1, `${name}: after the loop turned`);
    }
  } finally {
    release();
  }
  assert.equal(installed(), 0);
}
