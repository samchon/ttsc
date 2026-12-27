import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { TtscGraphLinePeer } from "../../../../packages/graph/src/model/TtscGraphLinePeer";
import {
  SuppliedChild,
  settle,
  suppliedGraphHost,
} from "./internal/suppliedGraphHost";

const GRACE = 1_000;

/**
 * Verifies the line transport reads a resident program's output as lines and
 * joins the program however it ends.
 *
 * A session replaces its server only after the old one is known to be gone. A
 * shutdown reported as joined too early runs two servers over one project, and
 * one that never settles leaves the session waiting for good.
 *
 * 1. Open a program with and without a directory and environment, and compare the
 *    start request.
 * 2. Print lines split inside a character, several at once and more diagnostics
 *    than are kept, then fail the streams and end the program.
 * 3. Shut programs down that end at the end of their input, with a status or by a
 *    signal, that ignore it, that never read it, that lost or refuse it, that
 *    leave a descendant on their streams, and that cannot be killed.
 * 4. Refuse the start for want of file descriptors, where Node returns a child
 *    without a process id and streams: its error arrives as that of any other
 *    failed start, and no signal is sent (samchon/ttsc#3626).
 *
 * @evidence contracts/testing.md#behavioral-verification The production transport attaches to Node streams and events supplied as a child process presents them; the events delivered, the promises settled, the kills and the remaining timers are observed.
 * @evidence contracts/testing.md#independent-expectations Node documents exit before close, close after the streams, and an end callback after the input was taken; each scene writes out the sequence of one such program and the outcome its owner may rely on.
 * @evidence contracts/testing.md#distinguishing-cases A normal nonzero status joins while a signal, a forced end, a transport failure and an unjoined program do not; the program that reads its input late contrasts with the one that never does.
 * @evidence contracts/testing.md#execution-ownership In-process streams and a clock the test moves; nothing is started and no time passes.
 */
export async function test_ttscgraph_line_peer_owns_its_program_to_the_end(): Promise<void> {
  // 1. The start request.
  for (const [options, expected] of [
    [{ stderr: "drain" }, {}],
    [
      { stderr: "capture", cwd: "/work", env: { A: "1" } },
      { cwd: "/work", env: { A: "1" } },
    ],
  ] as const) {
    const { supplied } = open(new SuppliedChild(), options);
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
  }

  // 2. What it prints and how it fails.
  {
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

    const written: unknown[] = [];
    peer.write('{"id":1}\n', (error) => written.push(error ?? null));
    await settle();
    assert.deepEqual([child.written, written], [['{"id":1}\n'], [null]]);

    child.stdin.emit("error", new Error("write EPIPE"));
    child.emit("error", new Error("spawn ENOENT"));
    assert.equal(peer.alive(), true, "a failed transport is no exit");
    child.exit(null, "SIGSEGV");
    assert.equal(peer.alive(), false);
    peer.close(false);
    child.stdout.write("late\n");
    await settle();
    assert.deepEqual(events, [
      "error: write EPIPE",
      "error: spawn ENOENT",
      "exit: null SIGSEGV",
    ]);
  }
  {
    // The reader is still open, and emits the error of its input again.
    const { child, peer, events } = open();
    child.stdout.destroy(new Error("read ECONNRESET"));
    await settle();
    assert.deepEqual(events, ["error: read ECONNRESET"]);
    child.close(1);
    await assert.rejects(async () => peer.close(true), {
      message: "read ECONNRESET",
    });
  }
  {
    const { child, peer } = open(new SuppliedChild(), { stderr: "drain" });
    child.stderr.write("ignored");
    await settle();
    assert.equal(peer.stderr, "");
    assert.equal(child.stderr.readableLength, 0, "diagnostics blocked it");
  }

  // 3. How it ends.
  const scenes: {
    name: string;
    child?: SuppliedChild;
    /** What already happened to the program when its shutdown starts. */
    before?: (child: SuppliedChild) => void;
    run: (scene: ReturnType<typeof open>) => void | Promise<void>;
    kills?: number;
    destroyed?: boolean;
    error?: string;
  }[] = [
    { name: "ends with its input", run: ({ child }) => child.close(0) },
    {
      name: "prints more while it ends",
      run: async ({ child }) => {
        // A program blocked on a full pipe would never end.
        child.stdout.write("x".repeat(1024 * 1024));
        child.stderr.write("x".repeat(1024 * 1024));
        await settle();
        assert.equal(child.stdout.readableLength, 0);
        assert.equal(child.stderr.readableLength, 0);
        child.close(0);
      },
    },
    { name: "ends with a failure", run: ({ child }) => child.close(2) },
    {
      name: "ends within the grace period",
      run: ({ child, supplied }) => {
        supplied.elapse(GRACE - 1);
        child.close(0);
      },
    },
    {
      name: "is ended by a signal",
      run: ({ child }) => child.close(null, "SIGTERM"),
      error:
        "@ttsc/graph: peer shutdown failed (code=null, signal=SIGTERM, forced=false)",
    },
    {
      name: "loses its transport",
      run: ({ child }) => {
        child.stdout.emit("error", new Error("read ECONNRESET"));
        child.close(0);
      },
      error: "read ECONNRESET",
    },
    {
      name: "ignores the end of its input",
      run: ({ child, supplied }) => {
        supplied.elapse(GRACE);
        child.close(null, "SIGKILL");
      },
      kills: 1,
      error:
        "@ttsc/graph: peer shutdown failed (code=null, signal=SIGKILL, forced=true)",
    },
    {
      name: "ends well only after it was killed",
      run: ({ child, supplied }) => {
        supplied.elapse(GRACE);
        child.close(0);
      },
      kills: 1,
      error:
        "@ttsc/graph: peer shutdown failed (code=0, signal=null, forced=true)",
    },
    {
      name: "ends without a status",
      run: ({ child }) => child.close(null),
      error:
        "@ttsc/graph: peer shutdown failed (code=null, signal=null, forced=false)",
    },
    {
      name: "never reads its input",
      child: new SuppliedChild(false),
      run: ({ child, supplied }) => {
        assert.equal(child.ended, false);
        supplied.elapse(GRACE);
        child.close(null, "SIGKILL");
      },
      kills: 1,
      error:
        "@ttsc/graph: peer shutdown failed (code=null, signal=SIGKILL, forced=true)",
    },
    {
      name: "lost its input before",
      before: (child) => void child.stdin.destroy(),
      run: ({ child, supplied }) => {
        assert.deepEqual(supplied.due(), [GRACE]);
        child.close(0);
      },
    },
    {
      name: "refuses the end of its input",
      before: (child) => {
        child.stdin.end = () => {
          throw new Error("end EBADF");
        };
      },
      run: ({ child, supplied }) => {
        assert.equal(child.stdin.destroyed, true);
        assert.deepEqual(supplied.due(), [GRACE]);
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
      run: ({ child, supplied }) => {
        supplied.elapse(GRACE);
        child.close(0);
      },
      kills: 1,
      error: "kill EPERM",
    },
    {
      name: "leaves a descendant on its streams",
      run: ({ child, supplied }) => {
        child.exit(0);
        supplied.elapse(GRACE);
        supplied.elapse(GRACE);
      },
      destroyed: true,
      error: "@ttsc/graph: peer shutdown could not be joined",
    },
    {
      name: "survives being killed",
      run: ({ supplied }) => {
        supplied.elapse(GRACE);
        supplied.elapse(GRACE);
      },
      kills: 1,
      destroyed: true,
      error: "@ttsc/graph: peer shutdown could not be joined",
    },
  ];
  for (const scene of scenes) {
    const opened = open(scene.child);
    const { child, peer, supplied } = opened;
    scene.before?.(child);
    peer.write("request\n", () => undefined);
    const closing = peer.close(true) as Promise<void>;
    assert.equal(peer.close(true), closing, scene.name);
    let settled = false;
    void closing.then(
      () => (settled = true),
      () => (settled = true),
    );
    await settle();
    assert.equal(settled, false, `${scene.name}: joined too early`);
    await scene.run(opened);
    await settle();
    assert.equal(settled, true, `${scene.name}: never settled`);
    if (scene.error === undefined) await closing;
    else await assert.rejects(closing, { message: scene.error }, scene.name);
    assert.deepEqual(
      child.kills,
      Array.from({ length: scene.kills ?? 0 }, () => "SIGKILL"),
      scene.name,
    );
    assert.deepEqual(supplied.due(), [], `${scene.name}: left a timer`);
    if (scene.destroyed)
      for (const stream of [child.stdin, child.stdout, child.stderr])
        assert.equal(stream.destroyed, true, scene.name);
    assert.equal(child.unreferenced, scene.destroyed === true, scene.name);
  }

  // An owner that never waits for the end must not lose its own process to it.
  const unheard: unknown[] = [];
  const hear = (reason: unknown) => unheard.push(reason);
  process.on("unhandledRejection", hear);
  try {
    open().child.close(null, "SIGKILL");
    await settle();
  } finally {
    process.off("unhandledRejection", hear);
  }
  assert.deepEqual(unheard, []);

  // A program that ended before its shutdown is joined without a signal.
  const { child, peer, supplied } = open();
  assert.equal(peer.alive(), true);
  child.close(1);
  assert.equal(peer.alive(), false);
  await peer.close(true);
  assert.deepEqual([child.kills, supplied.due()], [[], []]);

  // 4. A program that never started.
  const signals: unknown[] = [];
  const refused = Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    signalCode: null,
    kill: (signal?: string) => signals.push(signal) > 0,
    unref: () => undefined,
  });
  let unstarted: ReturnType<typeof open> | undefined;
  assert.doesNotThrow(() => {
    unstarted = open(refused as unknown as SuppliedChild);
  }, "a refused start ended its caller");
  assert.equal(unstarted!.peer.alive(), false);
  unstarted!.peer.write("request\n", () => undefined);
  const refusal = unstarted!.peer.close(true) as Promise<void>;
  await settle();
  // The clock runs out before Node tells the error.
  unstarted!.supplied.elapse(GRACE);
  refused.exitCode = -24;
  refused.emit("error", new Error("spawn EMFILE"));
  refused.emit("close", -24, null);
  await assert.rejects(refusal, { message: "spawn EMFILE" });
  assert.deepEqual(unstarted!.events, ["error: spawn EMFILE"]);
  assert.deepEqual([signals, unstarted!.supplied.due()], [[], []]);
}

/** Open the transport over a supplied program, recording its events. */
function open(
  child: SuppliedChild = new SuppliedChild(),
  options: Parameters<typeof TtscGraphLinePeer.open>[3] = { stderr: "capture" },
) {
  const supplied = suppliedGraphHost({ temporary: "", spawn: () => child });
  const events: string[] = [];
  const peer = TtscGraphLinePeer.open(
    "/producer",
    ["serve", "--cwd", "two words"],
    {
      line: (line) => events.push(line),
      error: (error) => events.push(`error: ${error.message}`),
      exit: (code, signal) => events.push(`exit: ${code} ${signal}`),
    },
    options,
    supplied.host,
  );
  return { child, peer, supplied, events };
}
