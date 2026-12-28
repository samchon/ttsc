import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { openIsolatedRecursiveWatch } from "../../../../../packages/unplugin/src/core/observer/openIsolatedRecursiveWatch";
import { openRecursiveWatch } from "../../../../../packages/unplugin/src/core/observer/openRecursiveWatch";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { WATCH_BROKER } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/WATCH_BROKER";
import { getWatchBroker } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/getWatchBroker";
import { openBrokeredWatch } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/openBrokeredWatch";
import { routeWatchBrokerMessage } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/routeWatchBrokerMessage";
import { LINUX_WATCH_HELPER } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/LINUX_WATCH_HELPER";
import { getLinuxWatchHelper } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/getLinuxWatchHelper";
import { openLinuxDirectoryObserver } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/openLinuxDirectoryObserver";
import { routeLinuxWatchHelperLine } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/routeLinuxWatchHelperLine";
import { subscribeLinuxDirectoryWatch } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/subscribeLinuxDirectoryWatch";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyHelperProcess } from "../../internal/watch-broker/supplyHelperProcess";

/**
 * Verifies an owner that throws when its watch calls it loses that watch, is
 * told once, and disturbs neither the host nor another owner.
 *
 * A watch calls its owner from a line of the helper process or from a promise.
 * No caller stands above, so Node ended the host for an error there. An owner
 * that is not told would count the silence of its watch as proof.
 *
 * 1. For the Linux helper, let one owner throw at an event of a shared directory,
 *    at the admission during the opening, at an event of an observed tree,
 *    after a `track` and at the recheck after the opening.
 * 2. For the broker, let one owner throw at the recheck, at an event and at the
 *    verdict of a drain.
 * 3. After each, assert that no error got out, that the owner lost its watch once,
 *    and that its neighbor and every wait were answered.
 *
 * @evidence contracts/testing.md#behavioral-verification The openers run whole over supplied processes, and the messages go through the routers of the product.
 * @evidence contracts/testing.md#independent-expectations An owner that did not take an event has to read its inputs again, so its watch must end aloud. The event of another owner is a fact of its own.
 * @evidence contracts/testing.md#distinguishing-cases Every place from which a watch calls out, on both kinds of helper, by a direct call and by a promise. The failing owner stands first, so an unguarded loop never reaches the second.
 * @evidence contracts/testing.md#execution-ownership One in-process unit for all systems. No process runs and no wait ends by time. The case hears the errors that nobody caught, leaves that event again, and restores both holders.
 */
export async function test_an_error_of_a_watch_owner_costs_only_its_own_watch(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-watch-owner-error-"),
  );
  TestProject.writeFiles(root, { "one/a.ts": "" });
  const broker = WATCH_BROKER.current;
  const helper = LINUX_WATCH_HELPER.current;
  const escaped: unknown[] = [];
  const hear = (error: unknown): void => void escaped.push(error);
  /** Let the helper say something, and answer for every error that got out. */
  const tell = async (...messages: (() => void)[]): Promise<void> => {
    for (const message of messages)
      try {
        message();
      } catch (error) {
        hear(error);
      }
    for (let count = 0; count < 5; count += 1)
      await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(escaped.splice(0), [], "no error leaves a watch callback");
  };
  const ledger = new TestFailureLedger();
  process.on("unhandledRejection", hear);
  try {
    await ledger.rowAsync("linux: an event of a shared directory", () =>
      withLinuxHelper(async (say, hold) => {
        const [broken, neighbor] = [createOwner(), createOwner()];
        for (const { listener, onError } of [broken, neighbor])
          hold(subscribeLinuxDirectoryWatch(root, listener, onError));
        await tell(say({ id: 1, ready: true }), say({ id: 2, synced: true }));
        broken.failing = true;
        const event = say({ id: 1, name: "a.ts", type: "change" });
        await tell(event, event);
        assert.equal(broken.losses, 1, "the owner is told once");
        assert.equal(neighbor.losses, 0);
        assert.deepEqual(
          neighbor.heard,
          [
            ["change", "a.ts"],
            ["change", "a.ts"],
          ],
          "the neighbor hears every event",
        );
      }),
    );
    await ledger.rowAsync("linux: the admission of an opening tree", () =>
      withLinuxHelper(async (say, hold) => {
        const owner = createOwner();
        const observer = hold(
          openLinuxDirectoryObserver(
            root,
            () => {
              throw new Error("the owner cannot decide");
            },
            owner.listener,
            owner.onError,
          ),
        );
        let live: boolean | undefined;
        void observer.ready.then((answer) => (live = answer));
        await tell(say({ id: 1, ready: true }));
        assert.equal(live, false, "the opening settles");
        assert.equal(owner.losses, 1, "the owner is told once");
      }),
    );
    await ledger.rowAsync("linux: an event of an observed tree", () =>
      withLinuxHelper(async (say, hold) => {
        const owner = createOwner();
        hold(
          openLinuxDirectoryObserver(
            root,
            () => false,
            owner.listener,
            owner.onError,
          ),
        );
        await tell(say({ id: 1, ready: true }));
        owner.failing = true;
        const event = say({ id: 1, name: "b.ts", type: "change" });
        await tell(event, event);
        assert.equal(owner.losses, 1, "the owner is told once");
      }),
    );
    await ledger.rowAsync("linux: a tracked path that went live", () =>
      withLinuxHelper(async (say, hold) => {
        const owner = createOwner();
        const observer = hold(
          openLinuxDirectoryObserver(
            root,
            () => false,
            owner.listener,
            owner.onError,
          ),
        );
        await tell(say({ id: 1, ready: true }));
        owner.failing = true;
        observer.track(path.join(root, "one", "a.ts"));
        await tell(say({ id: 2, ready: true }));
        assert.equal(owner.losses, 1, "the owner is told once");
      }),
    );
    await ledger.rowAsync("linux: the recheck after the opening", () =>
      withLinuxHelper(async (say, hold) => {
        const owner = createOwner();
        owner.failing = true;
        hold(
          openRecursiveWatch(root, owner.listener, owner.onError, () => false),
        );
        await tell(say({ id: 1, ready: true }));
        assert.equal(owner.losses, 1, "the owner is told once");
        owner.failing = false;
        await tell(say({ id: 1, name: "b.ts", type: "change" }));
        assert.deepEqual(owner.heard, [], "a lost watch is silent");
      }),
    );

    await ledger.rowAsync("broker: the recheck after the opening", () =>
      withBroker(async (say, hold) => {
        const [broken, neighbor] = [createOwner(), createOwner()];
        broken.failing = true;
        for (const { listener, onError } of [broken, neighbor])
          hold(openIsolatedRecursiveWatch(root, listener, onError));
        await tell(say({ id: 1, ready: true }), say({ id: 2, ready: true }));
        assert.equal(broken.losses, 1, "the owner is told once");
        assert.deepEqual(neighbor.heard, [["rename", null]]);
      }),
    );
    await ledger.rowAsync("broker: an event", () =>
      withBroker(async (say, hold) => {
        const [broken, neighbor] = [createOwner(), createOwner()];
        for (const { listener, onError } of [broken, neighbor])
          hold(openIsolatedRecursiveWatch(root, listener, onError));
        await tell(say({ id: 1, ready: true }), say({ id: 2, ready: true }));
        broken.failing = true;
        neighbor.heard.length = 0;
        const event = { directory: root, eventType: "change", filename: "a" };
        await tell(
          say({ ...event, id: 1 }),
          say({ ...event, id: 1 }),
          say({ ...event, id: 2 }),
        );
        assert.equal(broken.losses, 1, "the owner is told once");
        assert.equal(neighbor.losses, 0);
        assert.deepEqual(neighbor.heard, [["change", path.join(root, "a")]]);
      }),
    );
    await ledger.rowAsync("broker: the verdict of a drain", () =>
      withBroker(async (say, hold) => {
        const verdicts: string[] = [];
        const losses: string[] = [];
        const [, neighbor] = ["broken", "neighbor"].map((name) =>
          hold(
            openBrokeredWatch([{ directory: root }], {
              allEvents: true,
              drains: true,
              filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
              sink: {
                event: () => undefined,
                failed: () => void losses.push(name),
                gap: () => undefined,
                unattributed: () => undefined,
                unproven: () => {
                  if (name === "broken")
                    throw new Error("the owner cannot record it");
                  verdicts.push(name);
                },
              },
            }),
          ),
        );
        await tell(say({ id: 1, ready: true }), say({ id: 2, ready: true }));
        let answer: boolean | undefined;
        void neighbor!.drain().then((held) => (answer = held));
        await tell(say({ drained: true, id: 3 }));
        assert.deepEqual(losses, ["broken"], "the owner is told once");
        assert.deepEqual(verdicts, ["neighbor"]);
        assert.equal(answer, true, "the drain is answered");
      }),
    );
  } finally {
    process.off("unhandledRejection", hear);
    WATCH_BROKER.current = broker;
    LINUX_WATCH_HELPER.current = helper;
    LINUX_WATCH_HELPER.refused.delete(BINARY);
  }
  ledger.throwIfFailed("an error of a watch owner");
}

const BINARY = "/supplied/ttsc-watch-owner-error";

/** One owner of a watch, which can refuse what it is told. */
interface Owner {
  failing: boolean;
  heard: [string, string | null][];
  losses: number;
  listener: (type: string, file: string | null) => void;
  onError: () => void;
}

function createOwner(): Owner {
  const owner: Owner = {
    failing: false,
    heard: [],
    losses: 0,
    listener: (type, file) => {
      if (owner.failing) throw new Error("the owner cannot answer");
      owner.heard.push([type, file]);
    },
    onError: () => void (owner.losses += 1),
  };
  return owner;
}

/**
 * Runs a scene. `say` prepares a message of the helper, and `hold` keeps a
 * watch until the scene ends.
 */
type Scene = (
  say: (message: object) => () => void,
  hold: <Watch extends { close(): void }>(watch: Watch) => Watch,
) => Promise<void>;

async function withLinuxHelper(scene: Scene): Promise<void> {
  const processes = supplyHelperProcess();
  LINUX_WATCH_HELPER.current = undefined;
  LINUX_WATCH_HELPER.refused.delete(BINARY);
  const helper = getLinuxWatchHelper({
    resolveBinary: () => BINARY,
    spawn: processes.spawn,
  });
  assert.ok(helper);
  await play(processes, scene, (message) =>
    routeLinuxWatchHelperLine(helper, JSON.stringify(message)),
  );
}

async function withBroker(scene: Scene): Promise<void> {
  const processes = supplyHelperProcess();
  WATCH_BROKER.current = undefined;
  const broker = getWatchBroker({
    execPath: "/supplied/node",
    fseventsBinding: () => null,
    platform: "win32",
    resolveBinary: () => BINARY,
    spawn: processes.spawn,
    warnMissingBinding: () => assert.fail("Windows needs no binding"),
  });
  await play(processes, scene, (message) =>
    routeWatchBrokerMessage(broker, message),
  );
}

async function play(
  processes: ReturnType<typeof supplyHelperProcess>,
  scene: Scene,
  route: (message: object) => void,
): Promise<void> {
  const watches: { close(): void }[] = [];
  try {
    await scene(
      (message) => () => route(message),
      (watch) => {
        watches.push(watch);
        return watch;
      },
    );
  } finally {
    for (const watch of watches) watch.close();
    // The end of the process releases every request without an answer.
    processes.children[0]!.emit("exit", 0, null);
  }
}
