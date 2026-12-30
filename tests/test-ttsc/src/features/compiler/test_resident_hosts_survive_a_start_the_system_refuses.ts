import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ResidentCheckProcessHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessHost";
import { ResidentTransformProcess } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformProcess";
import { ResidentTransformServeHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHost";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { RefusedHostProcess } from "../../internal/RefusedHostProcess";

/**
 * Verifies a resident host that the system refuses to start fails its requests
 * instead of the process that asked for it.
 *
 * Node returns a child without streams when no file descriptor is left. A
 * client that reads them throws before it listens for the child's error, and an
 * unheard error ends the process of the user. A signal to such a child reaches
 * the process id its handle never received. Node throws every refusal it does
 * not expect, and that error once left the client's constructor.
 *
 * 1. Refuse the start of each client's host: by a child with or without streams,
 *    and by a throw.
 * 2. Send a request at once and require the system's error, or no answer from the
 *    client that yields to a command.
 * 3. Stop a client in the turn of its start and require no signal.
 *
 * @evidence contracts/testing.md#behavioral-verification The three production clients run against the child Node returns for a refused start; their outcomes, their error listener and their signals are observed.
 * @evidence contracts/testing.md#independent-expectations The literal system error is the cause of every rejected request, and a child without a process id may receive no signal.
 * @evidence contracts/testing.md#distinguishing-cases EMFILE leaves no streams, ENOENT leaves them and UNKNOWN leaves no child; a request before the error and a stop before the error are separate rows for each client.
 * @evidence contracts/testing.md#execution-ownership The case starts no process and waits for no timer; its folder holds one empty host file.
 */
export async function test_resident_hosts_survive_a_start_the_system_refuses(): Promise<void> {
  const cwd = TestProject.tmpdir("ttsc-refused-host-");
  const binary = path.join(cwd, "host.cjs");
  fs.writeFileSync(binary, "");
  const props = { args: [], binary, cwd, env: {} };
  type Start = () => RefusedHostProcess["child"];
  const clients: Record<
    string,
    (start: Start) => {
      ask(): Promise<unknown>;
      stop(): void;
      yields?: true;
    }
  > = {
    transform: (start) => {
      const client = new ResidentTransformProcess(props, start);
      return {
        ask: () => client.request({ file: "a.ts" }, "transform"),
        stop: () => client.dispose(),
      };
    },
    check: (start) => {
      const client = new ResidentCheckProcessHost(props, start);
      return {
        ask: async () => {
          const [asked] = await Promise.allSettled([
            client.request("x"),
            client.waitForExit(),
          ]);
          if (asked.status === "rejected") throw asked.reason;
        },
        stop: () => client.dispose(),
      };
    },
    "transform-serve": (start) => {
      const client = new ResidentTransformServeHost(props, start);
      return {
        ask: () => client.run([], {}),
        stop: () => client.dispose(),
        yields: true,
      };
    },
  };

  const ledger = new TestFailureLedger();
  for (const [name, open] of Object.entries(clients))
    for (const [code, errno, form] of [
      ["EMFILE", -24, "bare"],
      ["ENOENT", -2, "piped"],
      ["UNKNOWN", -4094, "thrown"],
    ] as const)
      for (const stopped of [false, true])
        await ledger.rowAsync(
          `${name}, ${code}, ${stopped ? "stopped" : "asked"}`,
          async () => {
            const cause = Object.assign(new Error(`spawn ${code}`), {
              code,
              errno,
              syscall: `spawn ${binary}`,
            });
            const host =
              form === "thrown"
                ? undefined
                : new RefusedHostProcess(cause, form === "piped");
            try {
              const client = open(() => {
                if (host === undefined) throw cause;
                return host.child;
              });
              if (stopped) client.stop();
              else if (client.yields)
                assert.equal(await client.ask(), undefined);
              else
                await assert.rejects(client.ask(), (error) => error === cause);
            } finally {
              await new Promise((resolve) => setImmediate(resolve));
            }
            if (host === undefined) return;
            assert.equal(host.unheard, false, "nobody heard the refusal");
            assert.deepEqual(host.signals, [], "a refused host was signalled");
          },
        );
  ledger.throwIfFailed("a refused start of a host was not survived");
}
