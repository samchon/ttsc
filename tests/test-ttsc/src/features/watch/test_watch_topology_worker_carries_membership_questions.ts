import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { MessageChannel, type Worker } from "node:worker_threads";

import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import type { WatchMembershipAnswer } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchMembershipAnswer";
import type { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { serveWatchTopologyWorker } from "../../../../../packages/ttsc/src/launcher/internal/watch/serveWatchTopologyWorker";
import type { ITtscCompilerDiagnostic } from "../../../../../packages/ttsc/src/structures/ITtscCompilerDiagnostic";

/**
 * Verifies the launcher's answer about changed paths reaches the topology on
 * its worker, also while an idle barrier waits for that answer
 * (samchon/ttsc#2145).
 *
 * The resident host belongs to the launcher's thread and the question to the
 * worker's. An answer lost between them, or queued behind the barrier that
 * waits for it, would stop the watch.
 *
 * 1. Ask with a launcher that answers, one whose host fails and one that has no
 *    host: the first answer arrives unchanged, and the others are `unknown`.
 * 2. Deliver a queued change while the idle barrier still awaits both answers.
 * 3. Report builds without, with and again without an unresolved import: each
 *    crosses to the worker, which also looks for the imports no diagnostic
 *    names (#2231, #2449).
 * 4. Ask where unresolved imports are looked for: the launcher's answer arrives
 *    unchanged, and a failing host or none leaves it out (samchon/ttsc#2895).
 *
 * @evidence contracts/testing.md#behavioral-verification The actual client and the actual worker server exchange messages over a real channel; the delivered answer and the barrier's completion are observed.
 * @evidence contracts/testing.md#independent-expectations The test authors each launcher's answer, and a missing or failing one has only `unknown` to say.
 * @evidence contracts/testing.md#distinguishing-cases Delivery includes a queued notification without waiting for the idle barrier. Membership and lookup answers can succeed, fail or be absent.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its message channel and authored topology; no thread, host or OS subscription starts.
 */
export async function test_watch_topology_worker_carries_membership_questions(): Promise<void> {
  const ask = async (
    onMembershipCandidates: WatchTopologyWorkerProtocol.Callbacks["onMembershipCandidates"],
    onUnresolvedLookups?: WatchTopologyWorkerProtocol.Callbacks["onUnresolvedLookups"],
  ): Promise<{
    answer: WatchMembershipAnswer;
    lookups: [question: number, answer: unknown];
    question: number;
  }> => {
    const channel = new MessageChannel();
    const looked = Promise.withResolvers<[number, unknown]>();
    const answered = Promise.withResolvers<{
      answer: WatchMembershipAnswer;
      question: number;
    }>();
    const followed: string[] = [];
    const changes: string[] = [];
    // One decision is already queued when the worker receives the request.
    type Request = WatchTopologyWorkerProtocol.Request;
    channel.port1.on("message", (request: Request) => {
      if (request.method === "flushNotifications")
        setImmediate(() => {
          channel.port1.postMessage({
            event: "input",
            change: { kind: "compiler", path: "peer.ts" },
            membershipRevision: 0,
          } satisfies WatchTopologyWorkerProtocol.Reply);
        });
    });
    const topology = {
      close: () => undefined,
      followUnresolvedImports: (imports: string) => {
        followed.push(imports);
      },
      whenIdle: async () => {
        await answered.promise;
        await looked.promise;
      },
    } as unknown as WatchTopology;
    serveWatchTopologyWorker(
      topology,
      channel.port1,
      () => ({ revision: 0, since: 0 }),
      (question, answer) => answered.resolve({ answer, question }),
      (question, answer) => looked.resolve([question, answer]),
    );
    const client = new AsyncWatchTopology(
      { cwd: process.cwd(), files: [], tsconfig: "tsconfig.json" },
      {
        onError: (_location, error) => {
          throw error;
        },
        onFailure: (error) => {
          throw error;
        },
        onInputChange: (change) => changes.push(change.path!),
        onMembershipCandidates,
        onTopologyChange: () => {},
        onUnresolvedLookups,
      },
      () => new ChannelWorker(channel.port2) as unknown as Worker,
    );
    const missing: ITtscCompilerDiagnostic = {
      category: "error",
      code: 2307,
      file: "/project/src/main.ts",
      messageText: "Cannot find module 'absent'.",
    };
    for (const reported of [[], [missing], [missing], [], []])
      await client.followUnresolvedImports(reported);
    assert.deepEqual(
      followed.map((imports) => imports !== ""),
      [false, true, true, false, false],
      "every build is told, since the core looks for silent imports too",
    );
    const idle = client.whenIdle();
    await client.flushNotifications();
    assert.deepEqual(changes, ["peer.ts"]);
    channel.port1.postMessage({
      event: "candidates",
      paths: ["/project/src/created.ts"],
      question: 7,
    } satisfies WatchTopologyWorkerProtocol.Reply);
    channel.port1.postMessage({
      event: "lookups",
      question: 8,
    } satisfies WatchTopologyWorkerProtocol.Reply);
    await idle;
    await client.close();
    return { ...(await answered.promise), lookups: await looked.promise };
  };
  const found = { files: ["/project/absent.ts"], lines: ["one", "two"] };

  const asked: (readonly string[])[] = [];
  assert.deepEqual(
    await ask(
      async (paths) => {
        asked.push(paths);
        return "moved";
      },
      async () => found,
    ),
    { answer: "moved", lookups: [8, found], question: 7 },
  );
  assert.deepEqual(asked, [["/project/src/created.ts"]]);
  assert.deepEqual(
    await ask(
      async () => {
        throw new Error("the host is gone");
      },
      async () => {
        throw new Error("the host is gone");
      },
    ),
    { answer: "unknown", lookups: [8, undefined], question: 7 },
  );
  assert.deepEqual(await ask(undefined), {
    answer: "unknown",
    lookups: [8, undefined],
    question: 7,
  });
}

/** A worker whose transport is one end of a channel served in this thread. */
class ChannelWorker extends EventEmitter {
  public constructor(private readonly port: MessageChannel["port1"]) {
    super();
    port.on("message", (message) => this.emit("message", message));
    void once(port, "close").then(() => this.emit("exit", 0));
  }

  public postMessage(message: unknown): void {
    this.port.postMessage(message);
  }

  public async terminate(): Promise<number> {
    this.port.close();
    return 0;
  }
}
