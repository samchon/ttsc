import assert from "node:assert/strict";

import { AuthoredWatchLoop } from "../../internal/AuthoredWatchLoop";

/**
 * Verifies every way to stop a watch ends it once, after the running build, and
 * with the status of the last completed one.
 *
 * A watch that leaves its build behind leaves a process writing outputs. One
 * that holds an interrupt back while it waits cannot be ended by its user.
 *
 * 1. Send the parent's channel what is no stop: the watch goes on.
 * 2. Stop an idle watch twice, by each signal, a closed channel and a request:
 *    session and watchers are closed once, the signals are released, and the
 *    status is that of the build before. Only the request is answered. A change
 *    that a delegated project tells afterwards is not asked for and builds
 *    nothing.
 * 3. Stop during a build: the watch waits for it and prints nothing of it, whether
 *    it is refused or completes. No build completed, so the status is success.
 *    A parent that waits for the watch to settle gets no answer any more.
 * 4. Interrupt again while it waits: that ends the process, since the watch no
 *    longer holds it, while the signals a closing terminal repeats do not.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop runs with the real topology over a real project; its replies, held signals, open watchers and exit status are observed.
 * @evidence contracts/testing.md#independent-expectations The exit status is that of the authored last build, and a process ends by a signal nobody holds.
 * @evidence contracts/testing.md#distinguishing-cases Four signals, a closed channel and a request, each on an idle and a building watch; the building one is refused for all and completes for a signal and the request.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary projects; events, builds and signals are supplied, so no process, thread or native watcher starts.
 */
export async function test_watch_loop_stops_once_and_waits_for_its_build(): Promise<void> {
  const ways: [string, (watch: AuthoredWatchLoop.Watch) => void][] = [
    ["SIGINT", (watch) => watch.signal("SIGINT")],
    ["SIGTERM", (watch) => watch.signal("SIGTERM")],
    // A closed terminal or console window, and Ctrl+Break on Windows.
    ["SIGHUP", (watch) => watch.signal("SIGHUP")],
    ["SIGBREAK", (watch) => watch.signal("SIGBREAK")],
    ["disconnect", (watch) => watch.host.emit("disconnect")],
    [
      "stop",
      (watch) =>
        watch.host.emit("message", { id: "end", type: "ttsc.watch.stop" }),
    ],
  ];
  // How a build ends matters to a signal and to the parent's request, not to
  // which signal.
  const outcomes = (name: string): string[] =>
    name === "SIGINT" || name === "stop"
      ? ["refused", "completed"]
      : ["refused"];
  const projects = await AuthoredWatchLoop.projects(
    ways.reduce((count, [name]) => count + 1 + outcomes(name).length, 0),
  );
  for (const [name, end] of ways) {
    // 1. After a failed build, which nothing follows.
    const idle = AuthoredWatchLoop.open(projects.shift()!);
    idle.next(() => ({ status: 3 }));
    await idle.settle();
    for (const message of [
      undefined,
      null,
      "ttsc.watch.stop",
      { type: "ttsc.watch.stop" },
      { id: "", type: "ttsc.watch.stop" },
      { id: 1, type: "ttsc.watch.stop" },
      { id: "x", type: "other" },
    ])
      idle.host.emit("message", message);
    assert.equal(await idle.settle(), 1, "no other message ends the watch");

    // 2.
    end(idle);
    end(idle);
    await idle.ended;
    assert.equal(idle.host.exitCode, 3, name);
    assert.deepEqual(idle.closed, ["session"], name);
    assert.deepEqual(idle.held(), [], "signals are released");
    assert.equal(idle.active(), 0, "no watcher stays");
    assert.deepEqual(
      [idle.host.listenerCount("message"), idle.host.connected],
      [0, false],
    );
    assert.deepEqual(
      idle.sent.filter(({ type }) => type === "ttsc.watch.stopped"),
      name === "stop"
        ? [{ id: "end", status: 3, type: "ttsc.watch.stopped" }]
        : [],
    );
    idle.delegate.onChange({ kind: "compiler", path: idle.at("main.ts") }, () =>
      assert.fail("an ended watch asks for no batch"),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(idle.builds.length, 1, `${name} is followed by no build`);
    assert.deepEqual(idle.errors, []);

    for (const outcome of outcomes(name)) {
      // 3. During a build, whose host the stop ends, or which still completes.
      const busy = AuthoredWatchLoop.open(projects.shift()!);
      let release!: () => void;
      const running = new Promise<void>((resolve) => (release = resolve));
      const started = new Promise<void>((resolve) =>
        busy.next(async () => {
          resolve();
          await running;
          if (outcome === "refused") throw new Error("the host was stopped");
          return { status: 4, stdout: "late\n" };
        }),
      );
      await started;
      busy.output.length = 0;
      busy.host.emit("message", { id: "late", type: "ttsc.watch.settle" });
      const retired = new Promise<void>((resolve) =>
        busy.thread.once("exit", () => resolve()),
      );
      end(busy);
      let over = false;
      void busy.ended.then(() => (over = true));
      // Once the topology's thread has ended, only the build is left.
      await retired;
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(over, false, `${name} waits for the running build`);

      // 4. A terminal that closes may send its signal twice.
      assert.deepEqual(busy.held(), ["SIGTERM", "SIGHUP"], name);
      for (const signal of busy.held()) busy.signal(signal);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(over, false, `${name} is not cut by another signal`);
      release();
      await busy.ended;
      assert.deepEqual(busy.held(), [], "signals are released at last");
      assert.equal(
        busy.sent.filter(({ type }) => type === "ttsc.watch.stopped").length,
        name === "stop" ? 1 : 0,
      );
      assert.equal(
        busy.sent.some(({ id }) => id === "late"),
        false,
        "a watch that ended did not settle",
      );
      assert.deepEqual(
        [busy.host.exitCode, busy.output, busy.errors, busy.builds.length],
        [0, [], [], 1],
        `${name} during a build is no failure`,
      );
      if (name === "stop")
        assert.equal(busy.sent.at(-1)!.status, null, "no build completed");
    }
  }
}
