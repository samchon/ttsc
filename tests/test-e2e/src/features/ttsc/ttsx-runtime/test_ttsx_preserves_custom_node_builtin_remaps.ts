import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runtimeTraceDirectory } from "../../../batch/runtimeTraceDirectory";

/**
 * Verifies ttsx leaves a user's preload its effect, in the program and in the
 * thread that asks Node about its loader.
 *
 * A user hook may intentionally map a builtin to another URL or use a
 * `node:`-shaped specifier outside Node's builtin set. The compatibility
 * correction owns only Node's exact prefix-stripping defect, so both custom
 * results must pass through.
 *
 * A preload also runs in the worker thread of the loader probe. One that throws
 * there ended the program, and later cost it ten seconds of waiting
 * (samchon/ttsc#3857).
 *
 * 1. Remap `node:sqlite` to a custom URL and `node:custom` to exact `custom`.
 * 2. Run a CommonJS entry that requires both remapped specifiers through ttsx.
 * 3. Assert both custom modules load instead of being rewritten by ttsx.
 * 4. Run an ES module that imports a CommonJS file, under a preload that throws
 *    outside the main thread. The program prints its own output, the preload
 *    threw in the worker of the probe, and the probe stored that no answer will
 *    come.
 *
 * @evidence contracts/testing.md#behavioral-verification Ttsx with an authored NODE_OPTIONS user hook requires node:sqlite and node:custom and must print custom-remap,non-builtin-exact-strip. The second run reads what the preload wrote before it threw, the program's own line and the number the probe stored before it ended its threads.
 * @evidence contracts/testing.md#independent-expectations The actual hook returns different literal CommonJS sources for a custom URL and exact custom specifier; their exported values independently distinguish unwanted builtin-prefix correction. The body of the first probe thread never runs in the second run, so only the thread that hears its end can store 3.
 * @evidence contracts/testing.md#distinguishing-cases A genuine builtin remapped away from its normal URL and a node-shaped non-builtin exact strip both must remain user-owned. The unchanged native builtin branch is complementary coverage outside this case. An unheard error of the probe thread fails the second run by its status, and a wait that lasts its whole time leaves 0 in place of 3.
 * @evidence contracts/testing.md#execution-ownership The named test_ttsx_preserves_custom_node_builtin_remaps E2E entry owns the actual bootstrap and observations specified here. TestProject/internal helpers supply fixtures and completed process results; this acknowledgment does not infer portable unit coverage from similarly named tests.
 * @evidence contracts/e2e.md#necessary-boundary Node hook ordering, ttsx compatibility correction and CommonJS load must preserve real user resolve/load results. Direct correction predicates cannot prove actual hooks compose without overriding them. A unit supplies the threads of the probe, so only a real one shows that its end closes the channel and that the second one starts without the preload.
 * @evidence contracts/e2e.md#shared-execution One immutable hook/project and one host carry both remap inputs together. No separate host or plugin producer is created per specifier. The preload that throws needs a host of its own, since the preloads of a process are fixed when it starts.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity NODE_OPTIONS is supplied only in the child environment; the hooks belong to that native process and vanish on exit. TestProject tracks fixture files and no artifact invalidation is claimed. The second run has its own project and trace directory, and a foreign preload keeps the probe from using a kept answer.
 * @evidence contracts/e2e.md#preserved-coverage Original zero exit and exact two-remap string remain. The user hook is a supported extension boundary, not a monkeypatch of ttsx internals. The second run is new coverage.
 */
export function test_ttsx_preserves_custom_node_builtin_remaps() {
  const root = TestProject.commonJsProject({
    "custom-hook.cjs": `
      const { registerHooks } = require("node:module");
      const url = "ttsx-custom:sqlite-boundary";
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === "node:sqlite") {
            return { format: "commonjs", shortCircuit: true, url };
          }
          if (specifier === "node:custom") {
            return { format: "commonjs", shortCircuit: true, url: "custom" };
          }
          return nextResolve(specifier, context);
        },
        load(candidate, context, nextLoad) {
          if (candidate === url) {
            return {
              format: "commonjs",
              shortCircuit: true,
              source: 'module.exports = { source: "custom-remap" };',
            };
          }
          if (candidate === "custom") {
            return {
              format: "commonjs",
              shortCircuit: true,
              source: 'module.exports = { source: "non-builtin-exact-strip" };',
            };
          }
          return nextLoad(candidate, context);
        },
      });
    `,
    "src/main.ts": `
      declare function require(specifier: "node:sqlite" | "node:custom"): {
        source: string;
      };
      console.log([
        require("node:sqlite").source,
        require("node:custom").source,
      ].join(","));
    `,
  });

  const result = TestProject.spawn(
    TestProject.TTSX_BIN,
    ["--cwd", root, "src/main.ts"],
    {
      cwd: root,
      env: {
        NODE_OPTIONS: `--require ${JSON.stringify(path.join(root, "custom-hook.cjs"))}`,
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "custom-remap,non-builtin-exact-strip");

  survivePreloadThatThrowsInWorkers();
}

function survivePreloadThatThrowsInWorkers(): void {
  const root = TestProject.commonJsProject(
    {
      "main-thread-only.cjs": `
        const fs = require("node:fs");
        const path = require("node:path");
        const { isMainThread, threadId } = require("node:worker_threads");
        if (!isMainThread) {
          fs.appendFileSync(
            path.join(__dirname, "thrown.jsonl"),
            JSON.stringify({ pid: process.pid, threadId }) + "\\n",
          );
          throw new Error("this preload needs the main thread");
        }
      `,
      "src/main.mts": `
        import value from "./value.cjs";
        console.log(value.text);
      `,
      "src/value.cjs": 'module.exports = { text: "program-output" };\n',
      "src/value.d.cts":
        "declare const value: { text: string };\nexport = value;\n",
    },
    { compilerOptions: { module: "nodenext" } },
  );
  const trace = runtimeTraceDirectory(root, "failing-preload");
  const result = TestProject.spawn(
    TestProject.TTSX_BIN,
    ["--cwd", root, "src/main.mts"],
    {
      cwd: root,
      env: {
        NODE_OPTIONS: `--require ${JSON.stringify(path.join(root, "main-thread-only.cjs"))}`,
        TTSC_E2E_TRACE: trace,
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "program-output");

  const probes = fs
    .readdirSync(trace)
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) => readLines<ITraceEvent>(path.join(trace, name)))
    .filter(
      ({ data }) => data?.phase === "runtime-loader-worker-terminate-requested",
    )
    .map(({ data }) => data!);
  assert.deepEqual(
    probes.map(({ answer }) => answer),
    [3],
    "the wait did not end with the thread it waited for",
  );
  const thrown = readLines<{ pid: number; threadId: number }>(
    path.join(root, "thrown.jsonl"),
  );
  assert.ok(
    thrown.some(
      ({ pid, threadId }) =>
        pid === probes[0]!.pid && threadId === probes[0]!.workerThreadId,
    ),
    "the preload did not throw in the thread of the probe",
  );
}

interface ITraceEvent {
  data?: Record<string, unknown>;
}

function readLines<T>(file: string): T[] {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.length !== 0)
    .map((line) => JSON.parse(line) as T);
}
