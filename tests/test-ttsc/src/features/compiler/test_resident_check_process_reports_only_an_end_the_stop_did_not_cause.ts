import assert from "node:assert/strict";
import path from "node:path";
import { inspect } from "node:util";

import { ResidentCheckProcessHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessHost";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";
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
 *    elsewhere. Close its input, or refuse a write, before a request reaches
 *    it. Let one live on with a broken or a closed output, and require that
 *    cause after the grace period.
 * 4. Leave a host that survives even the forced end, and require the owner to say
 *    so instead of authorizing a replacement.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner runs against a host that lives in this process behind the start function the owner takes; its start request, written lines, results, signals and closing outcome are observed.
 * @evidence contracts/testing.md#independent-expectations Each row authors one end or one reply line, and the issue decides which ends are an ordinary stop.
 * @evidence contracts/testing.md#distinguishing-cases The same forced end succeeds for a busy host and fails for an idle one. The interrupt code of Windows is an ordinary status elsewhere, and a natural exit during the grace period stays graceful.
 * @evidence contracts/testing.md#execution-ownership The case starts no process and ends each grace period itself.
 */
export async function test_resident_check_process_reports_only_an_end_the_stop_did_not_cause(): Promise<void> {
  const open = (
    program: AuthoredHostProcess.IProgram,
    platform: NodeJS.Platform = "linux",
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
      healthy.owner.request("first"),
      healthy.owner.request("second"),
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
    [
      "a host that compares its texts",
      { answersCandidates: true },
      { answersCandidates: true },
    ],
    ["an unproven comparison", { answersCandidates: 1 }, {}],
    [
      "a host that names lookups",
      { answersLookups: true, lookups: { files: ["a"], lines: [] } },
      { answersLookups: true, lookups: { files: ["a"], lines: [] } },
    ],
    [
      "unproven lookups",
      { answersLookups: 1, lookups: { files: [1], lines: [] } },
      {},
    ],
    ["unproven diagnostics", { typeScriptDiagnosticsReported: 1 }, {}],
  ] as const)
    await ledger.rowAsync(name, async () => {
      const { owner } = open(answering({ ...reply, ...optional }));
      try {
        assert.deepEqual(await owner.request("x"), {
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
    { ...reply, workspaceConfigs: ["tsconfig.json"] },
    { ...reply, workspaceInputs: { [program]: "newer" } },
  ])
    await ledger.rowAsync(inspect(malformed), async () => {
      const { owner, host } = open(answering(malformed));
      const [first, second] = await Promise.allSettled([
        owner.request("x"),
        owner.request("y"),
      ]);
      const [later] = await Promise.allSettled([owner.request("z")]);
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
  await assert.rejects(chatty.owner.request("x"), /unsolicited reply/);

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
      ? assert.rejects(owner.request("x"), /disposed|exited|boom/)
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
  // Each host that must be ended by force has a period of its own, which the
  // case ends. Any other host ends by itself, and no period ends for it.
  const forced = async (
    busy: boolean,
    grace: number,
  ): Promise<NodeJS.Signals[]> => {
    const { owner, host } = open({ deaf: true }, "linux", grace);
    const owed = busy
      ? assert.rejects(owner.request("x"), /disposed/)
      : undefined;
    const closing = Promise.all([owner.close(), owner.close(), owed]);
    await Promise.all([closing, expireTimer(grace)]);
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
    forced(true, 100).then((signals) => assert.deepEqual(signals, ["SIGKILL"])),
    assert.rejects(forced(false, 200), /required forced termination/),
  ]);
  const broken = open({
    line: (_, host) => host.stdin.destroy(new Error("write EPIPE")),
  });
  await assert.rejects(broken.owner.request("x"), /EPIPE/);
  // The host may still tell why it broke its output. It lives on, so the pipe
  // is all there is to tell.
  for (const [grace, reason, cause] of [
    [400, new Error("read ECONNRESET"), /^Error: read ECONNRESET$/],
    [500, undefined, /^Error: ttsc: resident check host closed its output$/],
  ] as const) {
    const cut = open(
      { line: (_, host) => host.stdout.destroy(reason) },
      "linux",
      grace,
    );
    await Promise.all([
      assert.rejects(cut.owner.request("x"), cause),
      cut.owner.waitForExit(),
      expireTimer(grace),
    ]);
  }
  const missing = open({
    line: (_, host) => host.emit("error", new Error("spawn ENOENT")),
  });
  await assert.rejects(missing.owner.request("x"), /ENOENT/);
  const closed = open({});
  closed.host.stdin.destroy();
  for (const line of ["x", "y"])
    await assert.rejects(closed.owner.request(line), /host stdin is closed$/);
  const refused = open({ refuse: () => new Error("write EIO") });
  await Promise.all(
    ["x", "y"].map((line) =>
      assert.rejects(refused.owner.request(line), /write EIO/),
    ),
  );
  await Promise.all([closed.owner.waitForExit(), refused.owner.waitForExit()]);
  const thrown = open(
    {
      refuse: () => {
        throw new Error("write EIO");
      },
    },
    "linux",
    300,
  );
  await Promise.all([
    assert.rejects(thrown.owner.request("x"), /write EIO/),
    thrown.owner.waitForExit(),
    // The host lives on, and the end of its input never reaches it either.
    expireTimer(300).then(() => expireTimer(300)),
  ]);
  assert.equal(thrown.host.running, false, "a host that hears nothing ends");

  // 4. A host that nothing ends is never reported as closed.
  const immortal = open({ deaf: true, ignores: ["SIGKILL"] }, "linux", 5);
  const unclosed = /did not close after termination/;
  const refusals = Promise.all([
    assert.rejects(immortal.owner.close(), unclosed),
    assert.rejects(immortal.owner.waitForExit(), unclosed),
  ]);
  await expireTimer(5);
  assert.deepEqual(immortal.host.signals, ["SIGKILL"]);
  await expireTimer(5);
  await refusals;
  assert.equal(immortal.host.held, false, "and keeps no process alive");
  assert.equal(immortal.host.stdout.destroyed, true);
}
