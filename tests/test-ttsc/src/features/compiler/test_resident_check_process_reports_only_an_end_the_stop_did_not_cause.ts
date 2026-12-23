import assert from "node:assert/strict";
import path from "node:path";
import { inspect } from "node:util";

import { ResidentCheckProcessHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessHost";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";

/**
 * Verifies the owner of a `check-serve` host pairs every reply with its request
 * and reports a host's end only when the stop did not cause it.
 *
 * A host in the middle of a check cannot read the end of its input, so the
 * owner kills it after a grace period. That kill, and a Ctrl+C that reached the
 * host first, once made an ordinary `ttsc --watch` stop end with exit code 2
 * (samchon/ttsc#2311). Hiding any other end would lose the user's crash.
 *
 * 1. Read what the owner starts and writes, and the optional reply fields.
 * 2. Send every malformed reply, and require the owner to retire the host.
 * 3. End a host in each way it can end, before and after the stop, on Windows and
 *    elsewhere.
 * 4. Leave a host that survives even the forced end and never stops writing, and
 *    require the owner to say so instead of authorizing a replacement.
 * 5. Block the event loop until just behind each deadline of a stop: before the
 *    host got the end of its input, while it ends, and while it dies. Require
 *    the verdict of a loop that was never blocked.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner runs against a host that lives in this process behind the start function the owner takes; its start request, written lines, results, signals and closing outcome are observed.
 * @evidence contracts/testing.md#independent-expectations Each row authors one end or one reply line, and the issue decides which ends are an ordinary stop.
 * @evidence contracts/testing.md#distinguishing-cases The same forced end succeeds for a busy host and fails for an idle one. The interrupt code of Windows is an ordinary status elsewhere, and a natural exit during the grace period stays graceful, also when the loop was blocked past that period.
 * @evidence contracts/testing.md#execution-ownership The case starts no process; its shortened grace periods run concurrently, except the three that block the loop.
 */
export async function test_resident_check_process_reports_only_an_end_the_stop_did_not_cause(): Promise<void> {
  const open = (
    program: AuthoredHostProcess.IProgram,
    platform: NodeJS.Platform = "linux",
    // Only a host that must be ended by force meets its grace period. Any other
    // host ends by itself, however late a loaded machine lets it.
    grace = 60_000,
  ) => {
    const starter = AuthoredHostProcess.starter(program);
    const owner = new ResidentCheckProcessHost(
      { args: ["check-serve"], binary: "/host", cwd: "/x", env: { A: "1" } },
      starter.start,
      grace,
      platform,
    );
    return { owner, host: starter.hosts[0]! };
  };
  const reply = {
    status: 0,
    stdout: "out",
    stderr: "err",
    telemetry: { pid: 7, programLoads: 1, programUpdates: 2, reused: true },
  };
  const answering = (value: unknown) => ({
    line: (_: string, host: AuthoredHostProcess) =>
      void host.stdout.write(
        `${typeof value === "string" ? value : JSON.stringify(value)}\n`,
      ),
  });

  // 1. One request, and what the owner makes of the reply.
  const lines: string[] = [];
  const program = path.resolve("a.ts");
  const healthy = open({
    line: (line, host) => {
      lines.push(line);
      host.stdout.write(
        `${JSON.stringify(
          line === "first"
            ? reply
            : {
                ...reply,
                membership: "moved",
                programFiles: [program, "bundled:///libs/lib.d.ts"],
                hostInputs: [program],
                hostInputHashes: { [program]: null },
                typeScriptDiagnosticsReported: true,
                unknown: 1,
              },
        )}\n`,
      );
    },
  });
  assert.deepEqual(healthy.host.command, {
    args: ["check-serve"],
    binary: "/host",
    options: { cwd: "/x", env: { A: "1" }, windowsHide: true },
  });
  assert.deepEqual(
    await Promise.all([
      healthy.owner.request("first\n"),
      healthy.owner.request("second\n"),
    ]),
    [
      { ...reply, diagnostics: [] },
      {
        ...reply,
        diagnostics: [],
        membership: "moved",
        programFiles: [program, "bundled:///libs/lib.d.ts"],
        hostInputs: [program],
        hostInputHashes: { [program]: null },
        typeScriptDiagnosticsReported: true,
      },
    ],
  );
  assert.deepEqual(lines, ["first", "second"]);
  const ledger = new TestFailureLedger();
  for (const [name, optional, taken] of [
    // The host believes a refused list is held, so the client is told.
    [
      "relative Program file",
      { programFiles: ["a.ts"] },
      { programFilesHeld: false },
    ],
    ["empty Program", { programFiles: [] }, { programFilesHeld: false }],
    [
      "the files of the last list",
      { programFilesUnchanged: true },
      { programFilesHeld: true },
    ],
    ["unproven files", { programFilesUnchanged: 1 }, {}],
    ["unknown membership", { membership: "other" }, {}],
    ["unproven diagnostics", { typeScriptDiagnosticsReported: 1 }, {}],
  ] as const)
    await ledger.rowAsync(name, async () => {
      const { owner } = open(answering({ ...reply, ...optional }));
      try {
        assert.deepEqual(await owner.request("x\n"), {
          ...reply,
          ...taken,
          diagnostics: [],
        });
      } finally {
        await owner.close();
      }
    });
  ledger.throwIfFailed("a reply took a field without its proof");

  // 2. Replies no request can take.
  const { telemetry } = reply;
  for (const malformed of [
    "not-json",
    [],
    null,
    { ...reply, status: "0" },
    { ...reply, status: 0.5 },
    { ...reply, stdout: null },
    { ...reply, stderr: undefined },
    { ...reply, telemetry: undefined },
    { ...reply, telemetry: { ...telemetry, pid: "7" } },
    { ...reply, telemetry: { ...telemetry, programLoads: 0.5 } },
    { ...reply, telemetry: { ...telemetry, programUpdates: undefined } },
    { ...reply, telemetry: { ...telemetry, reused: 1 } },
    { ...reply, hostInputs: ["a.json"] },
    { ...reply, hostInputHashes: { [program]: null } },
    { ...reply, hostInputs: [program], hostInputHashes: { [program]: 1 } },
  ])
    await ledger.rowAsync(inspect(malformed), async () => {
      const { owner, host } = open(answering(malformed));
      const [first, second] = await Promise.allSettled([
        owner.request("x\n"),
        owner.request("y\n"),
      ]);
      const [later] = await Promise.allSettled([owner.request("z\n")]);
      for (const settled of [first, second, later]) {
        assert.ok(settled.status === "rejected");
        assert.match(String(settled.reason), /malformed reply/);
      }
      await owner.waitForExit();
      assert.equal(host.running, false);
    });
  ledger.throwIfFailed("a malformed reply was accepted");
  const chatty = open({});
  chatty.host.stdout.write(`${JSON.stringify(reply)}\n`);
  await chatty.owner.waitForExit();
  await assert.rejects(chatty.owner.request("x\n"), /unsolicited reply/);

  // 3. The ends of a host.
  /** Stop a host that ends by `end` once it is asked, or before. */
  const stop = async (props: {
    busy?: boolean;
    end: number | NodeJS.Signals;
    platform?: NodeJS.Platform;
    when: "before" | "asked";
    text?: string;
  }): Promise<void> => {
    const { owner, host } = open({ deaf: true }, props.platform);
    const owed = props.busy
      ? assert.rejects(owner.request("x\n"), /disposed|exited|boom/)
      : undefined;
    if (props.text !== undefined) host.stderr.write(props.text);
    if (props.when === "before") {
      host.exit(props.end);
      await owner.waitForExit();
    }
    const closing = owner.close();
    if (props.when === "asked") host.exit(props.end);
    await Promise.all([closing, owed]);
  };
  const forced = async (busy: boolean): Promise<NodeJS.Signals[]> => {
    // The same period also bounds the close that follows the kill.
    const { owner, host } = open({ deaf: true }, "linux", 100);
    const owed = busy
      ? assert.rejects(owner.request("x\n"), /disposed/)
      : undefined;
    const closing = Promise.all([owner.close(), owner.close(), owed]);
    await closing;
    return host.signals;
  };
  await Promise.all([
    healthy.owner.close(),
    stop({ when: "asked", end: 0 }),
    stop({ when: "asked", end: 0, busy: true }),
    stop({ when: "before", end: 0 }),
    stop({ when: "before", end: "SIGINT" }),
    stop({ when: "before", end: "SIGINT", busy: true }),
    stop({ when: "asked", end: "SIGINT", busy: true }),
    // A closed terminal ends the host together with its owner.
    stop({ when: "before", end: "SIGHUP" }),
    stop({ when: "before", end: "SIGHUP", busy: true }),
    stop({ when: "before", end: 0xc000013a, platform: "win32" }),
    assert.rejects(
      stop({ when: "before", end: 0xc000013a }),
      /exited \(code 3221225786\)/,
    ),
    assert.rejects(stop({ when: "before", end: 3 }), /exited \(code 3\)/),
    assert.rejects(stop({ when: "asked", end: 3 }), /exited \(code 3\)/),
    assert.rejects(
      stop({ when: "before", end: "SIGTERM" }),
      /exited \(code null, signal SIGTERM\)/,
    ),
    assert.rejects(
      stop({ when: "before", end: "SIGKILL", busy: true }),
      /signal SIGKILL/,
    ),
    assert.rejects(
      stop({ when: "before", end: 2, busy: true, text: "panic: boom\n" }),
      /^Error: panic: boom$/,
    ),
    forced(true).then((signals) => assert.deepEqual(signals, ["SIGKILL"])),
    assert.rejects(forced(false), /required forced termination/),
  ]);
  const broken = open({
    line: (_, host) => host.stdin.destroy(new Error("write EPIPE")),
  });
  await assert.rejects(broken.owner.request("x\n"), /EPIPE/);
  const cut = open({
    line: (_, host) => host.stdout.destroy(new Error("read ECONNRESET")),
  });
  await assert.rejects(cut.owner.request("x\n"), /ECONNRESET/);
  const missing = open({
    line: (_, host) => host.emit("error", new Error("spawn ENOENT")),
  });
  await assert.rejects(missing.owner.request("x\n"), /ENOENT/);

  // 4. A host that nothing ends is never reported as closed. Its output keeps
  // the loop awake all the time, which must not postpone the verdict.
  const immortal = open({ deaf: true, ignores: ["SIGKILL"] }, "linux", 5);
  const chatter = (): void => {
    if (immortal.host.stdout.destroyed) return;
    immortal.host.stdout.write("x\n");
    setImmediate(chatter);
  };
  chatter();
  const unclosed = /did not close after termination/;
  await Promise.all([
    assert.rejects(immortal.owner.close(), unclosed),
    assert.rejects(immortal.owner.waitForExit(), unclosed),
  ]);
  assert.equal(immortal.host.held, false, "and keeps no process alive");
  assert.equal(immortal.host.stdout.destroyed, true);

  // 5. Synchronous work of the owner's thread, such as a plugin's build, that
  // outlasts a deadline. The end waits behind the expired timer.
  const grace = 100;
  // Just behind the deadline, the lateness of the timer tells nothing.
  const block = (): void =>
    void Atomics.wait(
      new Int32Array(new SharedArrayBuffer(4)),
      0,
      0,
      grace + 10,
    );
  const endWhileBlocked = (
    host: AuthoredHostProcess,
    end: number | NodeJS.Signals,
  ): void => {
    setImmediate(() => host.exit(end));
    block();
  };
  await ledger.rowAsync("asked just before the loop was blocked", async () => {
    const { owner, host } = open({ deaf: true }, "linux", grace);
    // As a pipe does, the end of the input reaches the host in a later turn.
    host.stdin._final = (done) =>
      void setImmediate(() => {
        done();
        host.exit(0);
      });
    // From here, the expired timers run before that turn.
    await new Promise((resolve) => setImmediate(resolve));
    const closed = owner.close();
    await new Promise<void>((resolve) => process.nextTick(resolve));
    block();
    await closed;
    assert.deepEqual(host.signals, [], "a host nobody asked is not killed");
  });
  // The kill of a host that has ended changes nothing, here as in the system.
  await ledger.rowAsync("ended while the loop was blocked", async () => {
    const { owner, host } = open(
      { deaf: true, ignores: ["SIGKILL"] },
      "linux",
      grace,
    );
    const closed = owner.close();
    await new Promise((resolve) => setImmediate(resolve));
    endWhileBlocked(host, 0);
    await closed;
  });
  // The forced end is on its way when the loop is blocked.
  await ledger.rowAsync("killed before the loop was blocked", async () => {
    const { owner, host } = open(
      { deaf: true, ignores: ["SIGKILL"] },
      "linux",
      grace,
    );
    const closed = assert.rejects(owner.close(), /required forced termination/);
    while (host.signals.length === 0)
      await new Promise((resolve) => setImmediate(resolve));
    endWhileBlocked(host, "SIGKILL");
    await closed;
    await owner.waitForExit();
  });
  ledger.throwIfFailed("a host was judged before its end was heard");
}
