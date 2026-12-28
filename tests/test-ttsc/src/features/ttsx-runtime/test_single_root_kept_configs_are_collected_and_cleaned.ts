import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscCompiler } from "../../../../../packages/ttsc/src/TtscCompiler";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { authorKeptConfigs } from "../../internal/authorKeptConfigs";
import { withCapturedTtscCacheCommand } from "../../internal/withCapturedTtscCacheCommand";

/**
 * Verifies the single-root configs ttsx keeps below a package's own config are
 * collected and cleaned.
 *
 * A checked build of an entry outside the project's include keeps its config in
 * the default cache root below the owning config, so the compiler searches the
 * same `@types`. In a pnpm workspace each package has its own `node_modules`,
 * so that root is the package's, not the workspace root that the run collects
 * and `ttsc clean` removes: every new script name added a file there that
 * nothing ever removed.
 *
 * 1. Leave a config unused past the entry age in the package's
 *    `node_modules/.cache/ttsc/ttsx-configs`. A checked build of a script outside
 *    `include` keeps its own config there and collects the stale one.
 * 2. `ttsc clean` in the package removes the part, and so does
 *    `TtscCompiler.clean`, even with `TTSC_CACHE_DIR` naming another root.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual buildSingleRootProject, runTtsc clean and TtscCompiler.clean on a real workspace layout and observes only the files left in the package's cache.
 * @evidence contracts/testing.md#independent-expectations The expected directory is spelled from the package path and the documented layout names, and a forty-day-old modification time is past the thirty-day entry age by construction.
 * @evidence contracts/testing.md#distinguishing-cases A stale config and the build's own fresh one separate collection from wiping; the CLI and the API, with the default and another cache root, are each clean's own lane.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary workspaces; the build is given a compiler path that does not exist, so it stops after keeping its config without starting a compiler.
 */
export function test_single_root_kept_configs_are_collected_and_cleaned(): void {
  const ledger = new TestFailureLedger();
  ledger.row("a stale config", () => {
    const { kept, script, keep } = authorKeptConfigs();
    fs.mkdirSync(kept, { recursive: true });
    const stale = path.join(kept, ".ttsx-entry.stale.tsconfig.json");
    fs.writeFileSync(stale, "{}\n");
    const longAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    fs.utimesSync(stale, longAgo, longAgo);
    const [own, ...others] = keep(script);
    assert.ok(own);
    assert.deepEqual(others, []);
    assert.notEqual(
      own,
      path.basename(stale),
      "the build keeps its own config there and collects the stale one",
    );
  });
  for (const cacheDir of [undefined, "elsewhere"])
    ledger.row(`ttsc clean, cache ${cacheDir ?? "by default"}`, () => {
      const { root, pkg, kept, script, keep } = authorKeptConfigs();
      assert.equal(keep(script).length, 1);
      const cli = withCapturedTtscCacheCommand(root, [
        "clean",
        "--cwd",
        pkg,
        ...(cacheDir === undefined
          ? []
          : ["--cache-dir", path.join(root, cacheDir)]),
      ]);
      assert.equal(cli.status, 0, cli.stderr);
      assert.equal(fs.existsSync(kept), false);
    });
  ledger.row("TtscCompiler.clean", () => {
    const { root, pkg, kept, script, keep } = authorKeptConfigs();
    assert.equal(keep(script).length, 1);
    new TtscCompiler({
      cwd: pkg,
      env: {
        TTSC_CACHE_DIR: path.join(root, "elsewhere"),
        TTSC_GO_CACHE_DIR: "",
        GOCACHE: "",
      },
    }).clean();
    assert.equal(fs.existsSync(kept), false);
  });
  ledger.throwIfFailed("kept configs of single roots");
}
