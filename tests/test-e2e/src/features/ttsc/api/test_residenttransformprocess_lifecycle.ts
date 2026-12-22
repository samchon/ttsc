import assert from "node:assert/strict";
import path from "node:path";

import { ResidentTransformProcess } from "../../../../../../packages/ttsc/lib/compiler/internal/ResidentTransformProcess.js";
import { observeResidentTransformClose } from "../../../internal/ttsc/internal/observeResidentTransformClose";

/**
 * One controlled peer supplies legal negatives, operation mismatches and FIFO
 * echoes before its final malformed frame and valid tail. These are transport
 * inputs, not a Go transformation oracle.
 */
const ECHO_STUB = `
process.stdin.setEncoding("utf8");
let buf = "";
let corrupted = false;
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\\n")) !== -1) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (line.trim().length === 0) continue;
    const req = JSON.parse(line);
    if (corrupted) continue;
    if (req.file === "corrupt.ts") {
      corrupted = true;
      process.stdout.write("not-json\\n");
      process.stdout.write(JSON.stringify({ typescript: "echo:corrupt.ts", found: true }) + "\\n");
      continue;
    }
    if (req.update !== undefined) {
      process.stdout.write(JSON.stringify(req.update === "wrong-update.ts"
        ? { found: true, typescript: "x" } : { updated: false }) + "\\n");
      continue;
    }
    if (req.file === "wrong-transform.ts" || req.file === "missing-text.ts" || req.file === "missing.ts") {
      const reply = req.file === "wrong-transform.ts" ? { updated: true }
        : req.file === "missing-text.ts" ? { found: true }
        : { typescript: "", found: false };
      process.stdout.write(JSON.stringify(reply) + "\\n");
      continue;
    }
    process.stdout.write(
      JSON.stringify({ typescript: "echo:" + req.file, found: true }) + "\\n",
    );
  }
});
`;

/**
 * Verifies the resident protocol client's lifecycle against real host
 * processes: FIFO matching of concurrent replies, dispose rejecting later
 * requests, and a host that dies telling its waiting callers why.
 *
 * This is the direct regression test for the pipe-error hardening of
 * samchon/ttsc#255: reaching the end of the host-death rows is itself the
 * no-crash assertion, because an unhandled pipe "error" would take the whole
 * test process down. A real process also ends its pipes and reports its exit as
 * separate events, in an order the client cannot choose.
 *
 * 1. Preserve negatives and recover from three operation mismatches, then resolve
 *    concurrent FIFO echoes before terminal corruption on that peer.
 * 2. Warm another peer, dispose it and reject a subsequent request.
 * 3. Exit with a code, exit by a signal, panic after a reply, and never start;
 *    require the cause in both waiting requests and in a later one.
 *
 * @evidence contracts/testing.md#behavioral-verification One actual pipe session resolves transform/update negatives, rejects three operation-specific shapes, remains usable, delivers concurrent a.ts/b.ts identities and rejects both queued owners plus later requests after not-json followed by a valid tail. A disposal session and four dying hosts retain lifecycle observations.
 * @evidence contracts/testing.md#independent-expectations The independent echo fixture returns the received filename, so authored names establish reply ownership without querying client queue logic. Each dying host names its own exit code, signal or panic text, and the missing executable names its system error.
 * @evidence contracts/testing.md#distinguishing-cases Legal negatives differ from update-shaped transform, found-without-text and transform-shaped update replies. Wrong shape consumes one slot and permits recovery; malformed framing retires every slot and ignores a valid tail. Disposal is a separate terminal state. A code, a signal, a panic written after a reply, and a host that never started differ in what the client can still learn when stdout ends. Cancellation is owned by request_bounds.
 * @evidence contracts/testing.md#execution-ownership case_compiler_protocol_boundaries runs this export on the Linux arm64 cell. ResidentTransformProcess starts the actual peers and exchanges stdin/stdout protocol lines, with actual child-close joins.
 * @evidence contracts/e2e.md#necessary-boundary Real pipes can close or emit unhandled errors independently of promise/JSON logic, and the order of a real process's pipe ends and exit cannot be established by a host authored inside the test process.
 * @evidence contracts/e2e.md#shared-execution One echo lifetime handles negative, shape, FIFO and malformed-tail observations in that order. Corruption is last because retirement prohibits later healthy requests. A second handles explicit dispose-after-warmup, and each death needs its own process. Nothing is built or installed.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Every client subscribes to its actual owned child's close before requests, then disposes and awaits that receipt in finally. The private child read is cleanup-only, not an oracle or method replacement. Close timeout remains failure, not a joined descendant tree; all independent scenario and cleanup causes are retained.
 * @evidence contracts/e2e.md#preserved-coverage Original negatives, three shape errors and legal recovery, queued malformed rejection with valid tail, later rejection, FIFO identities, warm disposal and host-death rejection retain actual connection owners here. Settlement observers precede concurrent assertions and independent check failures are collected before terminal corruption. Every lifetime is attempted; actual fixture close does not certify a Go producer.
 */
export const test_residenttransformprocess_lifecycle =
  async (): Promise<void> => {
    const failures: unknown[] = [];
    const phase = async (
      name: string,
      action: () => Promise<void>,
    ): Promise<void> => {
      try {
        await action();
      } catch (cause) {
        failures.push(new Error(name, { cause }));
      }
    };
    await phase("FIFO echo", echo);
    await phase("Dispose after warmup", dispose);
    for (const death of DEATHS)
      await phase(`Host death: ${death.name}`, () => die(death));
    if (failures.length !== 0)
      throw new AggregateError(
        failures,
        "Resident transform lifecycle failures",
      );
  };

/** Run one client to its verdict, and join its actual child either way. */
async function withHost(
  options: { binary?: string | undefined; stub: string },
  action: (client: ResidentTransformProcess) => Promise<void>,
): Promise<void> {
  const client = new ResidentTransformProcess({
    binary: options.binary ?? process.execPath,
    args: ["-e", options.stub],
  });
  const release = observeResidentTransformClose(client);
  const failures: unknown[] = [];
  try {
    await action(client);
  } catch (error) {
    failures.push(error);
  }
  try {
    await release();
  } catch (cause) {
    failures.push(new Error("cleanup", { cause }));
  }
  if (failures.length !== 0) throw new AggregateError(failures, "host session");
}

/** 1. Two concurrent requests each resolve to their own ordered reply. */
function echo(): Promise<void> {
  return withHost({ stub: ECHO_STUB }, async (client) => {
    const failures: unknown[] = [];
    const check = async (
      name: string,
      operation: () => Promise<void>,
    ): Promise<void> => {
      try {
        await operation();
      } catch (cause) {
        failures.push(new Error(name, { cause }));
      }
    };
    await check("Legal transform negative", async () => {
      const reply = await client.request({ file: "missing.ts" }, "transform");
      assert.equal(reply.found, false);
    });
    await check("Legal update negative", async () => {
      const reply = await client.request(
        { update: "missing.ts", content: "x" },
        "update",
      );
      assert.equal(reply.updated, false);
    });
    await check("Update shape cannot answer transform", () =>
      assert.rejects(
        () => client.request({ file: "wrong-transform.ts" }, "transform"),
        /invalid transform reply/,
      ),
    );
    await check("Found transform requires text", () =>
      assert.rejects(
        () => client.request({ file: "missing-text.ts" }, "transform"),
        /invalid transform reply/,
      ),
    );
    await check("Transform shape cannot answer update", () =>
      assert.rejects(
        () =>
          client.request({ update: "wrong-update.ts", content: "x" }, "update"),
        /invalid update reply/,
      ),
    );
    await check("Session survives operation mismatches", async () => {
      const reply = await client.request({ file: "missing.ts" }, "transform");
      assert.equal(reply.found, false);
    });
    await check("FIFO echo identities", async () => {
      const [first, second] = await Promise.allSettled([
        client.request({ file: "a.ts" }, "transform"),
        client.request({ file: "b.ts" }, "transform"),
      ]);
      if (first.status !== "fulfilled" || second.status !== "fulfilled")
        throw new AggregateError(
          [first, second].flatMap((outcome) =>
            outcome.status === "rejected" ? [outcome.reason] : [],
          ),
          "FIFO echo requests rejected",
        );
      assert.equal(first.value.found, true);
      assert.equal(first.value.typescript, "echo:a.ts");
      assert.equal(second.value.typescript, "echo:b.ts");
    });
    // This terminal corruption follows all healthy observations. It shares
    // their actual pipe owner rather than launching another malformed peer.
    const corrupt = client.request({ file: "corrupt.ts" }, "transform");
    const collateral = client.request({ file: "tail.ts" }, "transform");
    await Promise.allSettled([corrupt, collateral]);
    await check("Malformed head rejects its owner", () =>
      assert.rejects(corrupt, /malformed reply/),
    );
    await check("Valid tail cannot answer collateral slot", () =>
      assert.rejects(collateral, /malformed reply/),
    );
    await check("Malformed session rejects later requests", () =>
      assert.rejects(
        () => client.request({ file: "later.ts" }, "transform"),
        /malformed reply/,
      ),
    );
    if (failures.length !== 0) throw new AggregateError(failures, "echo peer");
  });
}

/** 2. A disposed client rejects any later request. */
function dispose(): Promise<void> {
  return withHost({ stub: ECHO_STUB }, async (client) => {
    const warm = await client.request({ file: "warm.ts" }, "transform");
    assert.equal(warm.typescript, "echo:warm.ts");
    client.dispose();
    await assert.rejects(() =>
      client.request({ file: "after.ts" }, "transform"),
    );
  });
}

interface IDeath {
  name: string;

  /** What the host does once its first request arrives. */
  stub: string;
  cause: RegExp;
  binary?: string;

  /** Text of the reply the first request receives before the host dies. */
  answered?: string;
}

const DEATHS: readonly IDeath[] = [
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
    binary: path.join(import.meta.dirname, "no-such-host"),
    stub: "",
    cause: /ENOENT/,
  },
];

/** 3. A host that dies tells every caller why, and the consumer survives. */
function die(death: IDeath): Promise<void> {
  const stub = `const fs = require("node:fs");\nprocess.stdin.once("data", () => {\n${death.stub}\n});`;
  return withHost({ binary: death.binary, stub }, async (client) => {
    const outcomes = await Promise.allSettled(
      ["a.ts", "b.ts"].map((file) => client.request({ file }, "transform")),
    );
    if (death.answered !== undefined) {
      const first = outcomes.shift()!;
      assert.ok(first.status === "fulfilled", "the reply before the death");
      assert.equal(first.value.typescript, death.answered);
    }
    outcomes.push(
      ...(await Promise.allSettled([
        client.request({ file: "later.ts" }, "transform"),
      ])),
    );
    for (const outcome of outcomes) {
      assert.ok(outcome.status === "rejected", "a dead host answers nobody");
      assert.match(String(outcome.reason), death.cause);
    }
  });
}
