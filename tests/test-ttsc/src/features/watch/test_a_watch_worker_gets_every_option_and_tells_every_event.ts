import assert from "node:assert/strict";

import { serializeCompilerError } from "../../../../../packages/ttsc/src/internal/serializeCompilerError";
import type { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { openWatchClient } from "../../internal/authorWatchChannel";

/**
 * Verifies the launcher hands its watch worker every option, and passes on
 * every event the worker tells.
 *
 * An option left behind watches another project, and an event left behind loses
 * an edit. Roots that nobody listens for would be collected for nothing
 * (samchon/ttsc#3119).
 *
 * 1. Open a watch with every option and a build callback: the worker gets all
 *    options and no callback. It is asked for the watched roots, and without a
 *    listener for them it is not.
 * 2. Tell each event: the launcher's callback hears it, in order.
 * 3. Tell an error: it arrives as an Error with its message and its cause.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual client runs against an authored worker, and the case reads the options, the callbacks and the revision.
 * @evidence contracts/testing.md#independent-expectations Options and events are authored literals, and each expectation restates them.
 * @evidence contracts/testing.md#distinguishing-cases Every option has a value of its own, and each event has a callback of its own. A callback beside the options may not cross. A launcher without a listener for the roots stands beside the one with it.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; no thread, compiler, watcher or timer starts.
 */
export function test_a_watch_worker_gets_every_option_and_tells_every_event(): void {
  const options: Required<ConstructorParameters<typeof WatchTopology>[0]> = {
    binary: "/bin/tsc",
    cacheDir: "/cache",
    compilerArgsCwd: "/args",
    compilerProjectSelections: [{ passthroughIndex: 0, value: "a.json" }],
    cwd: "/project",
    emit: false,
    env: { MODE: "watch" },
    files: ["main.ts"],
    outDir: "dist",
    passthrough: ["--strict"],
    pinCompilerProject: true,
    projectRoot: "/project",
    tsconfig: "tsconfig.json",
  };
  const heard: unknown[][] = [];
  const errors: unknown[] = [];
  const note =
    (name: string) =>
    (...args: unknown[]): void => {
      heard.push([name, ...args]);
    };
  const { topology, worker } = openWatchClient(
    {
      onDebug: note("debug"),
      onError: (location, error) => {
        heard.push(["error", location]);
        errors.push(error);
      },
      onInputChange: note("input"),
      onProjectInputWatchRoots: note("roots"),
      onProjectInputWatchUnavailable: note("unavailable"),
      onTopologyChange: note("topology"),
    },
    { ...options, onBuild: () => undefined } as typeof options,
  );
  assert.deepEqual(worker.options, { ...options, reportRoots: true });
  assert.deepEqual(
    openWatchClient({}, options).worker.options,
    { ...options, reportRoots: false },
    "roots that nobody listens for are asked for",
  );

  const edit = { kind: "compiler", path: "/project/main.ts" } as const;
  for (const event of [
    { change: edit, event: "input", membershipRevision: 2 },
    { event: "topology", membershipRevision: 3 },
    { event: "debug", text: "why" },
    { event: "roots", roots: ["/a"] },
    { event: "unavailable", roots: ["/b"] },
    {
      error: serializeCompilerError(
        new Error("listing failed", { cause: new Error("tsc missing") }),
      ),
      event: "error",
      location: "tsconfig.json",
    },
  ] satisfies WatchTopologyWorkerProtocol.Reply[])
    worker.tell(event);
  assert.deepEqual(heard, [
    ["input", edit],
    ["topology"],
    ["debug", "why"],
    ["roots", ["/a"]],
    ["unavailable", ["/b"]],
    ["error", "tsconfig.json"],
  ]);
  assert.equal(topology.membershipRevision, 3);
  const [reported] = errors as [Error];
  assert.ok(reported instanceof Error, "an error arrives as an Error");
  assert.equal(reported.message, "listing failed");
  assert.equal((reported.cause as Error).message, "tsc missing");
}
