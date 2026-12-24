import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { SidecarEnvironment } from "../../../../packages/ttsc/lib/compiler/internal/sharedHost/SidecarEnvironment.js";
import { E2eProcessTrace } from "../../../utils/src/E2eProcessTrace";
import { readE2eTraceMeasurements } from "../internal/readE2eTraceMeasurements";
import { WatchSession } from "../internal/ttsc/internal/watch";

/**
 * Verifies the packed TypeScript 7.1 watch follows changing source membership.
 *
 * 1. Start a compiler watch below the prepared nightly consumer.
 * 2. Add an invalid root, repair the assignment and remove the root.
 * 3. Require a clean joined status and no products in the project.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual installed Node launcher and native watcher run under the leaf. Process observations record the compiler that watch starts, or the one its resident host is started for. Each authored insertion, edit and removal supplies its expected diagnostics before joined closure.
 * @evidence contracts/testing.md#independent-expectations The leaf's direct native manifest and platform dependency independently supply the version and executable. The added literal string-to-number assignment requires TS2322 on that file. Assigning 42 and removing the root have clean outcomes.
 * @evidence contracts/testing.md#distinguishing-cases An initially absent root, added invalid root, repaired root and final absent root share one actual watch. Version probing and a resolved status distinguish the nightly selection and retirement from a workspace-only watch.
 * @evidence contracts/testing.md#execution-ownership The installed 7.1 runner supplies a verified producer and observes one named receipt. The case owns the authored project and reuses the same launcher for its version check.
 * @evidence contracts/e2e.md#necessary-boundary The installed selector, actual nightly compiler, native filesystem subscription and IPC close must agree. Direct topology tests cannot certify that connection.
 * @evidence contracts/e2e.md#shared-execution One prepared installed leaf supplies all steps. All three filesystem mutations use one live watcher and the version query needs no extra installation or build.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Only this tracked child project holds mutable sources. The installed leaf remains available until actual IPC shutdown and close. An unresolved session withholds both the child and its owning installation.
 * @evidence contracts/e2e.md#preserved-coverage The nightly cell retains positive and negative compiler diagnostics, source membership and actual close. Compiler and topology owners retain their distinct plugin and emit assertions.
 */
export async function case_installed_compiler_watch(options: {
  launcher: string;
  project: string;
  retain: (reason: string) => void;
}): Promise<void> {
  const root = TestProject.tmpdir("watch-7.1-", options.project);
  const resolve = createRequire(path.join(options.project, "package.json"));
  const manifest = resolve.resolve("@typescript/native/package.json");
  const { version } = resolve(manifest) as {
    version: string;
  };
  assert.match(version, /^7\.1\./);
  const platform = createRequire(manifest).resolve(
    `@typescript/typescript-${process.platform}-${process.arch}/package.json`,
  );
  const executable = fs.realpathSync.native(
    path.join(
      path.dirname(platform),
      "lib",
      process.platform === "win32" ? "tsc.exe" : "tsc",
    ),
  );
  const env = SidecarEnvironment.merge(process.env, {
    NODE_PATH: undefined,
    TTSC_BINARY: undefined,
    TTSC_TSGO_BINARY: undefined,
  });
  const reported = E2eProcessTrace.spawnSync(
    process.execPath,
    [options.launcher, "--version"],
    { cwd: root, env, encoding: "utf8", windowsHide: true },
  );
  assert.ifError(reported.error);
  assert.equal(reported.status, 0, reported.stderr);
  assert.equal(reported.signal, null);
  assert.ok(reported.stdout.includes(`(Version ${version})`), reported.stdout);

  const source = path.join(root, "src");
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, "main.ts"), "export const stable = 1;\n");
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { types: [], strict: true },
      include: ["src"],
    }),
  );
  const added = path.join(source, "added.ts");
  const sink = process.env.TTSC_E2E_TRACE;
  const trace = TestProject.tmpdir("watch-installed-compiler-", sink);
  if (sink !== undefined)
    TestProject.retainTemporaryDirectory(trace, "Installed watch observations");
  const session = new WatchSession(root, {
    launcher: options.launcher,
    args: ["--noEmit"],
    env: { TTSC_E2E_TRACE: trace },
    retain: (reason) => {
      options.retain(reason);
      TestProject.retainTemporaryDirectory(trace, reason);
    },
  });
  const failures: unknown[] = [];
  let offset = 0;
  const observe = async (count: number) => {
    await session.waitForBuilds(count);
    await session.waitForIdle();
    const logs = session.transcript();
    const cycle = logs.slice(offset);
    offset = logs.length;
    return cycle;
  };
  try {
    assert.doesNotMatch(await observe(1), /TS2322|watch build failed/);
    fs.writeFileSync(added, 'export const added: number = "broken";\n');
    const failure = await observe(2);
    assert.match(failure, /added\.ts[^\n]*TS2322/);
    assert.match(failure, /watch build failed/);
    fs.writeFileSync(added, "export const added: number = 42;\n");
    assert.doesNotMatch(await observe(3), /TS2322|watch build failed/);
    fs.unlinkSync(added);
    assert.doesNotMatch(await observe(4), /TS2322|watch build failed/);
  } catch (error) {
    failures.push(error);
  } finally {
    try {
      await session.close();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(
      failures,
      "Installed compiler watch and closure failed",
    );
  assert.deepEqual(session.exitResult(), { code: 0, signal: null });
  const observations = readE2eTraceMeasurements(trace, []);
  assert.deepEqual(observations.integrityProblems, []);
  const compilers = observations.processObservations
    .map(({ observation }) => observation)
    .filter(
      (event) =>
        (event.event === "process-result" || event.event === "process-start") &&
        (event.started ?? event.data?.started) === true,
    )
    .flatMap((event) => {
      if (!("argv" in event) || !Array.isArray(event.argv)) return [];
      // The host that stands for the compiler is started with its path.
      const [program, compiler]: unknown[] = event.argv;
      const binary =
        typeof program === "string" &&
        path.parse(program).name === "ttsc-compile"
          ? compiler
          : program;
      return typeof binary === "string" &&
        path.basename(binary) === path.basename(executable)
        ? [fs.realpathSync.native(binary)]
        : [];
    });
  assert.ok(
    compilers.length > 0,
    "Installed watch must run its native compiler or the host that holds it",
  );
  assert.deepEqual([...new Set(compilers)], [executable]);
  assert.deepEqual(fs.readdirSync(root).sort(), ["src", "tsconfig.json"]);
  assert.deepEqual(fs.readdirSync(source), ["main.ts"]);
  fs.rmSync(root, { recursive: true });
}
