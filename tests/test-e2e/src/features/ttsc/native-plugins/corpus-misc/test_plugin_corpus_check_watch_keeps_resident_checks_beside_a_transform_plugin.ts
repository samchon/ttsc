import { SHARED_PLUGIN_CACHE_DIR } from "../../../../internal/ttsc/internal/plugin-cache";
import {
  assert,
  fs,
  goPath,
  path,
  setupLintProject,
  spawn,
  ttscBin,
  workspaceRoot,
} from "../../../../internal/ttsc/internal/plugin-corpus";
import { WatchSession } from "../../../../internal/ttsc/internal/watch";

/**
 * Verifies a no-emit watch runs linked lint and transform analysis on one
 * resident Program, including when lint reports a warning or error.
 *
 * Before #1864 one transform-stage plugin sent every cycle to the one-shot
 * build, so `@ttsc/lint` started cold each save. Before #1865 every cycle was
 * followed by a separate compiler listing, and before #1869 a failing resident
 * cycle ran a cold recovery check on top of the resident reply.
 *
 * 1. Start `ttsc --noEmit --watch --diagnostics` with debug reporting on a lint
 *    project that also selects the `@ttsc/paths` transform, from clean source.
 * 2. Introduce a `no-var` warning, add a `no-debugger` error, then fix both.
 * 3. Require one stable transform host with one Program update per save. Check
 *    both findings and the build markers. Reject an extra listing or recovery
 *    check after startup.
 * 4. Close the watch, then require `ttsc --no-plugins --noEmit` to pass the same
 *    failing source through the plain compiler (#1867).
 *
 * @evidence contracts/testing.md#behavioral-verification The real watch emits one resident reply on each cycle. That host's telemetry shows one Program load and three updates while the check reports warning, error and recovery outcomes. A repeated listing or recovery call is visible in the transcript. The final one-shot passes with plugins disabled.
 * @evidence contracts/testing.md#independent-expectations The authored var and debugger statements determine their own lint findings and severities. The check-serve protocol requires one load and one update per compatible edit.
 * @evidence contracts/testing.md#distinguishing-cases Owns the mixed check-plus-transform analysis selection, a passing and a failing resident cycle, and the plain-compiler `--no-plugins` control; `watch-resident-inputs` owns config and root transitions of a check-only selection, and test_ttsc_watch_plugin_free_check_keeps_private_incremental_state owns the plugin-free lane.
 * @evidence contracts/testing.md#execution-ownership The Linux arm64 watch-resident-check-and-transform receipt calls this export; WatchSession owns one real launcher and joins it before the one-shot control runs.
 * @evidence contracts/e2e.md#necessary-boundary The shared analysis must survive real filesystem edits, plugin loading, the native host and the watch topology worker. The reply identifies the host and counts its Program loads and updates.
 * @evidence contracts/e2e.md#shared-execution Four cycles share one watch child, workspace plugin sources and the suite-owned cache. The case asserts telemetry and debug reports rather than build timings.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The copied fixture owns its config, source and plugin links; the session closes before the control run, and the shared cache is never removed.
 * @evidence contracts/e2e.md#preserved-coverage Keeps the failing, passing and plain-compiler control cases and the no-listing and no-recovery checks. The warm host now owns both stages and continues to answer after a lint failure.
 */
export async function test_plugin_corpus_check_watch_keeps_resident_checks_beside_a_transform_plugin(): Promise<void> {
  const root = setupLintProject("lint-violations");
  fs.symlinkSync(
    path.join(workspaceRoot, "packages", "paths"),
    path.join(root, "node_modules", "@ttsc", "paths"),
    "junction",
  );
  const tsconfig = path.join(root, "tsconfig.json");
  const config = JSON.parse(fs.readFileSync(tsconfig, "utf8")) as {
    compilerOptions: { plugins: unknown[] };
  };
  config.compilerOptions.plugins.push({ transform: "@ttsc/paths" });
  fs.writeFileSync(tsconfig, JSON.stringify(config), "utf8");
  fs.writeFileSync(
    path.join(root, "lint.config.json"),
    JSON.stringify({ rules: { "no-var": "warning", "no-debugger": "error" } }),
  );
  const source = path.join(root, "src", "main.ts");
  fs.writeFileSync(source, "const modern = 1;\nJSON.stringify(modern);\n");
  const env = {
    PATH: goPath(),
    TTSC_CACHE_DIR: SHARED_PLUGIN_CACHE_DIR,
  };
  const session = new WatchSession(root, {
    args: ["--noEmit", "--diagnostics"],
    env: { ...env, TTSC_WATCH_DEBUG_INPUTS: "1" },
  });
  const assertCycle = async (
    count: number,
    status: "complete" | "failed",
  ): Promise<string> => {
    await session.waitForBuilds(count);
    const transcript = session.transcript();
    const cycle = transcript.slice(
      transcript.lastIndexOf("[ttsc] rebuilding at"),
    );
    assert.match(
      cycle,
      new RegExp(`\\[ttsc\\] watch build ${status}\\b`),
      cycle,
    );
    return cycle;
  };
  try {
    await assertCycle(1, "complete");
    fs.writeFileSync(source, "var later = 2;\nJSON.stringify(later);\n");
    assert.match(await assertCycle(2, "complete"), /\[no-var\]/);
    fs.writeFileSync(
      source,
      "var legacy = 1;\ndebugger;\nJSON.stringify(legacy);\n",
    );
    assert.match(await assertCycle(3, "failed"), /\[no-debugger\]/);
    fs.writeFileSync(source, "const fixed = 3;\nJSON.stringify(fixed);\n");
    assert.doesNotMatch(
      await assertCycle(4, "complete"),
      /\[(?:no-var|no-debugger)\]/,
    );
    await session.waitForIdle();
  } finally {
    await session.close();
  }
  const transcript = session.transcript();
  const replies = residentReplies(transcript);
  const pid = replies[0]?.pid;
  assert.ok(
    pid !== undefined && Number.isSafeInteger(pid) && pid > 0,
    transcript,
  );
  assert.deepEqual(
    replies,
    [
      {
        plugin: "@ttsc/paths",
        pid,
        programLoads: 1,
        programUpdates: 0,
        reused: false,
      },
      {
        plugin: "@ttsc/paths",
        pid,
        programLoads: 1,
        programUpdates: 1,
        reused: true,
      },
      {
        plugin: "@ttsc/paths",
        pid,
        programLoads: 1,
        programUpdates: 2,
        reused: true,
      },
      {
        plugin: "@ttsc/paths",
        pid,
        programLoads: 1,
        programUpdates: 3,
        reused: true,
      },
    ],
    transcript,
  );
  assert.deepEqual(
    transcript.match(/\[ttsc\] watch build (?:complete|failed)/g),
    [
      "[ttsc] watch build complete",
      "[ttsc] watch build complete",
      "[ttsc] watch build failed",
      "[ttsc] watch build complete",
    ],
    transcript,
  );
  // Startup lists the project; no save may list it again.
  assert.doesNotMatch(
    transcript.slice(transcript.indexOf("[ttsc] watch build complete")),
    /\[ttsc:debug\] compiler listing /,
    transcript,
  );
  assert.doesNotMatch(transcript, /\[ttsc:debug\] recovery check/, transcript);
  assert.equal(transcript.match(/\[no-var\]/g)?.length, 2, transcript);

  fs.writeFileSync(
    source,
    "var legacy = 1;\ndebugger;\nJSON.stringify(legacy);\n",
  );
  const plain = spawn(ttscBin, ["--no-plugins", "--noEmit", "--cwd", root], {
    cwd: root,
    env,
  });
  assert.ifError(plain.error);
  assert.equal(plain.status, 0, `${plain.stdout}\n${plain.stderr}`);
  assert.doesNotMatch(`${plain.stdout}\n${plain.stderr}`, /no-var/);
}

/** The debug-reported resident replies in cycle order. */
function residentReplies(transcript: string) {
  return transcript
    .split(/\r?\n/)
    .filter((line) => line.startsWith("[ttsc:debug] resident reply "))
    .map(
      (line) =>
        JSON.parse(line.slice("[ttsc:debug] resident reply ".length)) as {
          plugin?: string;
          pid: number;
          programLoads: number;
          programUpdates: number;
          reused: boolean;
        },
    )
    .map(({ plugin, pid, programLoads, programUpdates, reused }) => ({
      plugin,
      pid,
      programLoads,
      programUpdates,
      reused,
    }));
}
