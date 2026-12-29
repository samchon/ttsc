import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";

import { LineHost } from "../../../../../packages/ttsc/src/system/process/LineHost";
import { StartedChild } from "../../../../../packages/ttsc/src/system/process/StartedChild";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";
import { RefusedHostProcess } from "../../internal/RefusedHostProcess";

/**
 * Verifies the owner of a line host gets every line whole, one cause for its
 * loss, and the promise of its end only for a proven one.
 *
 * 1. Cut lines at every byte, join them in one chunk, end them in both ways and
 *    let them hold what other readers take for an end.
 * 2. Lose a host in each way. The cause is what the child died of, and a pipe that
 *    broke only when the child tells nothing better. Replies that a busy owner
 *    reads after the wait still arrive before the cause, and output without an
 *    end delays the cause by one more wait only.
 * 3. Throw in `line` and in `failed`. The first loses the host, and the second
 *    leaves the callback.
 * 4. Close a host that obeys, one that is deaf, one whose input nobody reads and
 *    one that nothing ends. Abandon one.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual LineHost and StartedChild run over an authored child with real streams. The case observes lines, causes, signals and what is left behind.
 * @evidence contracts/testing.md#independent-expectations Each row authors its bytes or its end, and the cause is a literal text.
 * @evidence contracts/testing.md#distinguishing-cases A host that tells the loss at the first broken pipe names the pipe where the exit code comes later. One that waits without a limit never tells it where a descendant keeps a pipe.
 * @evidence contracts/testing.md#execution-ownership A source unit without files. It ends every wait itself and starts no process.
 */
export async function test_line_host_tells_one_cause_and_proves_its_end(): Promise<void> {
  const failures = new TestFailureLedger();
  await failures.rowAsync("whole lines", reads);
  for (const [cause, end, waits] of ENDS)
    await failures.rowAsync(`lost by ${cause}`, () => loses(cause, end, waits));
  await failures.rowAsync("replies read after the wait", readsLate);
  await failures.rowAsync("output without an end", endsReading);
  await failures.rowAsync("a refused start", refuses);
  await failures.rowAsync("a throw of the owner", throws);
  await failures.rowAsync("a proven end", closes);
  await failures.rowAsync("an end that nothing proves", gives);
  await failures.rowAsync("an abandoned host", abandons);
  failures.throwIfFailed("a line, a cause or an end was wrong");
}

const GRACE = 5_000;

/** How a host is lost, its cause, and whether only the wait ends it. */
const ENDS: [string, (host: AuthoredHostProcess) => void, boolean?][] = [
  [
    "panic: boom",
    (host) => {
      host.stderr.write("panic: ");
      host.stderr.write("boom\n");
      host.exit(2);
    },
  ],
  ["host exited (code 0)", (host) => host.exit(0)],
  ["host exited (code null, signal SIGSEGV)", (host) => host.exit("SIGSEGV")],
  [
    "host exited (code 9)",
    (host) => {
      host.stdin.destroy(new Error("write EPIPE"));
      host.exit(9);
    },
  ],
  ["write EPIPE", (host) => host.stdin.destroy(new Error("write EPIPE"))],
  ["kill EPERM", (host) => host.emit("error", new Error("kill EPERM"))],
  [
    "read ECONNRESET",
    (host) => host.stdout.destroy(new Error("read ECONNRESET")),
    true,
  ],
  ["host closed its output", (host) => void host.stdout.end(), true],
  [
    // Another process still holds the error output of the dead child.
    "host exited (code 4)",
    (host) => {
      host.exitCode = 4;
      host.emit("exit", 4, null);
    },
    true,
  ],
];

function open(
  program: AuthoredHostProcess.IProgram,
  options: Partial<LineHost.Options> = {},
) {
  const process = new AuthoredHostProcess(program, {
    args: [],
    binary: "tool",
    options: {},
  });
  const lines: string[] = [];
  const causes: string[] = [];
  const host = new LineHost({
    child: StartedChild.start(() => process as unknown as ChildProcess),
    failed: ({ message }) => void causes.push(message),
    graceMs: GRACE,
    line: (line) => void lines.push(line),
    name: "host",
    stderr: "tail",
    ...options,
  });
  return { causes, host, lines, process };
}

/** Let the streams and the promises of a few turns settle. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; ++turn)
    await new Promise((resolve) => setImmediate(resolve));
}

async function reads(): Promise<void> {
  const texts = ["é€😀", "", "a\rb", "c\u2028d\u2029e", "x".repeat(100_000)];
  const joined = open({});
  joined.process.stdout.write(texts.map((text) => `${text}\r\n`).join(""));
  await settle();
  assert.deepEqual(joined.lines, texts);

  const cut = open({});
  const short = texts.slice(0, 4);
  for (const byte of Buffer.from(short.map((text) => `${text}\n`).join("")))
    cut.process.stdout.write(Buffer.from([byte]));
  cut.process.stdout.write("no end");
  await settle();
  assert.deepEqual(cut.lines, short);
  // What lay in the pipe at the exit still arrives, and the open rest does not.
  cut.process.stdout.write("\nlast\nrest");
  cut.process.exit(0);
  await settle();
  assert.deepEqual(cut.lines, [...short, "no end", "last"]);
  assert.deepEqual(cut.causes, ["host exited (code 0)"]);

  const sent: string[] = [];
  const asked = open({ line: (line) => void sent.push(line) });
  asked.host.write("one");
  asked.host.write("two");
  await settle();
  assert.deepEqual(sent, ["one", "two"]);
  assert.deepEqual([asked.causes, asked.host.failure], [[], undefined]);
  asked.host.abandon();
  joined.host.abandon();
}

async function loses(
  cause: string,
  end: (host: AuthoredHostProcess) => void,
  waits: boolean = false,
): Promise<void> {
  const { causes, host, lines, process } = open({ deaf: waits });
  end(process);
  await settle();
  if (waits) {
    assert.deepEqual(causes, [], "the cause was told before the wait ended");
    host.write("while it waits");
    await expireTimer(GRACE);
    await settle();
  }
  assert.deepEqual(causes, [cause]);
  assert.equal(host.failure?.message, cause);
  process.stdout.write("late\n");
  host.write("late");
  await settle();
  assert.deepEqual([lines, causes], [[], [cause]]);
  host.abandon();
  await settle();
  expireAllTimers();
  assert.deepEqual(causes, [cause]);
}

/**
 * A busy thread finds the timer due first and reads the pipe afterwards, one
 * chunk in each turn.
 */
async function readsLate(): Promise<void> {
  const { causes, host, lines, process } = open({ deaf: true });
  process.exitCode = 0;
  process.emit("exit", 0, null);
  await expireTimer(GRACE);
  for (const text of ["first\n", "second\n"]) {
    process.stdout.write(text);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual([lines, causes], [["first", "second"], []]);
  await settle();
  assert.deepEqual(causes, ["host exited (code 0)"]);
  host.abandon();
}

/** Another process keeps the output of the dead child and writes in each turn. */
async function endsReading(): Promise<void> {
  const { causes, host, process } = open({ deaf: true });
  process.exitCode = 0;
  process.emit("exit", 0, null);
  await expireTimer(GRACE);
  for (let turn = 0; turn < 20; ++turn) {
    process.stdout.write("more\n");
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(causes, []);
  await expireTimer(GRACE);
  assert.deepEqual(causes, ["host exited (code 0)"]);
  host.abandon();
}

async function refuses(): Promise<void> {
  const error = Object.assign(new Error("spawn EMFILE"), { errno: -24 });
  const refused = new RefusedHostProcess(error, false);
  const { causes, host } = open(
    {},
    { child: StartedChild.start(() => refused.child) },
  );
  host.write("a request");
  await settle();
  assert.deepEqual([causes, host.exit], [["spawn EMFILE"], undefined]);
  assert.deepEqual(await host.close(), {
    code: null,
    signal: null,
    forced: false,
    error,
  });
  assert.deepEqual(refused.signals, []);

  // A write that fails names itself, unless the child died.
  for (const [status, cause] of [
    [0, "host could not write a request: write EIO"],
    [3, "host exited (code 3)"],
  ] as const) {
    const unread = open({ refuse: () => new Error("write EIO") });
    unread.host.write("a request");
    if (status !== 0) unread.process.exit(status);
    await settle();
    assert.deepEqual(unread.causes, [cause]);
    unread.host.abandon();
  }
  const closed = open({});
  closed.process.stdin.destroy();
  closed.host.write("a request");
  await settle();
  assert.deepEqual(closed.causes, ["host stdin is closed"]);
  closed.host.abandon();
}

async function throws(): Promise<void> {
  const malformed = new Error("a malformed line");
  const taken: string[] = [];
  const strict = open(
    {},
    {
      line: (line) => {
        taken.push(line);
        throw malformed;
      },
    },
  );
  strict.process.stdout.write("first\nsecond\n");
  await settle();
  assert.deepEqual([taken, strict.causes], [["first"], [malformed.message]]);
  strict.host.abandon();

  const own = new Error("the owner failed");
  const careless = open(
    {},
    {
      failed: () => {
        throw own;
      },
    },
  );
  assert.throws(
    () => careless.process.emit("error", new Error("lost")),
    (error) => error === own,
  );
  careless.host.abandon();
}

async function closes(): Promise<void> {
  const obeys = open({});
  obeys.process.stderr.write("last words");
  const closing = obeys.host.close();
  assert.equal(obeys.host.close(), closing);
  obeys.process.stdout.write("late\n");
  assert.deepEqual(await closing, { code: 0, signal: null, forced: false });
  assert.deepEqual([obeys.lines, obeys.causes], [[], []]);
  assert.equal(obeys.host.stderr, "last words");
  assert.deepEqual(obeys.process.signals, []);
  assert.deepEqual(expireAllTimers(), [], "a wait outlived the child");

  const drained = open({}, { stderr: "drain" });
  drained.process.stderr.write("unheard");
  await drained.host.close();
  assert.equal(drained.host.stderr, "");

  const deaf = open({ deaf: true });
  const forced = deaf.host.close();
  await expireTimer(GRACE);
  assert.deepEqual(await forced, {
    code: null,
    signal: "SIGKILL",
    forced: true,
  });
  assert.deepEqual(deaf.process.signals, ["SIGKILL"]);

  // The end of the input is never delivered, and that wait has a limit too.
  const clogged = open({ deaf: true });
  clogged.process.stdin._write = () => undefined;
  clogged.host.write("nobody reads this");
  const stuck = clogged.host.close();
  await expireTimer(GRACE);
  assert.equal((await stuck).forced, true);
  assert.deepEqual(expireAllTimers(), []);
}

async function gives(): Promise<void> {
  const { host, process } = open({ deaf: true, ignores: ["SIGKILL"] });
  const refusal = assert.rejects(
    host.close(),
    /^Error: host did not close after termination$/,
  );
  await expireTimer(GRACE);
  assert.deepEqual(process.signals, ["SIGKILL"]);
  assert.equal(process.stdout.destroyed, false);
  await expireTimer(GRACE);
  await refusal;
  assert.deepEqual([process.held, process.stdout.destroyed], [false, true]);
  assert.deepEqual(expireAllTimers(), []);
}

async function abandons(): Promise<void> {
  const { causes, host, process } = open({ deaf: true, ignores: ["SIGTERM"] });
  host.abandon();
  assert.equal(process.stdin.destroyed && process.stdout.destroyed, true);
  assert.deepEqual(process.signals, ["SIGTERM"]);
  assert.equal(process.held, true, "the forced signal could not be sent");
  await expireTimer(GRACE);
  assert.deepEqual(process.signals, ["SIGTERM", "SIGKILL"]);
  await settle();
  assert.deepEqual(causes, []);
}
