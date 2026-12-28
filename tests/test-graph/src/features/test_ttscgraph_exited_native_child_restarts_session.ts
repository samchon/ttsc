import assert from "node:assert/strict";

import {
  type StatePort,
  admitted,
  emptyResponse,
  sessionState,
} from "./internal/sessionState";

/**
 * Verifies a dead native process is replaced however it ended, and that a
 * process which dies at once is not replaced without end.
 *
 * An MCP server lives as long as its editor. A death that decides a later
 * request leaves the user without a graph until the editor restarts, and one
 * that is retried forever compiles the project again and again.
 *
 * 1. End a first process by a status or a signal. Its request fails with that end,
 *    and no successor starts before the old process is joined.
 * 2. Join it, or refuse the join as a killed or stuck process does. The next
 *    request is answered by a successor, and the session closes cleanly.
 * 3. Let a process that had answered die under a request, in each way a death is
 *    noticed. The same request is answered by a successor.
 * 4. Let the successor die too: one error, and a later request is answered.
 * 5. Close the session while a request waits for a dead process to be joined. Let
 *    a dead process answer the request of its successor.
 *
 * @evidence contracts/testing.md#behavioral-verification The real session state opens, retires and replaces recorded ports; the settled requests, the opened ports and the outcome of close are read.
 * @evidence contracts/testing.md#independent-expectations Exit coordinates, messages and port counts are literals. A joined process holds nothing, so its end cannot concern another request; two starts for one request is the written limit.
 * @evidence contracts/testing.md#distinguishing-cases A joined end contrasts with a refused join, a first request with one after an answer, and one death with two. A closed session starts no successor, and a late answer of the dead process settles nothing. A peer that answers wrongly is not dead and belongs to the replacement case.
 * @evidence contracts/testing.md#execution-ownership Recorded ports and typed envelopes in this process; no program is started and every session is closed.
 */
export async function test_ttscgraph_exited_native_child_restarts_session(): Promise<void> {
  const failures: Error[] = [];
  const scene = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (error) {
      failures.push(new Error(`${name}: ${String(error)}`, { cause: error }));
    }
  };

  for (const [code, signal] of [
    [2, null],
    [17, null],
    [null, "SIGKILL"],
  ] as const)
    for (const outcome of ["joined", "refused"] as const)
      await scene(`exit ${code} ${signal} ${outcome}`, async () => {
        let release!: () => void;
        let refuse!: (error: Error) => void;
        const { session, ports } = sessionState(
          new Promise<void>((resolve, reject) => {
            release = resolve;
            refuse = reject;
          }),
        );
        try {
          const active = session.graph();
          void active.catch(() => undefined);
          const port = await admitted(ports);
          port.events.exit(code, signal);
          await assert.rejects(active, {
            message: `@ttsc/graph: native session exited (code=${code}, signal=${signal})`,
          });
          assert.deepEqual(port.retirement, [false, true]);
          const recovered = session.graph();
          let settled = false;
          void recovered.then(
            () => (settled = true),
            () => (settled = true),
          );
          for (let turn = 0; turn < 20; turn++) await Promise.resolve();
          assert.equal(ports.length, 1, "a successor started too early");
          assert.equal(settled, false, "recovery settled before the join");
          if (outcome === "joined") release();
          else refuse(new Error("authored shutdown failure"));
          answer(session, await admitted(ports));
          assert.deepEqual((await recovered).nodes, []);
          assert.equal(ports.length, 2);
          await session.close();
        } finally {
          release();
          await session.close().catch(() => undefined);
        }
      });

  for (const [name, die, message] of [
    [
      "a crash",
      (port) => port.events.exit(null, "SIGSEGV"),
      "@ttsc/graph: native session exited (code=null, signal=SIGSEGV)",
    ],
    [
      "a broken pipe",
      (port) => port.events.error(new Error("write EPIPE")),
      "@ttsc/graph: native session failed: write EPIPE",
    ],
    [
      "a refused write",
      (port) => port.written(new Error("write EPIPE")),
      "@ttsc/graph: could not request native snapshot: write EPIPE",
    ],
  ] as [string, (port: StatePort) => void, string][])
    await scene(name, async () => {
      const { session, ports } = sessionState();
      const ask = async (opened: number, writes: number) => {
        const graph = session.graph();
        void graph.catch(() => undefined);
        const port = await admitted(ports, writes);
        assert.equal(ports.length, opened);
        return { graph, port };
      };
      const succeed = async (opened: number) => {
        const port = await admitted(ports);
        assert.equal(ports.length, opened);
        return port;
      };
      try {
        const first = await ask(1, 1);
        answer(session, first.port);
        await first.graph;

        // One death, and a healthy successor answers the same request.
        const second = await ask(1, 2);
        die(second.port);
        answer(session, await succeed(2));
        assert.deepEqual((await second.graph).nodes, []);

        // The successor dies too: one error, and no third process.
        const third = await ask(2, 2);
        die(third.port);
        die(await succeed(3));
        await assert.rejects(third.graph, { message });
        for (let turn = 0; turn < 20; turn++) await Promise.resolve();
        assert.equal(ports.length, 3, "a dying process was started again");

        // A later request may try again.
        const fourth = await ask(4, 1);
        answer(session, fourth.port);
        assert.deepEqual((await fourth.graph).nodes, []);
      } finally {
        await session.close();
      }
    });

  await scene("a close during the join", async () => {
    let release!: () => void;
    const { session, ports } = sessionState(
      new Promise<void>((resolve) => (release = resolve)),
    );
    const active = session.graph();
    void active.catch(() => undefined);
    (await admitted(ports)).events.exit(1, null);
    await assert.rejects(active);
    const waiting = session.graph();
    void waiting.catch(() => undefined);
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    const closing = session.close();
    release();
    await assert.rejects(waiting, {
      message: "@ttsc/graph: native session is closed",
    });
    await closing;
    assert.equal(ports.length, 1, "a closed session started a successor");
  });

  await scene("an answer after death", async () => {
    const { session, ports } = sessionState();
    try {
      const active = session.graph();
      void active.catch(() => undefined);
      const dead = await admitted(ports);
      dead.events.exit(1, null);
      await assert.rejects(active);
      let settled = false;
      const next = session.graph().finally(() => (settled = true));
      const successor = await admitted(ports);
      const id = Number(successor.writes.at(-1)!.id);
      session.receive(dead.peer, emptyResponse(id));
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
      assert.equal(settled, false, "a dead process answered");
      answer(session, successor);
      assert.deepEqual((await next).nodes, []);
    } finally {
      await session.close();
    }
  });
  if (failures.length > 0)
    throw new AggregateError(failures, "native death recovery failed");
}

/** Answer the last request a port was written. */
function answer(
  session: ReturnType<typeof sessionState>["session"],
  port: StatePort,
): void {
  session.receive(port.peer, emptyResponse(Number(port.writes.at(-1)!.id)));
}
