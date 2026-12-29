import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { unpluginState } from "../../../../../packages/ttsc/src/internal/unpluginState";
import { PROJECT_RECORD_DIRECTORY } from "../../../../../packages/unplugin/src/core/bridge/PROJECT_RECORD_DIRECTORY";
import { prepareProjectRecordDirectory } from "../../../../../packages/unplugin/src/core/bridge/prepareProjectRecordDirectory";
import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AUTOMATIC_RULE_GLOBS } from "../internal/adapter-next/AUTOMATIC_RULE_GLOBS";
import { LOADER } from "../internal/adapter-next/LOADER";
import { isTtscLoader } from "../internal/adapter-next/isTtscLoader";
import { loadNext } from "../internal/adapter-next/loadNext";
import { loadersOf } from "../internal/adapter-next/loadersOf";

/**
 * Verifies `withTtsc` forwards Turbopack options and injects the webpack
 * plugin.
 *
 * The wrapper injected the webpack plugin and nothing else, so a project on
 * Turbopack got no transform at all and no error: the build succeeded and every
 * plugin-driven construct in it survived untransformed into a runtime failure
 * (samchon/ttsc#1310). Turbopack is the default bundler in the Next majors this
 * repository pins, so the covered path was the one fewer users are on. Options
 * must reach Turbopack's returned loader rule unchanged. This unit inspects
 * webpack plugin presence; actual webpack option delivery belongs to the host
 * experiment.
 *
 * 1. Wrap an empty config with project and explicit precompile options, and assert
 *    it opens the workers' session once and asks for the fallback records.
 * 2. Assert every automatic Turbopack glob routes through the ttsc loader with
 *    those exact options.
 * 3. Assert the webpack hook still injects one plugin.
 * 4. Name a fallback directory whose signal lost its record, and assert the
 *    wrapper moves it before either compiler reads its cache.
 *
 * @evidence contracts/testing.md#behavioral-verification
 *   Calls authored next with project and precompile options, asserting each automatic source glob uses the ttsc loader with unchanged options and the webpack hook injects exactly one plugin.
 * @evidence contracts/testing.md#independent-expectations
 *   Literal ts, tsx, mts and cts rules and the caller's project path establish Turbopack expectations independently. The webpack count checks additive registration; it cannot distinguish incorrect webpack option forwarding without executing that plugin's host hook.
 * @evidence contracts/testing.md#distinguishing-cases
 *   The empty caller configuration is the assembly-positive branch. Existing hooks and unrelated or conditional rules are owned by the complementary preservation and dedupe units; real webpack and Turbopack execution remain in the packed host batch.
 * @evidence contracts/testing.md#execution-ownership
 *   test_next_adapter_wires_both_bundlers calls next from loadNext with its project literal, inspects each returned rule and invokes the returned webpack hook; no bundler or installed consumer executes.
 */
export async function test_next_adapter_wires_both_bundlers(): Promise<void> {
  const effects: string[] = [];
  const next = await loadNext({
    fallbackDirectory: (root) => void effects.push(`fallback ${root}`),
    openSession: () => effects.push("session"),
  });
  const options = {
    project: "tsconfig.build.json",
    runExternalCode: true,
    precompile: ["src/main.ts", "../shared/src/index.ts"],
  };
  const config = next({}, options);
  assert.deepEqual(
    effects,
    ["session", `fallback ${process.cwd()}`],
    "the workers' session opens before the records are proven",
  );

  const rules = config.turbopack?.rules ?? {};
  const ledger = new TestFailureLedger();
  for (const glob of AUTOMATIC_RULE_GLOBS) {
    ledger.row(`rule ${glob}`, () => {
      const loaders = loadersOf(rules[glob]);
      assert.ok(
        loaders.some(isTtscLoader),
        `${glob} must route through ${LOADER}`,
      );
      const entry = loaders.find(isTtscLoader) as { options?: unknown };
      assert.deepEqual(
        entry.options,
        options,
        `${glob} must receive the wrapper's own options`,
      );
    });
  }
  ledger.throwIfFailed("automatic turbopack rule forwarding rows failed");

  // The webpack half is unchanged and must stay so.
  const webpackConfig = config.webpack?.({ plugins: [] }, {}) as {
    plugins: unknown[];
  };
  assert.equal(
    webpackConfig.plugins.length,
    1,
    "the webpack plugin must still be injected",
  );

  const fallback = path.join(
    TestProject.physicalPath(TestProject.tmpdir("ttsc-next-fallback-")),
    unpluginState.userDirectoryName(),
    "hosts",
    "a".repeat(32),
  );
  const orphan = path.join(
    prepareProjectRecordDirectory(
      path.join(fallback, PROJECT_RECORD_DIRECTORY),
      true,
    ),
    "orphan.signal",
  );
  projectSignals.ensure(orphan, "", true);
  const before = fs.readFileSync(orphan, "utf8");
  (await loadNext({ fallbackDirectory: () => fallback }))({}, options);
  assert.notEqual(
    fs.readFileSync(orphan, "utf8"),
    before,
    "the fallback records are proven too",
  );
}
