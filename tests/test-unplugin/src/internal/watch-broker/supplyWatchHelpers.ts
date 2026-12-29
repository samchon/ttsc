import assert from "node:assert/strict";

import { WATCH_BROKER } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/WATCH_BROKER";
import { getWatchBroker } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/getWatchBroker";
import { LINUX_WATCH_HELPER } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/LINUX_WATCH_HELPER";
import { getLinuxWatchHelper } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/getLinuxWatchHelper";
import { supplyHelperProcess } from "./supplyHelperProcess";

/**
 * Install both watch helpers of this process over supplied processes, so a case
 * reads every request and plays every answer on any system. `dispose` gives the
 * process its own helpers back.
 */
export function supplyWatchHelpers() {
  const binary = "/supplied/ttsc-watch-openers";
  const broker = WATCH_BROKER.current;
  const helper = LINUX_WATCH_HELPER.current;
  /** Every reaction to an answer that a promise carries. */
  const turn = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));
  /** Take the requests a process received since the last call. */
  const requestsOf = (
    child: ReturnType<typeof supplyHelperProcess>["children"][0],
  ): object[] =>
    String(child.stdin.read() ?? "")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as object);
  /** Get the broker of a Windows host that starts its process this way. */
  const openBroker = (
    spawn: ReturnType<typeof supplyHelperProcess>["spawn"],
  ) => {
    WATCH_BROKER.current = undefined;
    return getWatchBroker({
      execPath: "/supplied/node",
      fseventsBinding: () => null,
      platform: "win32",
      resolveBinary: () => binary,
      spawn,
      warnMissingBinding: () => assert.fail("Windows needs no binding"),
    });
  };
  return {
    turn,
    openBroker,
    /** Start the broker, and record how it holds the host process. */
    startBroker: () => {
      const processes = supplyHelperProcess();
      const current = openBroker(processes.spawn);
      const child = processes.children[0]!;
      const references: boolean[] = [];
      Object.assign(child, {
        ref: () => references.push(true),
        unref: () => references.push(false),
      });
      return {
        child,
        current,
        references,
        requests: () => requestsOf(child),
        say: (message: object) => child.emit("message", message),
      };
    },
    startLinuxHelper: () => {
      const processes = supplyHelperProcess();
      LINUX_WATCH_HELPER.current = undefined;
      // A binary that ended before it answered is not started again.
      LINUX_WATCH_HELPER.refused.delete(binary);
      const current = getLinuxWatchHelper({
        resolveBinary: () => binary,
        spawn: processes.spawn,
      });
      assert.ok(current);
      const child = processes.children[0]!;
      return {
        child,
        requests: () => requestsOf(child),
        say: async (message: object) => {
          child.stdout.write(JSON.stringify(message) + "\n");
          for (let count = 0; count < 5; count += 1) await turn();
        },
      };
    },
    dispose: () => {
      WATCH_BROKER.current = broker;
      LINUX_WATCH_HELPER.current = helper;
      LINUX_WATCH_HELPER.refused.delete(binary);
    },
  };
}
