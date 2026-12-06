import * as os from "node:os";

import {
  TtscserverClient,
  assert,
} from "../../../internal/ttsc/internal/ttscserver";

/**
 * Verifies ttscserver ends its process on the LSP `exit` notification while the
 * editor keeps its stdin open.
 *
 * The specification has `exit` ask the server to exit its process, and plain
 * `tsc --lsp --stdio` does. ttscserver waited for the editor to close stdin as
 * well, and a read blocked on a Windows pipe is not interrupted by closing it,
 * so after `exit` the process kept running until the editor closed the pipe or
 * killed it (samchon/ttsc#1575). A session that closes stdin after `exit`
 * cannot see this.
 *
 * 1. Spawn ttscserver and complete `initialize`.
 * 2. Send `shutdown` and `exit`, and leave stdin open.
 * 3. Assert the process exits with status 0 within ten seconds.
 *
 * @evidence contracts/testing.md#behavioral-verification A real initialized ttscserver exits zero within ten seconds after shutdown/exit while editor stdin stays open.
 * @evidence contracts/testing.md#independent-expectations The LSP exit notification terminates the server process independently of pipe closure; leaving the pipe open distinguishes the former deadlock.
 * @evidence contracts/testing.md#distinguishing-cases 1. Spawn ttscserver and complete `initialize`. 2. Send `shutdown` and `exit`, and leave stdin open. 3. Assert the process exits with status 0 within ten seconds.
 * @evidence contracts/testing.md#execution-ownership case_compiler_protocol_boundaries (on Linux arm64) and case_lsp_transport (under compiler.lsp.transport on Windows x64 and Linux x64 7.1) invoke this named export through runCandidateBoundaries using the actual TtscserverClient. Its existing initialize/shutdown/exit and open-stdin expectations remain, while failure cleanup observes direct close separately from termination request success.
 * @evidence contracts/e2e.md#necessary-boundary The actual launcher or native ttscserver process connects stdio, startup environment and process shutdown; direct request-planning operations cannot establish this named lifecycle or forwarding outcome.
 * @evidence contracts/e2e.md#shared-execution The case uses one server lifetime and reuses the existing built compiler/server. EOF, abrupt termination and exit-with-open-stdin require distinct process lifetimes because each destroys the connection it observes; no new consumer installation is performed.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The case owns a server lifetime with shared os.tmpdir cwd, not an owned mutable root. The ten-second open-stdin deadline is unchanged; stdin assistance occurs only after the running sentinel has already failed the expected outcome. Cleanup attempts termination even on request/assertion failure, independently awaits direct close within ten more seconds and retains original plus cleanup failures. Timers are cleared; an unjoined child remains a failure, not normal release or descendant certification.
 * @evidence contracts/e2e.md#preserved-coverage A real initialized ttscserver exits zero within ten seconds after shutdown/exit while editor stdin stays open. Existing inputs and assertions remain in this named entry; no meaningful distinction is removed or transferred by these acknowledgments.
 */
export const test_ttscserver_exits_on_exit_while_stdin_stays_open = async (
  start: () => TtscserverClient = () => TtscserverClient.start(os.tmpdir()),
) => {
  const client = start();
  let timer: NodeJS.Timeout | undefined;
  try {
    await client.request(
      "initialize",
      { processId: process.pid, rootUri: null, capabilities: {} },
      60_000,
    );
    client.notify("initialized", {});
    await client.request("shutdown", undefined, 60_000);
    client.notify("exit");

    const code = await Promise.race([
      client.waitForExit(),
      new Promise<"running">((resolve) => {
        timer = setTimeout(() => resolve("running"), 10_000);
      }),
    ]);
    clearTimeout(timer);
    if (code === "running") client.endStdin();
    assert.equal(
      code,
      0,
      `ttscserver must exit on the exit notification with stdin still open (stderr=${client.stderrText()})`,
    );
  } catch (error) {
    clearTimeout(timer);
    const cleanupFailures: unknown[] = [];
    try {
      client.terminate();
    } catch (cause) {
      cleanupFailures.push(
        new Error("server termination request failed", { cause }),
      );
    }
    let closeTimer: NodeJS.Timeout | undefined;
    try {
      const closed = await Promise.race([
        client.waitForExit().then(() => true),
        new Promise<boolean>((resolve) => {
          closeTimer = setTimeout(() => resolve(false), 10_000);
        }),
      ]);
      if (!closed)
        throw new Error("server direct close was not joined after termination");
    } catch (cause) {
      cleanupFailures.push(cause);
    } finally {
      clearTimeout(closeTimer);
    }
    if (cleanupFailures.length !== 0)
      throw new AggregateError(
        [error, ...cleanupFailures],
        "open-stdin exit and cleanup failed",
      );
    throw error;
  }
};
