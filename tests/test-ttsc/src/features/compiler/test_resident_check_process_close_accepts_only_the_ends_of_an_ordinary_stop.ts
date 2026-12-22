import assert from "node:assert/strict";

import { ResidentCheckProcessHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessHost";

/**
 * Verifies stopping a resident check host succeeds when the stop itself ended a
 * busy host, and still reports an end that the stop did not cause.
 *
 * A host in the middle of a check cannot read the end of its input, so the
 * client kills it after the grace period. That kill, and a Ctrl+C that reached
 * the host first, made an ordinary `ttsc --watch` stop end with an error and
 * exit code 2 (samchon/ttsc#2311).
 *
 * 1. Stop a host that owes a reply and never reads the end of its input: the
 *    request rejects and the close succeeds.
 * 2. Stop an idle host that ignores the end of its input: the forced end rejects.
 * 3. Close a host that ended by `SIGINT`, by `SIGTERM` and with a status of its
 *    own: only the first one succeeds. On Windows the first end is an exit code.
 *
 * @evidence contracts/testing.md#behavioral-verification The production host owns real child processes and joins their actual close events.
 * @evidence contracts/testing.md#independent-expectations The authored child programs decide how each process ends, and the issue decides which ends are an ordinary stop.
 * @evidence contracts/testing.md#distinguishing-cases A busy and an idle host receive the same forced end, and an interrupt differs from another signal and from a nonzero status only by its cause.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this named export; every host is closed and joined concurrently, so the case lasts one grace period. Windows has no signal death to observe, so its interrupt status takes that place.
 */
export async function test_resident_check_process_close_accepts_only_the_ends_of_an_ordinary_stop(): Promise<void> {
  const start = (program: string): ResidentCheckProcessHost =>
    new ResidentCheckProcessHost({
      args: ["-e", program],
      binary: process.execPath,
      cwd: process.cwd(),
      env: { ...process.env, NODE_OPTIONS: "" },
    });
  const ended = async (program: string): Promise<ResidentCheckProcessHost> => {
    const host = start(program);
    await host.waitForExit();
    return host;
  };
  const deaf = "setInterval(() => {}, 1000)";

  const busy = start(deaf);
  const owed = assert.rejects(busy.request("{}\n"), /disposed/);
  const outcomes = [
    owed,
    busy.close(),
    assert.rejects(start(deaf).close(), /required forced termination/),
    ended("process.exit(3)").then((host) =>
      assert.rejects(host.close(), /code 3/),
    ),
  ];
  // The code Windows gives a process that a console Ctrl+C ended.
  if (process.platform === "win32")
    outcomes.push(ended("process.exit(0xc000013a)").then((host) => host.close()));
  else
    outcomes.push(
      ended('process.kill(process.pid, "SIGINT")').then((host) => host.close()),
      ended('process.kill(process.pid, "SIGTERM")').then((host) =>
        assert.rejects(host.close(), /signal SIGTERM/),
      ),
    );
  await Promise.all(outcomes);
}
