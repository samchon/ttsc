import assert from "node:assert/strict";

import { ResidentCheckProcess } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcess";
import type { ResidentCheckProcessProtocol } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessProtocol";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredOwnerThread } from "../../internal/AuthoredOwnerThread";

/**
 * Verifies the client of a `check-serve` host settles each request and both of
 * its waits when the thread that owns the host ends.
 *
 * The thread alone knows how its host ended. A request nobody settles stops a
 * watch without a word, and a wait that succeeds without the thread's receipt
 * lets a second host start beside a living one.
 *
 * 1. End the thread in each way while two requests wait: with a receipt of a clean
 *    end, a failed shutdown or an unjoined host, without a receipt, with an
 *    error, and by a channel that takes no message. Let an answer and an error
 *    arrive too late.
 * 2. Require the cause in both requests and in a later one, then the outcome of
 *    the wait for the exit and of the close.
 * 3. Refuse a request that has no JSON text, and require the next one to be
 *    answered.
 *
 * @evidence contracts/testing.md#behavioral-verification The production client runs against the thread it is given; its settled requests, waits and commands are observed.
 * @evidence contracts/testing.md#independent-expectations Each row states the events of the thread and the three literal outcomes they must have.
 * @evidence contracts/testing.md#distinguishing-cases A failed shutdown of a joined host fails the close but not the wait, while an unjoined host fails both.
 * @evidence contracts/testing.md#execution-ownership The thread lives in the case, so no process and no thread starts.
 */
export async function test_resident_check_process_settles_every_request_when_its_owner_ends(): Promise<void> {
  const receipt = (
    thread: AuthoredOwnerThread,
    ends: { closeError?: Error; joinError?: Error } = {},
  ): void => {
    thread.emit("message", {
      kind: "terminal",
      ...ends,
    } satisfies ResidentCheckProcessProtocol.Reply);
    thread.emit("exit", 0);
  };
  const crashed = new Error("panic: boom");
  const unjoined = new Error("did not close");
  const rows: [
    name: string,
    end: (thread: AuthoredOwnerThread) => void,
    cause: RegExp,
    exit: RegExp | undefined,
    close: RegExp | undefined,
  ][] = [
    [
      "a clean end",
      (thread) => receipt(thread),
      /^Error: ttsc: resident check host exited$/,
      undefined,
      undefined,
    ],
    [
      "a failed shutdown",
      (thread) => receipt(thread, { closeError: crashed }),
      /panic: boom/,
      undefined,
      /panic: boom/,
    ],
    [
      "an unjoined host",
      (thread) =>
        receipt(thread, { closeError: unjoined, joinError: unjoined }),
      /did not close/,
      /did not close/,
      /did not close/,
    ],
    [
      "a failed request, then the end",
      (thread) => {
        thread.emit("message", {
          error: crashed,
          id: 1,
          kind: "error",
        } satisfies ResidentCheckProcessProtocol.Reply);
        receipt(thread);
      },
      /panic: boom/,
      undefined,
      undefined,
    ],
    [
      "a failed request, then the answer to another",
      (thread) => {
        for (const reply of [
          { error: crashed, id: 1, kind: "error" },
          { error: unjoined, id: 2, kind: "error" },
        ] satisfies ResidentCheckProcessProtocol.Reply[])
          thread.emit("message", reply);
        receipt(thread);
      },
      /panic: boom/,
      undefined,
      undefined,
    ],
    [
      "a clean end, then an error and an answer",
      (thread) => {
        thread.emit("message", {
          kind: "terminal",
        } satisfies ResidentCheckProcessProtocol.Reply);
        thread.emit("error", crashed);
        thread.emit("message", {
          error: crashed,
          id: 1,
          kind: "error",
        } satisfies ResidentCheckProcessProtocol.Reply);
        thread.emit("exit", 1);
      },
      /host exited$/,
      undefined,
      undefined,
    ],
    [
      "no receipt",
      (thread) => thread.emit("exit", 5),
      /owner exited before child retirement \(code 5\)$/,
      /child retirement/,
      /child retirement/,
    ],
    [
      "an error of the thread",
      (thread) => {
        thread.emit("error", new Error("out of memory"));
        thread.emit("exit", 1);
      },
      /out of memory/,
      /out of memory/,
      /out of memory/,
    ],
    [
      "a thrown value that is no error",
      (thread) => thread.emit("error", "lost"),
      /^Error: lost$/,
      /lost/,
      /lost/,
    ],
  ];
  const ledger = new TestFailureLedger();
  const open = (thread: AuthoredOwnerThread): ResidentCheckProcess =>
    new ResidentCheckProcess(
      { args: [], binary: "/host", cwd: "/x", env: {} },
      thread.worker,
    );
  /** Require the outcomes of the client once its thread has ended. */
  const settles = async (
    client: ResidentCheckProcess,
    waiting: readonly Promise<unknown>[],
    [cause, exit, close]: (RegExp | undefined)[],
  ): Promise<void> => {
    await Promise.all([
      ...[...waiting, client.request({})].map((request) =>
        assert.rejects(request, cause!),
      ),
      exit === undefined
        ? client.waitForExit()
        : assert.rejects(client.waitForExit(), exit),
      close === undefined
        ? client.close()
        : assert.rejects(client.close(), close),
    ]);
  };
  for (const [name, end, ...outcomes] of rows)
    await ledger.rowAsync(name, async () => {
      const thread = new AuthoredOwnerThread();
      const client = open(thread);
      const waiting = [client.request({}), client.request({})];
      end(thread);
      await settles(client, waiting, outcomes);
      assert.deepEqual(
        thread.commands.map(({ kind }) => kind),
        ["start", "request", "request"],
        "an ended thread hears nothing more",
      );
    });

  // The channel refuses the start, or only a request.
  for (const accepted of [0, 1])
    await ledger.rowAsync(`a channel that took ${accepted}`, async () => {
      const thread = new (class extends AuthoredOwnerThread {
        public override postMessage(
          command: ResidentCheckProcessProtocol.Command,
        ): void {
          if (this.commands.length === accepted)
            throw new Error("cannot be cloned");
          super.postMessage(command);
        }
      })();
      const client = open(thread);
      const cause = /cannot be cloned/;
      await settles(client, [client.request({})], [cause, cause, cause]);
    });

  await ledger.rowAsync("a request without JSON text", async () => {
    const thread = new AuthoredOwnerThread();
    const client = open(thread);
    const unwritable = { changed: [1n] } as unknown as Parameters<
      typeof client.request
    >[0];
    await assert.rejects(client.request(unwritable), /BigInt/);
    const next = client.request({});
    thread.emit("message", {
      error: crashed,
      id: 1,
      kind: "error",
    } satisfies ResidentCheckProcessProtocol.Reply);
    await assert.rejects(next, /panic: boom/);
    assert.deepEqual(
      thread.commands.map(({ kind }) => kind),
      ["start", "request"],
    );
    receipt(thread);
    await client.close();
  });
  ledger.throwIfFailed("an ended owner left a wrong outcome");
}
