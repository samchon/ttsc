import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { serialize } from "node:v8";
import { type MessagePort, Worker } from "node:worker_threads";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { TtsxNodeOptions } from "../../../../../packages/ttsc/src/internal/TtsxNodeOptions";
import { workerModuleUrl } from "../../../../../packages/ttsc/src/internal/workerModuleUrl";
import { CapabilityPluginResolver } from "../../../../../packages/ttsc/src/plugin/CapabilityPluginResolver";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import type { answerCommands } from "../../internal/answerCommands";

type Execute = NonNullable<
  ConstructorParameters<typeof CapabilityPluginResolver>[0]
>["execute"];

/**
 * Verifies a resolver's worker answers every request from that request's own
 * environment, and that a command it relays comes back as what it was.
 *
 * A language server keeps one worker for its whole session. An environment left
 * from an earlier request, or a failure softened on its way between the
 * threads, would keep serving plugins of a runtime that is no longer selected.
 *
 * 1. Resolve two configurations under two runtimes through one worker.
 * 2. Change, break and restore the environment; the kept proof follows it.
 * 3. Cancel a request while its command runs, then resolve again.
 * 4. Fail to start a command, which fails its request alone, then lose the proof
 *    of a command's end; the owner refuses all later work and reports it when
 *    it closes.
 * 5. Discard a kept proof, then lose the result and the reply of a command.
 * 6. Ask an owner of this process for a project without its configuration.
 *
 * @evidence contracts/testing.md#behavioral-verification The production resolver, its worker thread, the message relay and the capability store run on a real project.
 * @evidence contracts/testing.md#independent-expectations The runtime each command names, and the validity of each proof, follow from the authored environments alone.
 * @evidence contracts/testing.md#distinguishing-cases Two configurations and runtimes, an untrusted option, a refused option, a removed selector, a cancelled request with its own reason, an unknown retirement with a queued request behind it, a command without a result and one whose reply cannot be carried.
 * @evidence contracts/testing.md#execution-ownership A unit over one private project and one owned worker thread; every command is answered here, so no process starts.
 */
export async function test_capability_worker_keeps_each_request_with_its_own_environment(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-capability-worker-"),
  );
  TestProject.writeFiles(root, {
    "project/package.json": '{"private":true}',
    "project/first.json": '{"files":[]}',
    "project/second.json": '{"files":[],"include":[]}',
    "tools/one": "authored node one",
    "tools/two": "authored node two",
    "tools/refusing": "authored refusing node",
  });
  AuthoredGoTool.settle();
  const cwd = path.join(root, "project");
  const tool = (name: string): string => path.join(root, "tools", name);
  let env: NodeJS.ProcessEnv = {};
  const select = (name: string, change: NodeJS.ProcessEnv = {}): void => {
    env = SidecarEnvironment.merge(process.env, {
      NODE_OPTIONS: undefined,
      TTSC_BINARY: tool("helper"),
      TTSC_CACHE_DIR: path.join(root, "cache"),
      TTSC_NODE_BINARY: tool(name),
      [TtsxNodeOptions.RECORD]: undefined,
      ...change,
    });
  };
  const asked: { binary: string; options: string | undefined }[] = [];
  let reply: (binary: string) => answerCommands.IReply = (binary) =>
    AuthoredDescriptorEvaluator.runtime(binary);
  const plain: Execute = async (binary, args, options, _signal, observe) => {
    assert.equal(args[0], "-e");
    asked.push({ binary, options: options.env?.NODE_OPTIONS });
    const { error, signal, status, stderr = "", stdout = "" } = reply(binary);
    observe?.("joined");
    return {
      ...(error === undefined ? {} : { error }),
      output: [null, stdout, stderr],
      pid: 7,
      signal: signal ?? null,
      status:
        error === undefined && signal === undefined ? (status ?? 0) : null,
      stderr,
      stdout,
    };
  };
  let execute = plain;
  const create = () =>
    new CapabilityPluginResolver({
      env: () => env,
      execute: (...props) => execute(...props),
    });
  const resolver = create();
  const resolve = (tsconfig: string, signal?: AbortSignal) =>
    resolver.resolve({ capability: "lsp", cwd, tsconfig }, { signal });

  // 1. Two configurations, two runtimes.
  select("one");
  const first = await resolve("first.json");
  select("two");
  const second = await resolve("second.json");
  assert.deepEqual(
    [first.status, second.status, first.plugins, second.plugins],
    ["resolved", "resolved", [], []],
  );
  assert.deepEqual(asked, [
    { binary: tool("one"), options: undefined },
    { binary: tool("two"), options: undefined },
  ]);
  assert.equal(await second.isCurrent(), true);
  assert.equal(await first.isCurrent(), false, "another runtime is selected");
  select("one");
  assert.equal(await first.isCurrent(), true);
  assert.equal(await second.isCurrent(), false);

  // 2. The environment after the answer.
  const ledger = new TestFailureLedger();
  for (const [name, change] of [
    ["an untrusted option", { NODE_OPTIONS: "--conditions=unit" }],
    ["another variable", { TTSC_UNIT_VALUE: "1" }],
    ["no runtime", { TTSC_NODE_BINARY: path.join(root, "absent") }],
  ] as const)
    await ledger.rowAsync(name, async () => {
      select("one", change);
      assert.equal(await first.isCurrent(), false, "changed");
      select("one");
      assert.equal(await first.isCurrent(), true, "restored");
    });
  ledger.throwIfFailed("environments after the answer");
  select("refusing", { NODE_OPTIONS: "--no-warnings" });
  const rejected = { status: 9, stderr: "not allowed in NODE_OPTIONS" };
  const unspawned = { error: new Error("the runtime did not start") };
  for (const [pass, answer] of [rejected, rejected, unspawned].entries()) {
    reply = () => answer;
    asked.length = 0;
    const refused = await resolve("first.json");
    assert.equal(refused.status, "resolved");
    assert.equal(await refused.isCurrent(), false, `refused option (${pass})`);
    assert.ok(asked.length > 0, "a refused probe is not kept");
    assert.ok(
      asked.every(({ options }) => options === "--no-warnings"),
      "a probe runs under the options of its request",
    );
    await refused.release();
  }
  reply = (binary) => AuthoredDescriptorEvaluator.runtime(binary);
  await second.release();
  assert.equal(await second.isCurrent(), false, "a released proof");

  // 3. Cancellation while a command runs.
  const controller = new AbortController();
  const reason = new Error("the caller's reason");
  fs.writeFileSync(tool("late"), "authored late node");
  select("late");
  execute = async (_binary, _args, _options, signal, observe) => {
    controller.abort(reason);
    assert.equal(signal!.aborted, true, "the command is withdrawn at once");
    observe?.("joined");
    throw signal!.reason;
  };
  await assert.rejects(
    resolve("first.json", controller.signal),
    (error) => error === reason,
  );
  execute = plain;
  assert.equal((await resolve("first.json")).status, "resolved");
  await resolver.close();
  await assert.rejects(resolve("first.json"), /capability resolver is closed/);

  // 4. A command whose end is unknown.
  const lost = create();
  const unknown = new Error("native retirement is unknown");
  const options = { capability: "lsp", cwd, tsconfig: "second.json" };
  // One that never started ended for certain: its request fails, no other.
  const unstarted = new Error("the helper did not start");
  fs.writeFileSync(tool("late"), "authored unstarted node");
  execute = async () => {
    throw unstarted;
  };
  await assert.rejects(lost.resolve(options), (error: AggregateError) => {
    assert.ok(
      error.errors.some(({ message }) => message === unstarted.message),
    );
    return true;
  });
  execute = plain;
  assert.equal((await lost.resolve(options)).status, "resolved");
  execute = async (_binary, _args, _options, _signal, observe) => {
    observe?.("unknown");
    throw unknown;
  };
  fs.writeFileSync(tool("late"), "authored lost node");
  const [active, queued] = await Promise.allSettled([
    lost.resolve(options),
    lost.resolve(options),
  ]);
  assert.deepEqual([active.status, queued.status], ["rejected", "rejected"]);
  assert.match(
    String((queued as PromiseRejectedResult).reason),
    /capability resolver is closed/,
  );
  await assert.rejects(lost.close(), (error: AggregateError) => {
    assert.ok(error.errors.includes(unknown), "the original failure");
    return true;
  });

  // 5. What the owner tells the thread, which this case can change.
  const own: Worker[] = [];
  let omits = false;
  const told = new CapabilityPluginResolver({
    env: () => env,
    execute: (...props) => execute(...props),
    start: () => {
      const thread = new Worker(
        workerModuleUrl(
          path.join(
            TestProject.WORKSPACE_ROOT,
            "packages/ttsc/src/plugin/internal/capabilityPluginWorker.ts",
          ),
        ),
      );
      thread.on(
        "message",
        (message: {
          done: SharedArrayBuffer;
          kind: string;
          port: MessagePort;
        }) => {
          if (message.kind !== "command" || !omits) return;
          message.port.postMessage(serialize({ retirement: "joined" }));
          Atomics.store(new Int32Array(message.done), 0, 1);
          Atomics.notify(new Int32Array(message.done), 0);
        },
      );
      own.push(thread);
      return thread;
    },
  });
  execute = plain;
  select("one");
  const discarded = await told.resolve(options);
  assert.equal(await discarded.isCurrent(), true);
  // The first answer of a thread has the first handle.
  own[0]!.postMessage({ kind: "discard", handle: 1 });
  assert.equal(await discarded.isCurrent(), false);
  omits = true;
  fs.writeFileSync(tool("late"), "authored silent node");
  select("late");
  const omitted = await told.resolve(options);
  assert.equal(omitted.status, "resolved");
  assert.equal(await omitted.isCurrent(), false, "the runtime is unproved");
  omits = false;
  fs.writeFileSync(tool("late"), "authored uncarried node");
  execute = async (...props) => ({
    ...(await plain(...props)),
    stdout: (() => "") as unknown as string,
  });
  const unpublished = /native relay did not publish its reply/;
  await assert.rejects(told.resolve(options), (error: AggregateError) => {
    assert.ok(error.errors.some(({ message }) => unpublished.test(message)));
    return true;
  });
  await assert.rejects(told.close(), AggregateError);

  // 6. The owner a language server makes.
  const ordinary = new CapabilityPluginResolver();
  const absent = await ordinary.resolve({
    ...options,
    tsconfig: "absent.json",
  });
  assert.equal(absent.status, "unavailable");
  assert.deepEqual(absent.plugins, []);
  await ordinary.close();
}
