import assert from "node:assert/strict";

import { WATCH_BROKER } from "../../../../packages/unplugin/src/core/transform/tracker/broker/WATCH_BROKER";
import { getWatchBroker } from "../../../../packages/unplugin/src/core/transform/tracker/broker/getWatchBroker";
import { watchBrokerSource } from "../../../../packages/unplugin/src/core/transform/tracker/broker/watchBrokerSource";
import { LINUX_WATCH_HELPER } from "../../../../packages/unplugin/src/core/transform/tracker/linux/LINUX_WATCH_HELPER";
import { getLinuxWatchHelper } from "../../../../packages/unplugin/src/core/transform/tracker/linux/getLinuxWatchHelper";
import { supplyHelperProcess } from "../internal/watch-broker/supplyHelperProcess";

/**
 * Verifies the watch helper of each platform is started with the exact request
 * it understands, serves every watch of the process, and tells its watches of
 * every way it can end.
 *
 * Silence of a watch lets a generation be served without reading its inputs. A
 * helper that ends unheard would therefore serve stale modules, and an error
 * without a listener would end the host itself.
 *
 * 1. Start the Windows and macOS broker on supplied systems and compare the
 *    request, then end it in each way and assert what its watches hear.
 * 2. Do the same with the Linux helper, including a binary that never answers.
 *
 * @evidence contracts/testing.md#behavioral-verification getWatchBroker and getLinuxWatchHelper run whole over supplied process objects with real streams and events.
 * @evidence contracts/testing.md#independent-expectations The commands are the protocol of `ttsc __watch` and of the macOS program. A lost helper must fail each registration, release each drain unproven and clear the holder.
 * @evidence contracts/testing.md#distinguishing-cases Platforms, a missing binary or binding, missing pipes, a throwing start, a malformed line, an ended or broken pipe in both directions, a process error and an exit. A Linux binary that answered is started again and one that did not is refused.
 * @evidence contracts/testing.md#execution-ownership One in-process unit that covers all platforms on every system. No process runs, and both process-wide holders are restored.
 */
export async function test_watch_helpers_start_once_and_report_every_way_they_end(): Promise<void> {
  const broker = WATCH_BROKER.current;
  const helper = LINUX_WATCH_HELPER.current;
  try {
    WATCH_BROKER.current = undefined;
    LINUX_WATCH_HELPER.current = undefined;
    await assertBroker();
    await assertLinuxHelper();
  } finally {
    WATCH_BROKER.current = broker;
    LINUX_WATCH_HELPER.current = helper;
    LINUX_WATCH_HELPER.refused.delete(BINARY);
  }
}

const BINARY = "/supplied/ttsc-watch-helper";

/** Let the streams deliver what was written or broken. */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1)
    await new Promise((resolve) => setImmediate(resolve));
};

async function assertBroker(): Promise<void> {
  let warnings = 0;
  const host = (
    platform: NodeJS.Platform,
    processes: ReturnType<typeof supplyHelperProcess>,
  ) => ({
    execPath: "/supplied/node",
    fseventsBinding: (): string | null => "/supplied/fsevents.js",
    platform,
    resolveBinary: (): string | null => BINARY,
    spawn: processes.spawn,
    warnMissingBinding: () => void (warnings += 1),
  });
  const windows = supplyHelperProcess();
  /** Open the broker with one watch and one drain, and record what they hear. */
  const open = () => {
    const current = getWatchBroker(host("win32", windows));
    const heard: string[] = [];
    current.registrations.set(1, {
      drains: true,
      ready: () => heard.push("ready"),
      sink: {
        event: (directory, filename, eventType) =>
          heard.push(`${eventType} ${directory} ${String(filename)}`),
        failed: () => heard.push("failed"),
        gap: () => heard.push("gap"),
        unattributed: () => heard.push("unattributed"),
        unproven: () => heard.push("unproven"),
      },
      spellings: new Map([["C:\\real", "C:\\link"]]),
    });
    current.drains.set(2, (answered) => heard.push(`drain ${answered}`));
    return { current, child: windows.children.at(-1)!, heard };
  };

  // 1. The request, the single process and both directions of its protocol.
  const first = open();
  assert.deepEqual(windows.requests, [
    {
      command: BINARY,
      args: ["__watch"],
      options: { stdio: ["pipe", "pipe", "ignore"], windowsHide: true },
    },
  ]);
  assert.equal(first.current.probes, false);
  assert.equal(getWatchBroker(host("win32", windows)), first.current);
  assert.equal(windows.requests.length, 1, "one process serves every watch");
  assert.equal(first.current.transport!.send({ id: 3, op: "x" }), true);
  assert.equal(String(first.child.stdin.read()), '{"id":3,"op":"x"}\n');
  first.child.stdout.write('{"id":1,"directory":"C:\\\\real","filename":"a');
  await settle();
  assert.deepEqual(first.heard, [], "half a line is no message");
  first.child.stdout.write(
    '.ts","eventType":"change"}\r\n{"id":1,"gap":true}\n',
  );
  await settle();
  assert.deepEqual(first.heard.splice(0), ["change C:\\link a.ts", "gap"]);
  first.current.transport!.close();
  assert.equal(
    first.current.transport!.send({ id: 4 }),
    false,
    "an ended request stream refuses a message",
  );
  first.child.emit("exit", 0, null);
  assert.deepEqual(first.heard, ["failed", "ready", "drain false"]);

  for (const [name, stopped, end] of [
    ["malformed line", true, (c) => c.stdout.write("panic: watch\n")],
    ["ended output", true, (c) => c.stdout.end()],
    ["broken output", true, (c) => c.stdout.destroy(new Error("EPIPE"))],
    ["broken input", true, (c) => c.stdin.destroy(new Error("EPIPE"))],
    ["failed start", false, (c) => c.emit("error", new Error("ENOENT"))],
    ["exit", false, (c) => c.emit("exit", 1, null)],
    ["signal", false, (c) => c.emit("exit", null, "SIGKILL")],
  ] as [string, boolean, (child: (typeof windows.children)[0]) => void][]) {
    const starts: number = windows.requests.length;
    const { current, child, heard } = open();
    assert.equal(windows.requests.length, starts + 1, `${name}: a new process`);
    end(child);
    await settle();
    assert.deepEqual(heard, ["failed", "ready", "drain false"], name);
    assert.equal(current.registrations.size + current.drains.size, 0, name);
    assert.equal(WATCH_BROKER.current, undefined, name);
    assert.equal(child.kills > 0, stopped, `${name}: stops the process`);
  }

  // The macOS program runs on Node and speaks over its channel.
  const mac = supplyHelperProcess();
  const apple = getWatchBroker(host("darwin", mac));
  assert.deepEqual(mac.requests, [
    {
      command: "/supplied/node",
      args: ["-e", watchBrokerSource("/supplied/fsevents.js")],
      options: {
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        windowsHide: true,
      },
    },
  ]);
  assert.equal(apple.probes, true);
  assert.equal(apple.transport, undefined);
  let drained: boolean | undefined;
  apple.drains.set(9, (answered) => (drained = answered));
  apple.drainScopes = new Map([[9, new Set<number>()]]);
  mac.children[0]!.emit("message", { drained: true, id: 9 });
  assert.equal(drained, true, "a channel message reaches its waiter");
  mac.children[0]!.emit("exit", 0, null);
  assert.equal(warnings, 0, "no system has missed a binding yet");
  const unbound = getWatchBroker({
    ...host("darwin", mac),
    fseventsBinding: () => null,
  });
  assert.equal(unbound.probes, false, "no binding proves no stream");
  assert.equal(warnings, 1, "a missing binding is named");
  assert.deepEqual(mac.requests[1]!.args, ["-e", watchBrokerSource(null)]);
  mac.children[1]!.emit("exit", 0, null);

  // A broker that cannot start throws, and keeps no holder.
  const starts: number = windows.requests.length;
  assert.throws(
    () =>
      getWatchBroker({ ...host("win32", windows), resolveBinary: () => null }),
    /No ttsc native watch helper is available/,
  );
  assert.equal(windows.requests.length, starts, "nothing to start");
  const deaf = supplyHelperProcess(false);
  assert.throws(
    () => getWatchBroker(host("win32", deaf)),
    /has no protocol pipes/,
  );
  assert.equal(deaf.children[0]!.kills, 1);
  assert.throws(
    () =>
      getWatchBroker({
        ...host("win32", windows),
        spawn: () => {
          throw new Error("EAGAIN");
        },
      }),
    /EAGAIN/,
  );
  assert.equal(WATCH_BROKER.current, undefined);
}

async function assertLinuxHelper(): Promise<void> {
  const processes = supplyHelperProcess();
  const host = { resolveBinary: () => BINARY, spawn: processes.spawn };
  const refused = () => LINUX_WATCH_HELPER.refused;
  /** Open the helper with one watch and one sync, and record what they hear. */
  const open = () => {
    const current = getLinuxWatchHelper(host);
    assert.ok(current);
    const heard: string[] = [];
    current.subscriptions.set(1, {
      end: () => heard.push("end"),
      event: (eventType, filename) => heard.push(`${eventType} ${filename}`),
      ready: (live) => heard.push(`ready ${live}`),
    });
    current.syncs.set(2, (answered) => heard.push(`sync ${answered}`));
    return { current, child: processes.children.at(-1)!, heard };
  };

  assert.equal(
    getLinuxWatchHelper({ ...host, resolveBinary: () => null }),
    undefined,
  );
  assert.equal(processes.requests.length, 0, "nothing to start");

  for (const [name, stopped, end] of [
    ["exit", false, (c) => c.emit("exit", 1, null)],
    ["signal", false, (c) => c.emit("exit", null, "SIGKILL")],
    ["process error", false, (c) => c.emit("error", new Error("EIO"))],
    ["broken output", true, (c) => c.stdout.destroy(new Error("EPIPE"))],
  ] as [string, boolean, (child: (typeof processes.children)[0]) => void][]) {
    const starts: number = processes.requests.length;
    const { current, child, heard } = open();
    assert.deepEqual(processes.requests.slice(starts), [
      {
        command: BINARY,
        args: ["__watch"],
        options: { stdio: ["pipe", "pipe", "ignore"], windowsHide: true },
      },
    ]);
    assert.equal(getLinuxWatchHelper(host), current, "one process serves all");
    child.stdout.write('{"id":1,"type":"change","name":"a.ts"}\n');
    await settle();
    assert.deepEqual(heard.splice(0), ["change a.ts"], name);
    // A write to a helper that is gone breaks its pipe; the exit reports it.
    child.stdin.destroy(new Error("EPIPE"));
    await settle();
    assert.deepEqual(heard, [], `${name}: a broken request pipe`);
    end(child);
    await settle();
    assert.deepEqual(heard, ["sync false", "end"], name);
    assert.equal(current.subscriptions.size, 0, name);
    assert.equal(LINUX_WATCH_HELPER.current, undefined, name);
    assert.equal(child.kills > 0, stopped, `${name}: stops the process`);
    assert.equal(refused().has(BINARY), false, `${name}: it did answer`);
  }

  // A binary that never answered, or cannot start, is not tried again.
  const silent = open();
  silent.child.emit("exit", 2, null);
  assert.deepEqual(silent.heard, ["sync false", "end"]);
  const starts: number = processes.requests.length;
  assert.equal(getLinuxWatchHelper(host), undefined);
  assert.equal(processes.requests.length, starts, "a refused binary");
  refused().delete(BINARY);
  const unstartable = {
    ...host,
    spawn: () => {
      throw new Error("EACCES");
    },
  };
  assert.equal(getLinuxWatchHelper(unstartable), undefined);
  assert.equal(getLinuxWatchHelper(host), undefined, "refused after a throw");
}
