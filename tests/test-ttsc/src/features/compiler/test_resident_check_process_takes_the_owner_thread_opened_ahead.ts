import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";

import { ResidentCheckProcess } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcess";
import { ResidentCheckProcessHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessHost";
import type { ResidentCheckProcessOptions } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessOptions";
import { ResidentCheckProcessPool } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";
import type { ResidentCheckProcessProtocol } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessProtocol";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";
import { AuthoredOwnerThread } from "../../internal/AuthoredOwnerThread";

/**
 * Verifies that the first host of a watch runs on the owner thread that was
 * opened before the host was known, and that a thread nobody took ends.
 *
 * The thread once started only with its host, after the watch had registered
 * its inputs, and the first build waited for it although the launcher had been
 * idle all that time (samchon/ttsc#2601).
 *
 * 1. Prepare a thread twice, start two processes, and require one thread, taken by
 *    the first process with its host's options as the first command.
 * 2. Prepare one for a shared process, and dismiss after that process took it.
 * 3. Leave one unused, and require its retirement and the wait for its end. Let
 *    one die unused, and require the next process to open its own.
 * 4. Drive the thread's side: a host that answers and ends with a receipt, and a
 *    port retired without a host.
 * 5. Let a host crash under a request, and let one survive its forced end: the
 *    port names both failures and then closes.
 *
 * @evidence contracts/testing.md#behavioral-verification The production pool, client and thread entry run; the threads opened, the commands they hear, the hosts started and the receipts are observed.
 * @evidence contracts/testing.md#independent-expectations Each step states its threads, commands and replies as literals.
 * @evidence contracts/testing.md#distinguishing-cases A taken thread is not retired and an unused one is, a dead thread is not handed on, and a port with a host sends a receipt while one without sends none.
 * @evidence contracts/testing.md#execution-ownership Threads and hosts live in this case, so it starts no process and no thread.
 */
export async function test_resident_check_process_takes_the_owner_thread_opened_ahead(): Promise<void> {
  const threads: AuthoredOwnerThread[] = [];
  const taken: unknown[] = [];
  const pool = new ResidentCheckProcessPool(
    (options, thread) => {
      taken.push(thread);
      return new ResidentCheckProcess(
        options,
        thread ?? new AuthoredOwnerThread().worker,
      );
    },
    () => {
      threads.push(new AuthoredOwnerThread());
      return threads.at(-1)!.worker;
    },
  );
  const options = (binary: string): ResidentCheckProcessOptions => ({
    args: ["check-serve"],
    binary,
    cwd: "/x",
    env: { A: "1" },
  });

  // 1.
  pool.prepare();
  pool.prepare();
  assert.equal(threads.length, 1);
  assert.deepEqual(threads[0]!.commands, [], "no host is known yet");
  const dedicated = pool.start(options("/first"));
  void dedicated.request({}).catch(() => {});
  assert.deepEqual(threads[0]!.commands, [
    { kind: "start", options: options("/first") },
    { kind: "request", id: 1, line: "{}\n", project: "", release: false },
  ]);
  pool.start(options("/second"));
  assert.deepEqual(taken, [threads[0], undefined]);

  // 2.
  pool.prepare();
  assert.ok(pool.acquire("key", options("/shared"), ["--cwd", "a"]));
  assert.equal(taken.at(-1), threads[1]);
  await pool.dismiss();
  assert.deepEqual(threads[1]!.commands, [
    { kind: "start", options: options("/shared") },
  ]);

  // 3.
  pool.prepare();
  let ended = false;
  threads[2]!.once("exit", () => (ended = true));
  const dismissed = pool.dismiss();
  assert.deepEqual(threads[2]!.commands, [{ kind: "retire" }]);
  await dismissed;
  assert.equal(ended, true, "its end is awaited");
  pool.start(options("/third"));
  assert.equal(taken.at(-1), undefined, "an ending thread takes no host");

  pool.prepare();
  threads[3]!.emit("error", new Error("out of memory"));
  threads[3]!.emit("exit", 1);
  pool.start(options("/fourth"));
  assert.equal(taken.at(-1), undefined, "a dead thread takes no host");

  // 4.
  const starter = AuthoredHostProcess.starter({
    line: (_, host) =>
      void host.stdout.write(
        `${JSON.stringify({
          status: 0,
          stdout: "out",
          stderr: "",
          telemetry: {
            pid: 7,
            programLoads: 1,
            programUpdates: 0,
            reused: false,
          },
        })}\n`,
      ),
  });
  const owned = new Port();
  ResidentCheckProcessHost.serve(owned as never, starter.start);
  assert.equal(starter.hosts.length, 0, "no host starts before its command");
  owned.emit("message", { kind: "start", options: options("/host") });
  assert.equal(starter.hosts[0]!.command.binary, "/host");
  const answered = owned.next();
  owned.emit("message", {
    kind: "request",
    id: 5,
    line: "{}\n",
    project: "",
    release: false,
  });
  const answer = await answered;
  assert.ok(answer.kind === "result");
  assert.deepEqual([answer.id, answer.result.stdout], [5, "out"]);
  const receipt = owned.next();
  owned.emit("message", { kind: "retire" });
  assert.deepEqual(await receipt, { kind: "terminal", closeError: undefined });
  assert.equal(owned.closed, 1);

  const unused = new Port();
  ResidentCheckProcessHost.serve(unused as never, starter.start);
  unused.emit("message", { kind: "retire" });
  assert.deepEqual([unused.closed, unused.replies], [1, []]);
  assert.equal(starter.hosts.length, 1);

  // 5.
  const crashed = new Port();
  ResidentCheckProcessHost.serve(
    crashed as never,
    AuthoredHostProcess.starter({ line: (_, host) => host.exit(3) }).start,
  );
  crashed.emit("message", { kind: "start", options: options("/crashed") });
  const lost = once(crashed, "close");
  crashed.emit("message", {
    kind: "request",
    id: 6,
    line: "{}\n",
    project: "",
    release: false,
  });
  await lost;
  const exit = new Error("ttsc: resident check host exited (code 3)");
  assert.deepEqual(crashed.replies, [
    { kind: "error", id: 6, error: exit },
    { kind: "terminal", closeError: exit },
  ]);

  const immortal = new Port();
  const survivor = AuthoredHostProcess.starter({
    deaf: true,
    ignores: ["SIGKILL"],
  });
  ResidentCheckProcessHost.serve(immortal as never, survivor.start);
  immortal.emit("message", { kind: "start", options: options("/immortal") });
  const abandoned = once(immortal, "close");
  immortal.emit("message", { kind: "retire" });
  await expireTimer(1_000);
  assert.deepEqual(survivor.hosts[0]!.signals, ["SIGKILL"]);
  assert.deepEqual(immortal.replies, [], "nobody knows yet that it stays");
  await expireTimer(1_000);
  await abandoned;
  const unjoined = new Error(
    "ttsc: resident check host did not close after termination",
  );
  assert.deepEqual(immortal.replies, [
    { kind: "terminal", joinError: unjoined, closeError: unjoined },
  ]);
}

/** The thread's end of the protocol. */
class Port extends EventEmitter {
  public readonly replies: ResidentCheckProcessProtocol.Reply[] = [];
  public closed = 0;

  public postMessage(reply: ResidentCheckProcessProtocol.Reply): void {
    this.replies.push(reply);
    // The receipt is followed by the close within the same turn.
    setImmediate(() => this.emit("reply", reply));
  }

  public close(): void {
    ++this.closed;
    this.emit("close");
  }

  public next(): Promise<ResidentCheckProcessProtocol.Reply> {
    return new Promise((resolve) => this.once("reply", resolve));
  }
}
