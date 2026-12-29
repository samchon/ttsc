import assert from "node:assert/strict";

import { ClientRegistry } from "../../../../../packages/vscode/src/ClientRegistry";
import type { ManagedClient } from "../../../../../packages/vscode/src/ManagedClient";

/**
 * Verifies one stuck or failed language server affects neither the other
 * projects nor the restart command.
 *
 * The extension used to wait for each server before the next plan ran, so a
 * server that never answered blocked every other root and even the command that
 * should replace it. A failed server was started again on every opened file.
 *
 * 1. Open a stuck root and a second one, and run another plan meanwhile.
 * 2. Replace the stuck client, whose stop is refused until its process ends.
 * 3. Fail a start, open the root again by itself, on request and with another
 *    launcher.
 * 4. Stop clients that become ready late, never end or refuse. Fail an unused
 *    client, use another again as its time passes, then close.
 *
 * @evidence contracts/testing.md#behavioral-verification ClientRegistry runs plans while a start is pending, ends the old client before the plan opens its successor, reports a failed start once and opens it again only on request, and releases every client's resources once.
 * @evidence contracts/testing.md#independent-expectations The ordered log of launches, stops, releases and reports is written by the authored clients and compared with literals that follow from the documented lifetime.
 * @evidence contracts/testing.md#distinguishing-cases A pending against a ready, a failed and a late start; a stop that ends the start, one that comes too late and one that never does; a start that failed against one that was stopped; the same against another launcher; an open against a stopped entry; a plan that runs while the registry closes against one that comes later.
 * @evidence contracts/testing.md#execution-ownership This unit runs the real registry with scripted clients in process. No editor, client library or server starts, and every idle and stop timeout is driven deterministically through the injected clock.
 */
export const test_vscode_client_registry_survives_stuck_and_failed_starts =
  async (): Promise<void> => {
    const log: string[] = [];
    const take = (): string[] => log.splice(0);
    const timers = new Set<() => void>();
    const clock = {
      idleLimit: 1,
      idleTimeout: 1_000_000,
      schedule: (task: () => void) => {
        timers.add(task);
        return () => timers.delete(task);
      },
    };
    const registry = new ClientRegistry<ScriptedClient>({
      ...clock,
      onStartFailure: (root, error) =>
        log.push(`start failed ${root}: ${(error as Error).message}`),
      onStopFailure: (root, error) =>
        log.push(`stop failed ${root}: ${(error as Error).message}`),
      onTaskFailure: (error) =>
        log.push(`task failed: ${(error as Error).message}`),
      stopTimeout: 1_000_000,
    });
    const open = (
      target: ClientRegistry<ScriptedClient>,
      name: string,
      options: { launcher?: string; retry?: boolean; stuck?: boolean } = {},
    ): ScriptedClient => {
      const root = `/ttsc-missing/${name}`;
      const client = new ScriptedClient(name, log, options.stuck ?? false);
      void target.open({
        id: root,
        root,
        launcher: options.launcher ?? "launcher.js",
        retry: options.retry ?? false,
        create: () => ({ client, release: () => log.push(`release ${name}`) }),
      });
      return client;
    };
    const settle = (): Promise<void> =>
      new Promise((resolve) => setImmediate(resolve));

    // A pending start holds back neither its own plan nor the next one.
    let stuck!: ScriptedClient;
    await registry.enqueue(async () => {
      stuck = open(registry, "a");
      open(registry, "b").succeed();
    });
    await registry.enqueue(async () => {
      open(registry, "a");
      throw new Error("bad plan");
    });
    assert.deepEqual(take(), ["launch a", "launch b", "task failed: bad plan"]);
    assert.deepEqual(
      registry.list().map((entry) => entry.root),
      ["/ttsc-missing/a", "/ttsc-missing/b"],
    );
    assert.equal(registry.find("/ttsc-missing/a")?.client, stuck);
    assert.equal(registry.find("/ttsc-missing/unknown"), undefined);

    // The replacement starts after the old process ended, without a report.
    await registry.enqueue(async () => {
      await registry.stop(registry.list());
      open(registry, "a").succeed();
    });
    const replaced = take();
    assert.deepEqual(replaced.slice(-1), ["launch a"]);
    assert.deepEqual(
      replaced.slice(0, -1).sort(),
      [
        "release a",
        "release b",
        "retire a",
        "retire b",
        "stop a refused",
        "stop b",
      ].sort(),
    );

    // Only a decision of the user or another launcher repeats a failed start.
    open(registry, "c").fail("no compiler");
    await settle();
    open(registry, "c");
    assert.deepEqual(take(), [
      "launch c",
      "release c",
      "start failed /ttsc-missing/c: no compiler",
    ]);
    open(registry, "c", { retry: true }).fail("still none");
    await settle();
    open(registry, "c", { launcher: "other.js" }).succeed();
    await settle();
    assert.deepEqual(take(), [
      "launch c",
      "release c",
      "start failed /ttsc-missing/c: still none",
      "launch c",
    ]);

    // The start that succeeded forgets the failure of the first launcher.
    await registry.stop([registry.find("/ttsc-missing/c")!]);
    open(registry, "c").succeed();
    assert.deepEqual(take(), ["retire c", "stop c", "release c", "launch c"]);

    // A server that becomes ready while it is stopped gets an ordinary stop.
    // An entry that is gone is neither stopped again nor kept as unused.
    const late = open(registry, "d", { stuck: true });
    const gone = registry.find("/ttsc-missing/d")!;
    const stopping = registry.stop([gone]);
    await settle();
    late.succeed();
    await stopping;
    await registry.stop([gone]);
    await registry.idle([gone]);
    assert.equal(timers.size, 0);
    assert.deepEqual(take(), [
      "launch d",
      "retire d",
      "stop d refused",
      "stop d",
      "release d",
    ]);

    // One that never ends costs the limit, and is stopped when it appears.
    const limited = new ClientRegistry<ScriptedClient>({
      ...clock,
      onStartFailure: () => assert.fail("a stopped start is not a failure"),
      onStopFailure: (root) => log.push(`stop failed ${root}`),
      onTaskFailure: (error) => assert.fail(String(error)),
      stopTimeout: 5_000,
    });
    const endless = open(limited, "e", { stuck: true });
    const closingEndless = limited.close();
    await settle();
    assert.equal(
      timers.size,
      1,
      "end() must schedule stopTimeout through the injected clock",
    );
    for (const expired of [...timers]) {
      timers.delete(expired);
      expired();
    }
    await closingEndless;
    assert.equal(timers.size, 0);
    assert.deepEqual(take(), [
      "launch e",
      "retire e",
      "stop e refused",
      "stop failed /ttsc-missing/e",
      "release e",
    ]);
    endless.succeed();
    await settle();
    assert.deepEqual(take(), ["stop e"]);

    // One that then refuses its stop has nobody left who could be told.
    const refusing = new ClientRegistry<ScriptedClient>({
      ...clock,
      onStartFailure: () => assert.fail("a stopped start is not a failure"),
      onStopFailure: (root) => log.push(`stop failed ${root}`),
      onTaskFailure: (error) => assert.fail(String(error)),
      stopTimeout: 5_000,
    });
    const deaf = open(refusing, "h", { stuck: true });
    const closingDeaf = refusing.close();
    await settle();
    assert.equal(timers.size, 1);
    for (const expired of [...timers]) {
      timers.delete(expired);
      expired();
    }
    await closingDeaf;
    deaf.refuse = true;
    deaf.succeed();
    await settle();
    assert.deepEqual(take(), [
      "launch h",
      "retire h",
      "stop h refused",
      "stop failed /ttsc-missing/h",
      "release h",
    ]);

    // An unused client that fails keeps no timer, and one that is needed again
    // after its time passed, but before its end ran, stays open, also when it
    // is unused once more: its time starts again.
    const failing = open(registry, "f");
    await registry.idle([registry.find("/ttsc-missing/f")!]);
    assert.equal(timers.size, 1);
    failing.fail("no compiler");
    await settle();
    assert.equal(timers.size, 0);
    const kept = registry.find("/ttsc-missing/a")!;
    await registry.idle([kept]);
    for (const expired of timers) expired();
    void registry.idle([]);
    await registry.idle([kept]);
    await settle();
    assert.equal(registry.find("/ttsc-missing/a"), kept);
    assert.deepEqual(take(), [
      "launch f",
      "release f",
      "start failed /ttsc-missing/f: no compiler",
    ]);

    // A closed registry stops what is open, also what the running plan still
    // opens, and runs no further plan.
    kept.client.refuse = true;
    await registry.idle([kept]);
    let finish!: () => void;
    void registry.enqueue(async () => {
      await new Promise<void>((resolve) => (finish = resolve));
      open(registry, "g").succeed();
    });
    await settle();
    const closing = registry.close();
    finish();
    await closing;
    assert.equal(timers.size, 0);
    await registry.enqueue(async () => assert.fail("closed"));
    assert.deepEqual(registry.list(), []);
    assert.deepEqual(
      take().sort(),
      [
        "launch g",
        "release a",
        "release c",
        "release g",
        "retire a",
        "retire c",
        "retire g",
        "stop c",
        "stop failed /ttsc-missing/a: timed out",
        "stop g",
      ].sort(),
    );
  };

/**
 * A client whose start the test settles. Like the client library, it refuses to
 * stop while it starts, and unless it is stuck, that attempt ends the start.
 */
class ScriptedClient implements ManagedClient {
  public refuse = false;
  public starting: Promise<void> | undefined;
  private readonly name: string;
  private readonly log: string[];
  private readonly stuck: boolean;
  private resolve!: () => void;
  private reject!: (error: Error) => void;
  private readonly started: Promise<void>;

  public constructor(name: string, log: string[], stuck: boolean) {
    this.name = name;
    this.log = log;
    this.stuck = stuck;
    this.started = new Promise<void>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    this.starting = this.started;
    this.started.catch(() => undefined);
  }

  public launch(): Promise<void> {
    this.log.push(`launch ${this.name}`);
    return this.started;
  }

  public retire(): void {
    this.log.push(`retire ${this.name}`);
  }

  public async stop(): Promise<void> {
    if (this.refuse) throw new Error("timed out");
    if (this.starting === undefined) {
      this.log.push(`stop ${this.name}`);
      return;
    }
    this.log.push(`stop ${this.name} refused`);
    if (!this.stuck) this.fail("connection closed");
    throw new Error("still starting");
  }

  public succeed(): void {
    this.starting = undefined;
    this.resolve();
  }

  public fail(message: string): void {
    this.starting = undefined;
    this.reject(new Error(message));
  }
}
