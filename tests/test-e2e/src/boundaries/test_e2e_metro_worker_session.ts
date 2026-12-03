import {
  TestFailureLedger,
  TestProject,
  TestUnpluginProject,
} from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { E2eProcessTrace } from "../../../utils/src/E2eProcessTrace";
import { OwnedE2eEntry } from "../batch/OwnedE2eEntry";
import { MetroWorkspace } from "../internal/metro/internal/MetroWorkspace";
import { TestMetroRuntime } from "../internal/metro/internal/metro-runtime";

/**
 * Verifies live Metro workers share a compile and observe a dependency edit.
 *
 * Compile reuse depends on options and session identity inherited by separate
 * Node processes, and output must reflect invalidation of that authority.
 *
 * 1. Prepare one fixture, one count hook and a dependency outside its walk.
 * 2. Configure the built adapter and join two independent workers.
 * 3. Compact their records, edit the dependency and require new output.
 * 4. Propagate a failed delivery, restore the dependency and join recovery.
 *
 * @evidence contracts/testing.md#behavioral-verification A Node config uses the built CommonJS entry and forks actual Node workers that require its returned transformer. Output, exit and native count bytes come from the real producer and authored upstream callback.
 * @evidence contracts/testing.md#independent-expectations The fixture independently expects PLUGIN:FIRST, PLUGIN:SECOND and PLUGIN:RECOVERED. The Go producer witnesses the actual read of the dependency in its reference graph, then appends one byte per successful invocation. Missing dependency diagnostics must name the authored path.
 * @evidence contracts/testing.md#distinguishing-cases Initial sharing, the recorded dependency surviving compaction, a new stable key after an edit, excluded source, missing dependency failure and restored delivery each have an independent assertion.
 * @evidence contracts/testing.md#execution-ownership The candidate boundary runner invokes this function and awaits the fixture driver. The source-unit runner owns prepared cache-key and snapshot policy tests.
 * @evidence contracts/e2e.md#necessary-boundary Public config resolution, inherited session state, native compilation and actual worker shutdown cross Node processes. Prepared snapshots cannot certify the connection.
 * @evidence contracts/e2e.md#shared-execution One fixture and native plugin source serve a single configuration process. Two children test admission and a third consumes the edited, failed and recovered states.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity One owned project and session start cold. The count log sits outside the project walk. Children settle before mutation and cleanup, with unconfirmed ownership preserved on abnormal driver exit.
 * @evidence contracts/e2e.md#preserved-coverage This implements the Metro worker sharing/rekey boundary. The legacy mixed Metro/Turbopack resident and its native assembly assertions remain registered separately during rehearsal.
 */
export async function test_e2e_metro_worker_session(): Promise<void> {
  const workspace = MetroWorkspace.open();
  let joined = true;
  await new TestFailureLedger().run(
    () =>
      runWorkerSession(workspace, () => {
        joined = false;
      }),
    [
      () => {
        if (joined) MetroWorkspace.close(workspace);
      },
    ],
    "Metro worker session and cleanup failed",
  );
}

async function runWorkerSession(
  workspace: MetroWorkspace.IWorkspace,
  retain: () => void,
): Promise<void> {
  const root = MetroWorkspace.enterProject(workspace);
  const external = MetroWorkspace.enterExternal(workspace);
  const helper = path.join(external, "metro-worker-helper.txt");
  fs.writeFileSync(helper, "first\n");
  const temporary = path.join(workspace.base, "session");
  fs.mkdirSync(temporary);
  const runLog = path.join(workspace.base, "native-runs.bin");
  const helperFromRoot = path.relative(root, helper).split(path.sep).join("/");
  const tsconfig = path.join(root, "tsconfig.json");
  const config = JSON.parse(fs.readFileSync(tsconfig, "utf8"));
  config.compilerOptions.plugins = [
    {
      transform: "./plugin.cjs",
      name: "read",
      operation: "read-configured-helper",
      path: helperFromRoot,
    },
    {
      transform: "./plugin.cjs",
      name: "report",
      operation: "emit-dependencies",
      dependencies: [helperFromRoot],
    },
    {
      transform: "./plugin.cjs",
      name: "prove",
      operation: "emit-graph",
      edges: { "src/main.ts": [helperFromRoot] },
    },
    {
      transform: "./plugin.cjs",
      name: "count",
      operation: "count-runs",
      runLog,
    },
  ];
  fs.writeFileSync(tsconfig, JSON.stringify(config));

  const fixture = fileURLToPath(
    new URL("../../fixtures/metro/worker-session.cjs", import.meta.url),
  );
  const result = await OwnedE2eEntry.run({
    entry: fixture,
    execArgv: [],
    args: [
      "config",
      JSON.stringify({
        root,
        helper,
        runLog,
        source: TestUnpluginProject.mainSource(root),
        configEntry: TestMetroRuntime.libPath("index", "js"),
        fingerprintEntry: TestMetroRuntime.libPath("core/fingerprint", "js"),
        upstream: TestMetroRuntime.fakeUpstreamPathOnDisk(),
        traceRuntime: E2eProcessTrace.runtimePath,
      }),
    ],
    cwd: root,
    env: {
      ...process.env,
      TEMP: temporary,
      TMP: temporary,
      TMPDIR: temporary,
      TTSC_UNPLUGIN_TRANSFORM_SESSION: "",
    },
    observeRetirement: (state) => {
      if (state === "unknown") {
        retain();
        const reason = "Metro worker retirement is unknown";
        TestProject.retainTemporaryDirectory(workspace.base, reason);
        TestProject.retainSharedPluginCache(reason);
      }
    },
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(
    result.status,
    0,
    "the config process joined successful Metro workers",
  );
}
