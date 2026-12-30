import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { AsyncWatchTopology } from "../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import type { WatchInputChange } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import type { WatchMembershipAnswer } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchMembershipAnswer";
import type { WatchTopologyWorkerProtocol } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";

/**
 * The launcher's side of a watch that hears of one source written again with
 * its former text.
 *
 * The case tells the rewrites, answers for the hosts and lets the delays end,
 * so it waits for no thread and no clock.
 */
export class AuthoredRewrites {
  /** The source that is written again. */
  public static readonly SOURCE: WatchInputChange = {
    kind: "compiler",
    path: "generated.ts",
  };

  /** The real client, for what this class has no word for. */
  public readonly client: AsyncWatchTopology;

  /** What the client told of a lost worker. */
  public readonly failures: unknown[] = [];

  /** The open questions to the hosts, in order. */
  public readonly questions: PromiseWithResolvers<WatchMembershipAnswer>[] = [];

  private readonly requested: WatchInputChange[] = [];
  private readonly waits: { milliseconds: number; start: () => void }[] = [];
  private readonly posted: WatchTopologyWorkerProtocol.Request[] = [];
  private readonly worker = Object.assign(new EventEmitter(), {
    postMessage: (request: WatchTopologyWorkerProtocol.Request): void =>
      void this.posted.push(request),
    terminate: async (): Promise<void> => undefined,
  });

  /** @param hosts Whether there is a host to ask what it read. */
  public constructor(hosts: boolean = true) {
    this.client = new AsyncWatchTopology(
      { cwd: process.cwd(), files: [], tsconfig: "tsconfig.json" },
      {
        onError: (_location, error) => {
          throw error;
        },
        onFailure: (error) => this.failures.push(error),
        onInputChange: (change) => this.requested.push(change),
        ...(hosts
          ? {
              onRepeatedRewrite: (file: string) => {
                assert.equal(file, AuthoredRewrites.SOURCE.path);
                const question = Promise.withResolvers<WatchMembershipAnswer>();
                this.questions.push(question);
                return question.promise;
              },
            }
          : {}),
        onTopologyChange: () => assert.fail("no topology changed"),
      },
      () => this.worker,
      (start, milliseconds) => {
        const wait = { milliseconds, start };
        this.waits.push(wait);
        return () => {
          const index = this.waits.indexOf(wait);
          if (index !== -1) this.waits.splice(index, 1);
        };
      },
    );
  }

  /** The delays of the builds that are asked for later. */
  public get delays(): number[] {
    return this.waits.map(({ milliseconds }) => milliseconds);
  }

  /** The builds asked for since the last call. */
  public take(): WatchInputChange[] {
    return this.requested.splice(0);
  }

  /**
   * Tell of a file that was written again.
   *
   * @param changedAt When it was written. The default falls into a running
   *   build.
   * @returns The builds asked for at once.
   */
  public rewrite(
    changedAt: number = Date.now() + 1,
    change: WatchInputChange = AuthoredRewrites.SOURCE,
  ): WatchInputChange[] {
    this.reply({ change, changedAt, event: "rewrite" });
    return this.take();
  }

  /**
   * Run the first build that writes the source again, which asks for the next
   * one without a question.
   */
  public first(): void {
    this.client.beginBuild();
    assert.deepEqual(this.rewrite(), [AuthoredRewrites.SOURCE]);
    this.client.endBuild();
    assert.equal(this.questions.length, 0, "a first rewrite needs no question");
  }

  /**
   * Run one more build that writes the source again.
   *
   * @param answer What the hosts say about it.
   * @returns The builds that the answer asked for at once.
   */
  public async build(
    answer: WatchMembershipAnswer | Error,
  ): Promise<WatchInputChange[]> {
    this.client.beginBuild();
    assert.deepEqual(this.rewrite(), []);
    this.client.endBuild();
    await this.answer(answer);
    return this.take();
  }

  /** Run builds that leave the source alone. */
  public pass(builds: number): void {
    for (let build = 0; build < builds; ++build) {
      this.client.beginBuild();
      this.client.endBuild();
    }
  }

  /** Answer the one open question to the hosts. */
  public async answer(answer: WatchMembershipAnswer | Error): Promise<void> {
    const [question, ...others] = this.questions.splice(0);
    assert.equal(others.length, 0, "one question is open");
    if (answer instanceof Error) question!.reject(answer);
    else question!.resolve(answer);
    await AuthoredRewrites.turn();
  }

  /** Let the one build that waits be asked for. */
  public elapse(): WatchInputChange[] {
    const [wait, ...others] = this.waits.splice(0);
    assert.equal(others.length, 0, "one build waits");
    wait!.start();
    return this.take();
  }

  /** Answer the last request to the worker with success. */
  public accept(): void {
    this.reply({ id: this.posted.at(-1)!.id, ok: true });
  }

  /** End the thread of the worker, or lose it to an error. */
  public end(lost?: Error): void {
    if (lost === undefined) this.worker.emit("exit", 0);
    else this.worker.emit("error", lost);
  }

  /** Let every settled promise reach its reader. */
  public static turn(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
  }

  private reply(reply: WatchTopologyWorkerProtocol.Reply): void {
    this.worker.emit("message", reply);
  }
}
