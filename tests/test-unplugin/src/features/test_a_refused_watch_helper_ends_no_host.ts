import assert from "node:assert/strict";

import { WATCH_BROKER } from "../../../../packages/unplugin/src/core/transform/tracker/broker/WATCH_BROKER";
import { getWatchBroker } from "../../../../packages/unplugin/src/core/transform/tracker/broker/getWatchBroker";
import { LINUX_WATCH_HELPER } from "../../../../packages/unplugin/src/core/transform/tracker/linux/LINUX_WATCH_HELPER";
import { getLinuxWatchHelper } from "../../../../packages/unplugin/src/core/transform/tracker/linux/getLinuxWatchHelper";
import { sendLinuxWatchHelper } from "../../../../packages/unplugin/src/core/transform/tracker/linux/sendLinuxWatchHelper";
import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";
import { supplyHelperProcess } from "../internal/watch-broker/supplyHelperProcess";

/**
 * Verifies a watch helper that the system refuses to start costs its watches
 * and nothing else.
 *
 * With no file descriptor left, `spawn` returns a child without an id or
 * streams and reports the error in a later turn. An error without a listener
 * ends the host, and a signal to a child without an id reaches the host's own
 * process group (samchon/ttsc#3626).
 *
 * 1. Refuse the start of the Windows and the macOS broker, and assert that the
 *    first throws its own error, that the second loses its watches, and that no
 *    signal is sent.
 * 2. Refuse the start of the Linux helper: assert that a request is declined, that
 *    its watch ends, and that the next watch starts the helper again.
 *
 * @evidence contracts/testing.md#behavioral-verification The two real openers run whole over a child as Node returns it, whose error is emitted in a later turn.
 * @evidence contracts/testing.md#independent-expectations Node's `spawn` returns before it creates the streams for `EMFILE` and `ENFILE`. An event emitter throws an `error` that has no listener.
 * @evidence contracts/testing.md#distinguishing-cases The three systems take different paths to the child. A shortage passes, so unlike a binary that cannot run it does not refuse the helper for good.
 * @evidence contracts/testing.md#execution-ownership One in-process unit that covers all platforms on every system. No process runs, and both process-wide holders are restored.
 */
export async function test_a_refused_watch_helper_ends_no_host(): Promise<void> {
  const broker = WATCH_BROKER.current;
  const helper = LINUX_WATCH_HELPER.current;
  const binary = "/supplied/refused-watch-helper";
  const ledger = new TestFailureLedger();
  const reported = () => new Promise((resolve) => setImmediate(resolve));
  /** Whether the later error of a child has a listener. */
  const heard = (processes: ReturnType<typeof supplyHelperProcess>): void => {
    for (const child of processes.children) {
      assert.notEqual(
        child.listenerCount("error"),
        0,
        "an error that nobody hears ends the host",
      );
      assert.equal(child.kills, 0, "a child without an id takes no signal");
    }
  };
  try {
    for (const platform of ["win32", "darwin"] as const) {
      WATCH_BROKER.current = undefined;
      const processes = supplyHelperProcess("refused");
      const start = () =>
        getWatchBroker({
          execPath: binary,
          fseventsBinding: () => "/supplied/fsevents.js",
          platform,
          resolveBinary: () => binary,
          spawn: processes.spawn,
          warnMissingBinding: () => assert.fail("the binding is supplied"),
        });
      let failed = false;
      ledger.row(platform, () => {
        if (platform === "win32")
          assert.throws(start, /has no protocol pipes/, "a refused start");
        else
          start().registrations.set(1, {
            drains: true,
            ready: () => undefined,
            sink: {
              event: () => undefined,
              failed: () => void (failed = true),
              gap: () => undefined,
              unattributed: () => undefined,
              unproven: () => undefined,
            },
            spellings: new Map(),
          });
      });
      ledger.row(`${platform} hears the error`, () => heard(processes));
      for (const child of processes.children)
        child.on("error", () => undefined);
      await reported();
      ledger.row(`${platform} keeps no broker`, () => {
        assert.equal(failed, platform === "darwin");
        assert.equal(WATCH_BROKER.current, undefined);
      });
    }

    LINUX_WATCH_HELPER.current = undefined;
    const processes = supplyHelperProcess("refused");
    const start = () =>
      getLinuxWatchHelper({
        resolveBinary: () => binary,
        spawn: processes.spawn,
      });
    let ended = false;
    ledger.row("linux", () => {
      const current = start();
      assert.ok(current);
      current.subscriptions.set(1, {
        end: () => void (ended = true),
        event: () => undefined,
        ready: () => undefined,
      });
      assert.equal(
        sendLinuxWatchHelper(current, { id: 1, op: "add", path: "/" }),
        false,
      );
    });
    ledger.row("linux hears the error", () => heard(processes));
    for (const child of processes.children) child.on("error", () => undefined);
    await reported();
    ledger.row("linux tries again", () => {
      assert.equal(ended, true, "its watch ends");
      assert.equal(LINUX_WATCH_HELPER.current, undefined);
      assert.ok(start(), "a shortage of descriptors refuses no binary");
      assert.equal(processes.children.length, 2);
    });
    for (const child of processes.children) child.on("error", () => undefined);
    await reported();
  } finally {
    WATCH_BROKER.current = broker;
    LINUX_WATCH_HELPER.current = helper;
    LINUX_WATCH_HELPER.refused.delete(binary);
  }
  ledger.throwIfFailed("a refused watch helper");
}
