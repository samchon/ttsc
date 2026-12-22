import assert from "node:assert/strict";
import { getEventListeners } from "node:events";

import { ResidentTransformProcess } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformProcess";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";

/**
 * Verifies the client of a resident `serve` host gives every reply to the
 * request it answers, and settles every request when the host ends.
 *
 * Replies carry no request name. One that is lost, doubled or late would hand a
 * file the text of another file, and a request nobody settles hangs an editor.
 *
 * 1. Read what the client starts and writes, and answer concurrent requests in
 *    order, across split and joined lines.
 * 2. Refuse malformed and mismatched replies.
 * 3. End or break the host while two requests wait, with its output ending before
 *    and after its cause is known, and require the cause in both errors and in
 *    the error of a later request.
 * 4. Cancel before and after a request is written.
 * 5. Stop hosts that obey, ignore a cooperative signal or already ended.
 *
 * @evidence contracts/testing.md#behavioral-verification The production client runs against a host that lives in this process behind the start function the client takes; its start request, written lines, results, signals and listeners are observed.
 * @evidence contracts/testing.md#independent-expectations Literal request files, reply lines, standard error texts and exit codes define every result.
 * @evidence contracts/testing.md#distinguishing-cases A mismatched shape consumes one slot while a malformed line retires the host; each end of a host, a cancellation before the write and one after it, and an obeying and an ignoring host are separate rows.
 * @evidence contracts/testing.md#execution-ownership The case starts no process and waits only for shortened grace periods.
 */
export async function test_resident_transform_process_settles_every_request_when_its_host_ends(): Promise<void> {
  const open = (program: AuthoredHostProcess.IProgram, grace?: number) => {
    const starter = AuthoredHostProcess.starter(program);
    const client = new ResidentTransformProcess(
      {
        args: ["serve", "--cwd=x"],
        binary: "/host",
        cwd: "/x",
        env: { A: "1" },
      },
      starter.start,
      grace,
    );
    return { client, host: starter.hosts[0]! };
  };
  const ask = (client: ResidentTransformProcess, file: string) =>
    client.request({ file }, "transform");

  // 1. The request and the order of replies.
  const lines: string[] = [];
  const echo = open({
    line: (line, host) => {
      lines.push(line);
      const { file, update } = JSON.parse(line);
      const reply =
        update !== undefined
          ? { updated: false }
          : file === "missing.ts"
            ? { found: false, typescript: "" }
            : file === "swapped.ts"
              ? { updated: true }
              : file === "textless.ts"
                ? { found: true }
                : { found: true, typescript: `echo:${file} é` };
      const bytes = Buffer.from(`${JSON.stringify(reply)}\n`);
      for (const byte of bytes) host.stdout.write(Buffer.from([byte]));
    },
  });
  assert.deepEqual(echo.host.command, {
    args: ["serve", "--cwd=x"],
    binary: "/host",
    options: { cwd: "/x", env: { A: "1" }, windowsHide: true },
  });
  const replies = await Promise.all([
    ask(echo.client, "a.ts"),
    echo.client.request({ update: "a.ts", content: "\n" }, "update"),
    ask(echo.client, "missing.ts"),
    ask(echo.client, "b.ts"),
  ]);
  assert.deepEqual(lines, [
    '{"file":"a.ts"}',
    '{"update":"a.ts","content":"\\n"}',
    '{"file":"missing.ts"}',
    '{"file":"b.ts"}',
  ]);
  assert.deepEqual(
    replies.map((reply) => reply.typescript ?? reply.updated),
    ["echo:a.ts é", false, "", "echo:b.ts é"],
  );
  const joined = open({
    line: (line, host) => {
      if (JSON.parse(line).file === "b.ts")
        host.stdout.write(
          '{"found":true,"typescript":"1"}\n{"found":true,"typescript":"2"}\n',
        );
    },
  });
  assert.deepEqual(
    (
      await Promise.all([
        ask(joined.client, "a.ts"),
        ask(joined.client, "b.ts"),
      ])
    ).map((reply) => reply.typescript),
    ["1", "2"],
  );

  // 2. Replies no request can take.
  await assert.rejects(
    ask(echo.client, "swapped.ts"),
    /invalid transform reply/,
  );
  await assert.rejects(
    ask(echo.client, "textless.ts"),
    /invalid transform reply/,
  );
  assert.equal((await ask(echo.client, "c.ts")).typescript, "echo:c.ts é");
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  await assert.rejects(echo.client.request(cyclic, "transform"), /circular/i);
  assert.equal((await ask(echo.client, "d.ts")).typescript, "echo:d.ts é");
  const corrupt = open({
    line: (_, host) =>
      void host.stdout.write('not-json\n{"found":true,"typescript":"late"}\n'),
  });
  await refuses(corrupt, /malformed reply/);

  // 3. Every end of a host, with the cause the user needs.
  // Node may read the end of stdout before the panic text and the exit code
  // (samchon/ttsc#2735). Rows with a grace period are hosts whose close never
  // comes by itself.
  const ends: [RegExp, (host: AuthoredHostProcess) => void, number?][] = [
    [
      /^Error: panic: boom$/,
      (host) => {
        host.stderr.write("panic: ");
        host.stderr.write("boom\n");
        host.exit(2);
      },
    ],
    [/exited \(code 7\)$/, (host) => host.exit(7)],
    [/exited \(code 0\)$/, (host) => host.exit(0)],
    [/exited \(code null, signal SIGSEGV\)$/, (host) => host.exit("SIGSEGV")],
    [/ENOENT/, (host) => host.emit("error", new Error("spawn ENOENT"))],
    [/EPIPE/, (host) => host.stdin.destroy(new Error("write EPIPE"))],
    [/ECONNRESET/, (host) => host.stdout.destroy(new Error("ECONNRESET")), 5],
    [
      /exited \(code 8\)$/,
      (host) => {
        host.stdout.end();
        void turn()
          .then(turn)
          .then(() => host.exit(8));
      },
    ],
    [
      /^Error: panic: late$/,
      (host) => {
        host.stdout.end();
        void turn()
          .then(turn)
          .then(() => {
            host.stderr.write("panic: late\n");
            host.exit(2);
          });
      },
    ],
    [
      /exited \(code 9\)$/,
      (host) => {
        host.stdin.destroy(new Error("write EPIPE"));
        host.exit(9);
      },
    ],
    [
      // Another process still holds the standard error of the dead host.
      /exited \(code 4\)$/,
      (host) => {
        host.stdout.end();
        host.exitCode = 4;
      },
      5,
    ],
    [/closed its output$/, (host) => void host.stdout.end(), 5],
  ];
  const ledger = new TestFailureLedger();
  for (const [cause, end, grace] of ends)
    await ledger.rowAsync(String(cause), () => {
      // Two requests wait, and the host ends once, at the first of them.
      let ended = false;
      const line = (_: string, host: AuthoredHostProcess): void => {
        if (ended) return;
        ended = true;
        end(host);
      };
      return refuses(open({ line }, grace), cause);
    });
  ledger.throwIfFailed("an end of the host lost its cause or a request");
  const verbose = open({
    line: (_, host) => {
      host.stderr.write("first");
      host.stderr.write("x".repeat(64 << 10));
      host.exit(1);
    },
  });
  await refuses(verbose, /^Error: x+$/);
  // A request made after the output ended waits for the same cause, and a stop
  // does not wait for it.
  for (const stopped of [false, true]) {
    const { client, host } = open({});
    const before = ask(client, "a.ts");
    host.stdout.end();
    await turn();
    await turn();
    const owed = Promise.allSettled([before, ask(client, "b.ts")]);
    if (stopped) client.dispose();
    else host.exit(5);
    for (const outcome of await owed) {
      assert.ok(outcome.status === "rejected");
      assert.match(
        String(outcome.reason),
        stopped ? /host disposed$/ : /exited \(code 5\)$/,
      );
    }
  }

  // 4. Cancellation. Before the write it concerns one caller only.
  const listening = new AbortController();
  const early = new AbortController();
  early.abort("closed");
  await assert.rejects(
    echo.client.request({ file: "x.ts" }, "transform", {
      signal: early.signal,
    }),
    { name: "AbortError", message: /cancelled: closed$/ },
  );
  assert.equal(lines.includes('{"file":"x.ts"}'), false);
  const slow = open({});
  const cancelled = slow.client.request({ file: "x.ts" }, "transform", {
    signal: listening.signal,
  });
  const collateral = ask(slow.client, "y.ts");
  slow.host.stderr.write("still working\n");
  await turn();
  listening.abort("closed");
  await assert.rejects(cancelled, {
    name: "AbortError",
    message: /cancelled: closed$/,
  });
  await assert.rejects(
    collateral,
    /retired after another request was cancelled: closed: still working$/,
  );
  assert.equal(getEventListeners(listening.signal, "abort").length, 0);
  assert.equal(slow.host.running, false);

  // 5. Stopping.
  const waiting = ask(joined.client, "a.ts");
  joined.client.dispose();
  joined.client.dispose();
  await assert.rejects(waiting, /host disposed$/);
  await assert.rejects(ask(joined.client, "a.ts"), /host disposed$/);
  assert.deepEqual(joined.host.signals, ["SIGTERM"]);
  const gone = open({});
  const owed = ask(gone.client, "a.ts");
  gone.host.exit(3);
  gone.client.dispose();
  await assert.rejects(owed, /exited \(code 3\)$/);
  assert.deepEqual(gone.host.signals, []);
  const chatty = open({});
  chatty.host.stdout.write("\n  \nunasked\n");
  await turn();
  await assert.rejects(ask(chatty.client, "a.ts"), /unsolicited reply/);
  const deaf = open({ deaf: true, ignores: ["SIGTERM"] }, 5);
  deaf.client.dispose();
  assert.deepEqual(deaf.host.signals, ["SIGTERM"]);
  // The client's own timer does not keep a process alive; this one does.
  const alive = setInterval(() => {}, 1_000);
  await new Promise((resolve) => deaf.host.once("exit", resolve));
  clearInterval(alive);
  assert.deepEqual(deaf.host.signals, ["SIGTERM", "SIGKILL"]);
  echo.client.dispose();
}

/** Two waiting requests and a later one all fail for `cause`. */
async function refuses(
  {
    client,
    host,
  }: { client: ResidentTransformProcess; host: AuthoredHostProcess },
  cause: RegExp,
): Promise<void> {
  const waiting = ["a.ts", "b.ts"].map((file) =>
    client.request({ file }, "transform"),
  );
  const outcomes = await Promise.allSettled(waiting);
  outcomes.push(
    ...(await Promise.allSettled([
      client.request({ file: "later.ts" }, "transform"),
    ])),
  );
  for (const outcome of outcomes) {
    assert.equal(outcome.status, "rejected", String(cause));
    assert.match(String((outcome as PromiseRejectedResult).reason), cause);
  }
  assert.equal(host.running, false, `the host ends: ${cause}`);
  assert.equal(host.stdin.destroyed, true);
}

function turn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
