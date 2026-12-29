import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { TtscGraphPeer } from "../../../../packages/graph/src/model/TtscGraphPeer";
import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";
import { expireAllTimers } from "../../../utils/src/internal/expireAllTimers";
import { expireTimer } from "../../../utils/src/internal/expireTimer";
import {
  SuppliedChild,
  settle,
  suppliedGraphHost,
} from "./internal/suppliedGraphHost";

const GRACE = 1_000;

/**
 * Verifies a peer reads a resident program's output as lines, tells its loss
 * once and joins the program however it ends.
 *
 * A session replaces its server only after the old one is known to be gone. A
 * shutdown reported as joined too early runs two servers over one project, and
 * one that never settles leaves the session waiting for good.
 *
 * 1. Open a program with and without a directory and environment, and compare the
 *    start request.
 * 2. Print lines split inside a character, several at once and more diagnostics
 *    than are kept.
 * 3. Lose programs by a broken pipe, by an error and by their end, and compare the
 *    one loss and the exit that are told.
 * 4. Shut programs down that end at the end of their input, with a status or by a
 *    signal, that ignore it, that never read it, that lost or refuse it, that
 *    leave a descendant on their streams, that cannot be killed and that never
 *    started.
 *
 * @evidence contracts/testing.md#behavioral-verification The production peer attaches to Node streams and events supplied as a child process presents them; the events delivered, the promises settled, the kills and the remaining timers are observed.
 * @evidence contracts/testing.md#independent-expectations Node documents exit before close, close after the streams, and an end callback after the input was taken; each scene writes out the sequence of one such program and the outcome its owner may rely on.
 * @evidence contracts/testing.md#distinguishing-cases A normal nonzero status joins while a signal, a forced end, a broken stream and an unjoined program do not; the program that reads its input late contrasts with the one that never does.
 * @evidence contracts/testing.md#execution-ownership In-process streams, and the test ends each period itself; nothing is started and no time passes.
 */
export async function test_ttscgraph_peer_owns_its_program_to_the_end(): Promise<void> {
  const ledger = new TestFailureLedger();

  // 1. The start request.
  for (const [options, expected] of [
    [{}, {}],
    [
      { cwd: "/work", env: { A: "1" } },
      { cwd: "/work", env: { A: "1" } },
    ],
  ])
    await ledger.rowAsync(`start with ${JSON.stringify(options)}`, async () => {
      const { child, peer, supplied } = open(new SuppliedChild(), options);
      assert.deepEqual(supplied.started, [
        {
          binary: "/producer",
          args: ["serve", "--cwd", "two words"],
          options: {
            ...expected,
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
          },
        },
      ]);
      const closing = peer.close();
      child.close(0);
      await closing;
    });

  // 2. What it prints and is asked.
  await ledger.rowAsync("output", async () => {
    const { child, peer, events } = open();
    const bytes = Buffer.from('{"name":"생성"}\n{"second":1}\r\n{"part');
    child.stdout.write(bytes.subarray(0, 10));
    await settle();
    assert.deepEqual(events, [], "an unfinished line was delivered");
    child.stdout.write(bytes.subarray(10));
    child.stderr.write("x".repeat(70_000));
    child.stderr.write("last words");
    await settle();
    assert.deepEqual(events.splice(0), ['{"name":"생성"}', '{"second":1}']);
    assert.equal(peer.stderr.length, 64 * 1024);
    assert.ok(peer.stderr.endsWith("xlast words"));

    peer.write('{"id":1}');
    await settle();
    assert.deepEqual(child.written, ['{"id":1}\n']);

    const closing = peer.close();
    child.stdout.write("ial\nlate\n");
    await settle();
    child.close(0);
    await closing;
    assert.deepEqual(events, [], "a closed peer was heard");
  });
  await ledger.rowAsync("drained diagnostics", async () => {
    const { child, peer } = open(new SuppliedChild(), { stderr: "drain" });
    child.stderr.write("ignored");
    await settle();
    assert.equal(peer.stderr, "");
    assert.equal(child.stderr.readableLength, 0, "diagnostics blocked it");
    const closing = peer.close();
    child.close(0);
    await closing;
  });

  // 3. How it is lost.
  await ledger.rowAsync("a broken pipe of a dying program", async () => {
    const { child, peer, events } = open();
    child.stdin.emit("error", new Error("write EPIPE"));
    await settle();
    assert.deepEqual(events, [], "the loss was told before its cause is known");
    assert.equal(peer.exit, undefined, "a broken pipe is no exit");
    child.exit(null, "SIGSEGV");
    assert.deepEqual(peer.exit, { code: null, signal: "SIGSEGV" });
    child.stdout.write("answered in time\n");
    await settle();
    child.close(null, "SIGSEGV");
    await settle();
    assert.deepEqual(events, [
      "answered in time",
      "failed: producer exited (code null, signal SIGSEGV)",
    ]);
    await assert.rejects(peer.close(), { message: "write EPIPE" });
  });
  await ledger.rowAsync("a broken pipe of a living program", async () => {
    const { child, peer, events } = open();
    child.stdout.destroy(new Error("read ECONNRESET"));
    await settle();
    assert.deepEqual(events, []);
    await expireTimer(GRACE);
    await settle();
    assert.deepEqual(events, ["failed: read ECONNRESET"]);
    const closing = peer.close();
    child.close(1);
    await assert.rejects(closing, { message: "read ECONNRESET" });
    assert.deepEqual(events.length, 1, "the loss was told twice");
  });
  await ledger.rowAsync("a closed output of a living program", async () => {
    // Nobody would answer the request that waits (samchon/ttsc#4047).
    const { child, peer, events } = open();
    child.stdout.end();
    await settle();
    assert.deepEqual(events, []);
    await expireTimer(GRACE);
    await settle();
    assert.deepEqual(events, ["failed: producer closed its output"]);
    const closing = peer.close();
    child.close(0);
    await closing;
  });
  await ledger.rowAsync("an error of the program", async () => {
    const { child, peer, events } = open();
    child.emit("error", new Error("write EINVAL"));
    child.stdin.emit("error", new Error("write EPIPE"));
    await settle();
    assert.deepEqual(events, ["failed: write EINVAL"]);
    assert.equal(peer.exit, undefined);
    const closing = peer.close();
    child.close(1);
    await assert.rejects(closing, { message: "write EPIPE" });
  });

  // 4. How it is ended.
  const scenes: {
    name: string;
    child?: SuppliedChild;
    /** What already happened to the program when its shutdown starts. */
    before?: (child: SuppliedChild) => void;
    run: (child: SuppliedChild) => void | Promise<void>;
    kills?: number;
    destroyed?: boolean;
    error?: string;
  }[] = [
    { name: "ends with its input", run: (child) => child.close(0) },
    {
      name: "prints more while it ends",
      run: async (child) => {
        // A program blocked on a full pipe would never end.
        child.stdout.write("x".repeat(1024 * 1024));
        child.stderr.write("x".repeat(1024 * 1024));
        await settle();
        assert.equal(child.stdout.readableLength, 0);
        assert.equal(child.stderr.readableLength, 0);
        child.close(0);
      },
    },
    { name: "ends with a failure", run: (child) => child.close(2) },
    {
      name: "is ended by a signal",
      run: (child) => child.close(null, "SIGTERM"),
      error:
        "@ttsc/graph: peer shutdown failed (code=null, signal=SIGTERM, forced=false)",
    },
    {
      name: "loses its transport",
      run: (child) => {
        child.stdout.emit("error", new Error("read ECONNRESET"));
        child.close(0);
      },
      error: "read ECONNRESET",
    },
    {
      name: "ignores the end of its input",
      run: async (child) => {
        await expireTimer(GRACE);
        child.close(null, "SIGKILL");
      },
      kills: 1,
      error:
        "@ttsc/graph: peer shutdown failed (code=null, signal=SIGKILL, forced=true)",
    },
    {
      name: "ends well only after it was killed",
      run: async (child) => {
        await expireTimer(GRACE);
        child.close(0);
      },
      kills: 1,
      error:
        "@ttsc/graph: peer shutdown failed (code=0, signal=null, forced=true)",
    },
    {
      name: "ends without a status",
      run: (child) => child.close(null),
      error:
        "@ttsc/graph: peer shutdown failed (code=null, signal=null, forced=false)",
    },
    {
      name: "never reads its input",
      child: new SuppliedChild(false),
      run: async (child) => {
        assert.equal(child.ended, false);
        await expireTimer(GRACE);
        child.close(null, "SIGKILL");
      },
      kills: 1,
      error:
        "@ttsc/graph: peer shutdown failed (code=null, signal=SIGKILL, forced=true)",
    },
    {
      name: "lost its input before",
      before: (child) => void child.stdin.destroy(),
      run: (child) => child.close(0),
    },
    {
      name: "lost its input before and goes on",
      before: (child) => void child.stdin.destroy(),
      run: async (child) => {
        await expireTimer(GRACE);
        child.close(null, "SIGKILL");
      },
      kills: 1,
      error:
        "@ttsc/graph: peer shutdown failed (code=null, signal=SIGKILL, forced=true)",
    },
    {
      name: "refuses the end of its input",
      before: (child) => {
        child.stdin._final = (done) => done(new Error("end EBADF"));
      },
      run: (child) => {
        assert.equal(child.stdin.destroyed, true);
        child.close(0);
      },
      error: "end EBADF",
    },
    {
      name: "cannot be sent a signal",
      before: (child) => {
        child.kill = (signal) => {
          child.kills.push(signal);
          throw new Error("kill EPERM");
        };
      },
      run: async (child) => {
        await expireTimer(GRACE);
        child.close(0);
      },
      kills: 1,
      error:
        "@ttsc/graph: peer shutdown failed (code=0, signal=null, forced=true)",
    },
    {
      name: "leaves a descendant on its streams",
      run: async (child) => {
        child.exit(0);
        await expireTimer(GRACE);
        await expireTimer(GRACE);
      },
      destroyed: true,
      error: "@ttsc/graph: peer shutdown could not be joined",
    },
    {
      name: "survives being killed",
      run: async () => {
        await expireTimer(GRACE);
        await expireTimer(GRACE);
      },
      kills: 1,
      destroyed: true,
      error: "@ttsc/graph: peer shutdown could not be joined",
    },
  ];
  for (const scene of scenes)
    await ledger.rowAsync(scene.name, async () => {
      const { child, peer, events } = open(scene.child);
      scene.before?.(child);
      peer.write("request");
      const closing = peer.close();
      assert.equal(peer.close(), closing);
      let settled = false;
      void closing.then(
        () => (settled = true),
        () => (settled = true),
      );
      await settle();
      assert.equal(settled, false, "joined too early");
      await scene.run(child);
      await settle();
      assert.equal(settled, true, "never settled");
      if (scene.error === undefined) await closing;
      else await assert.rejects(closing, { message: scene.error });
      assert.deepEqual(
        child.kills,
        Array.from({ length: scene.kills ?? 0 }, () => "SIGKILL"),
      );
      assert.deepEqual(expireAllTimers(), [], "left a timer");
      assert.deepEqual(events, [], "a closed peer was heard");
      if (scene.destroyed)
        for (const stream of [child.stdin, child.stdout, child.stderr])
          assert.equal(stream.destroyed, true);
      assert.equal(child.unreferenced, scene.destroyed === true);
    });

  await ledger.rowAsync("an owner that waits for no end", async () => {
    // The failure of the end must not end the owner's process.
    const unheard: unknown[] = [];
    const hear = (reason: unknown) => unheard.push(reason);
    process.on("unhandledRejection", hear);
    try {
      const { child, peer } = open();
      void peer.close();
      child.close(null, "SIGKILL");
      await settle();
    } finally {
      process.off("unhandledRejection", hear);
    }
    assert.deepEqual(unheard, []);
  });
  await ledger.rowAsync("a program that ended before", async () => {
    const { child, peer } = open();
    assert.equal(peer.exit, undefined);
    child.close(1);
    assert.deepEqual(peer.exit, { code: 1, signal: null });
    await peer.close();
    assert.deepEqual([child.kills, expireAllTimers()], [[], []]);
  });
  await ledger.rowAsync("a program that never started", async () => {
    const signals: unknown[] = [];
    // Node returns this child when no file descriptor is left.
    const refused = Object.assign(new EventEmitter(), {
      exitCode: null as number | null,
      signalCode: null,
      kill: (signal?: string) => signals.push(signal) > 0,
      unref: () => undefined,
    });
    const { peer, events } = open(refused as unknown as SuppliedChild);
    peer.write("request");
    const closing = peer.close();
    // The period runs out before Node tells the error.
    await expireTimer(GRACE);
    refused.exitCode = -24;
    refused.emit("error", new Error("spawn EMFILE"));
    refused.emit("close", -24, null);
    await assert.rejects(closing, { message: "spawn EMFILE" });
    assert.equal(peer.exit, undefined);
    assert.deepEqual([events, signals, expireAllTimers()], [[], [], []]);
  });
  ledger.throwIfFailed("a peer lost its program or an end of it");
}

/**
 * Open a peer over a supplied program, recording its events. The row closes it,
 * because `expireTimer` ends the oldest period, also one of an earlier row.
 */
function open(
  child: SuppliedChild = new SuppliedChild(),
  options: Partial<TtscGraphPeer.Program> = {},
) {
  const supplied = suppliedGraphHost({ temporary: "", spawn: () => child });
  const events: string[] = [];
  const peer = TtscGraphPeer.open(
    {
      binary: "/producer",
      args: ["serve", "--cwd", "two words"],
      name: "producer",
      stderr: "tail",
      ...options,
    },
    {
      line: (line) => events.push(line),
      failed: (error) => events.push(`failed: ${error.message}`),
    },
    supplied.host,
  );
  return { child, peer, supplied, events };
}
