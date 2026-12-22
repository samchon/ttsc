import assert from "node:assert/strict";
import path from "node:path";

import { ResidentTransformProcess } from "../../../../../../packages/ttsc/lib/compiler/internal/ResidentTransformProcess.js";
import { observeResidentTransformClose } from "../../../internal/ttsc/internal/observeResidentTransformClose";

/**
 * Verifies a resident host that dies tells its waiting callers why.
 *
 * Only a real process ends its pipes and reports its exit as separate events,
 * in an order the client cannot choose. An unhandled pipe error would also end
 * the consumer's process, so reaching the end of this case is an assertion.
 *
 * 1. Exit with a code, exit by a signal, panic after a reply, and never start.
 * 2. Require the cause in both waiting requests and in a later one.
 *
 * @evidence contracts/testing.md#behavioral-verification The built client starts each host; the settled requests, one later request and the actual close of the child are observed.
 * @evidence contracts/testing.md#independent-expectations Each authored host names its own exit code, signal or panic text, and the missing executable names its system error.
 * @evidence contracts/testing.md#distinguishing-cases A code, a signal, a panic written after a reply, and a host that never started differ in what the client can still learn when stdout ends.
 * @evidence contracts/testing.md#execution-ownership case_compiler_protocol_boundaries runs this export on the Linux arm64 cell. test_resident_transform_process_settles_every_request_when_its_host_ends and test_resident_transform_requests_preserves_fifo_and_terminal_slots own the framing, FIFO, cancellation and disposal decisions.
 * @evidence contracts/e2e.md#necessary-boundary The order of a real process's pipe ends and exit cannot be established by a host authored inside the test process.
 * @evidence contracts/e2e.md#shared-execution Four short Node or absent executables; nothing is built. Healthy requests and disposal over real pipes run in compiler.resident-service with the actual Go host.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Every client owns its child, whose close is awaited before the next row.
 * @evidence contracts/e2e.md#preserved-coverage Every row is attempted and its failure kept. The units keep each former decision of the echo, delay, cancellation and late-line hosts.
 */
export const test_residenttransformprocess_lifecycle =
  async (): Promise<void> => {
    const rows: IRow[] = [
      { name: "exit code", stub: "process.exit(7);", cause: /\(code 7\)$/ },
      {
        name: "signal",
        stub: 'process.kill(process.pid, "SIGKILL");',
        cause: /signal SIGKILL\)$/,
      },
      {
        name: "panic after a reply",
        stub: [
          'fs.writeSync(1, JSON.stringify({ found: true, typescript: "first" }) + "\\n");',
          'fs.writeSync(2, "panic: boom\\n");',
          "process.exit(2);",
        ].join("\n"),
        cause: /^Error: panic: boom$/,
        answered: "first",
      },
      {
        name: "missing executable",
        binary: path.join(__dirname, "no-such-host"),
        stub: "",
        cause: /ENOENT/,
      },
    ];
    const failures: unknown[] = [];
    for (const row of rows)
      try {
        await verify(row);
      } catch (cause) {
        failures.push(new Error(row.name, { cause }));
      }
    if (failures.length !== 0)
      throw new AggregateError(failures, "resident host deaths");
  };

interface IRow {
  name: string;

  /** What the host does once its first request arrives. */
  stub: string;
  cause: RegExp;
  binary?: string;

  /** Text of the reply the first request receives before the host dies. */
  answered?: string;
}

async function verify(row: IRow): Promise<void> {
  const client = new ResidentTransformProcess({
    binary: row.binary ?? process.execPath,
    args: [
      "-e",
      `const fs = require("node:fs");\nprocess.stdin.once("data", () => {\n${row.stub}\n});`,
    ],
  });
  const release = observeResidentTransformClose(client);
  try {
    const outcomes = await Promise.allSettled(
      ["a.ts", "b.ts"].map((file) => client.request({ file }, "transform")),
    );
    if (row.answered !== undefined) {
      const first = outcomes.shift()!;
      assert.ok(first.status === "fulfilled", "the reply before the death");
      assert.equal(first.value.typescript, row.answered);
    }
    outcomes.push(
      ...(await Promise.allSettled([
        client.request({ file: "later.ts" }, "transform"),
      ])),
    );
    for (const outcome of outcomes) {
      assert.ok(outcome.status === "rejected", "a dead host answers nobody");
      assert.match(String(outcome.reason), row.cause);
    }
  } finally {
    await release();
  }
}
