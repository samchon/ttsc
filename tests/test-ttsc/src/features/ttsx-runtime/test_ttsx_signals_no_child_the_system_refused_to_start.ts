import assert from "node:assert/strict";

import { LauncherSignals } from "../../../../../packages/ttsc/src/launcher/internal/LauncherSignals";
import { ProcessTree } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessTree";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredLauncherSystem } from "../../internal/AuthoredLauncherSystem";
import { RefusedHostProcess } from "../../internal/RefusedHostProcess";

/**
 * Verifies the launcher signals no child that the system refused to start.
 *
 * Node returns such a child without a process id and reports the refusal in a
 * later turn. Until then the child looks as if it ran. A signal sent through
 * its handle reaches process id 0, the caller's own process group. A program
 * under `ttsc/register` that ends in the turn of the refused start would kill
 * its own shell pipeline (samchon/ttsc#3599).
 *
 * 1. Refuse the start of a worker on each platform, and stop it at once with and
 *    without waiting.
 * 2. Refuse the start of the program after the launcher received a signal.
 * 3. Require no signal, and an end once the refusal closed the child.
 *
 * @evidence contracts/testing.md#behavioral-verification The production stop and the production signal hold act on the child Node returns for a refused start; every signal they send is recorded.
 * @evidence contracts/testing.md#independent-expectations A process that never started can receive nothing, so the expected list is empty on every platform.
 * @evidence contracts/testing.md#distinguishing-cases Both entries of the stop, the forwarded signal, a POSIX group and Windows, with and without streams, are separate rows; a started child in the same state is signalled by the neighbouring cases.
 * @evidence contracts/testing.md#execution-ownership The operating system is passed in, so no process starts and no signal leaves the case.
 */
export async function test_ttsx_signals_no_child_the_system_refused_to_start(): Promise<void> {
  const refuse = (piped: boolean): RefusedHostProcess =>
    new RefusedHostProcess(
      Object.assign(new Error("spawn EMFILE"), { errno: -24 }),
      piped,
    );
  const ledger = new TestFailureLedger();
  for (const platform of ["linux", "darwin", "win32"] as const)
    for (const piped of [false, true]) {
      const row = `${platform}, ${piped ? "with" : "without"} streams`;
      const sent: unknown[] = [];
      const system: ProcessTree.System = {
        platform,
        spawn: () => {
          throw new Error("unused");
        },
        kill: (pid, signal) => sent.push([pid, signal]),
      };
      const settle = (): Promise<void> =>
        new Promise((resolve) => setImmediate(resolve));

      await ledger.rowAsync(`killSync, ${row}`, async () => {
        const worker = refuse(piped);
        worker.on("error", () => undefined);
        ProcessTree.killSync(worker.child, system);
        await settle();
        assert.deepEqual([worker.signals, sent], [[], []]);
      });
      await ledger.rowAsync(`stop, ${row}`, async () => {
        const worker = refuse(piped);
        worker.on("error", () => undefined);
        let closed = false;
        worker.once("close", () => {
          closed = true;
        });
        await ProcessTree.stop(worker.child, system);
        assert.equal(closed, true, "the stop ended before the child closed");
        assert.deepEqual([worker.signals, sent], [[], []]);
      });
      await ledger.rowAsync(`forwardTo, ${row}`, async () => {
        const launcher = new AuthoredLauncherSystem(undefined, platform);
        const signals = new LauncherSignals(launcher);
        launcher.receive(platform === "win32" ? "SIGBREAK" : "SIGTERM");
        const program = refuse(piped);
        program.on("error", () => undefined);
        signals.forwardTo(program.child);
        await settle();
        signals.dispose();
        assert.deepEqual(program.signals, []);
      });
    }
  ledger.throwIfFailed("a child that never started was signalled");
}
