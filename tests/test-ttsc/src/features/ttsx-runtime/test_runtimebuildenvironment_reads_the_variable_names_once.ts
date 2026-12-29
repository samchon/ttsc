import assert from "node:assert/strict";

import { runtimeBuildEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/build/runtimeBuildEnvironment";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the projection of an environment lists its variable names once,
 * because every `ttsx` run projects the whole environment.
 *
 * Windows reads a variable under every spelling. A lookup of its own for each
 * of the variables that Node and the color decision read would list the names
 * again each time.
 *
 * 1. Project an environment that holds variables of all three readers.
 * 2. Require one listing of the names on each system, and the rows of each reader,
 *    so the projection did look for them.
 *
 * @evidence contracts/testing.md#behavioral-verification The production projection runs over an object that counts each listing of its names.
 * @evidence contracts/testing.md#independent-expectations One listing is enough to find every variable. The expected names are those of the authored environment.
 * @evidence contracts/testing.md#distinguishing-cases The environment holds a control name, `NODE_OPTIONS` and `FORCE_COLOR`, so a second listing for any reader counts, on Windows by the folded names and elsewhere by the exact ones.
 * @evidence contracts/testing.md#execution-ownership One pure function over an object in memory; the environment of the process is not read.
 */
export function test_runtimebuildenvironment_reads_the_variable_names_once(): void {
  const ledger = new TestFailureLedger();
  for (const platform of ["win32", "linux", "darwin"] as const)
    ledger.row(platform, () => {
      let listings = 0;
      const env: NodeJS.ProcessEnv = new Proxy<NodeJS.ProcessEnv>(
        {
          TTSC_PLUGIN_CONFIG_DIR: "/work",
          NODE_OPTIONS: "--no-warnings",
          FORCE_COLOR: "1",
        },
        {
          ownKeys(target) {
            ++listings;
            return Reflect.ownKeys(target);
          },
        },
      );
      const names = runtimeBuildEnvironment(env, platform).map(
        ([name]) => name,
      );
      for (const name of ["TTSC_PLUGIN_CONFIG_DIR", "NODE_OPTIONS", "<color>"])
        assert.ok(names.includes(name), name);
      assert.equal(listings, 1);
    });
  ledger.throwIfFailed("The projection listed the variable names again");
}
