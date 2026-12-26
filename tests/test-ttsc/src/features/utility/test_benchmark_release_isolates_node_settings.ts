import assert from "node:assert/strict";

import { loadBenchmarkInstallation } from "../../internal/loadBenchmarkInstallation";

/**
 * Verifies the measured installation owns its Node startup and caches (#3347).
 *
 * 1. Name an enclosing ttsx preload, external module path and shared cache.
 * 2. Ask both variants for command environments with and without the record.
 * 3. Check that neither inherits an override or changes the original settings.
 *
 * @evidence contracts/testing.md#behavioral-verification The command and watch owners both call the installation's environment method.
 * @evidence contracts/testing.md#independent-expectations A variant must load its own modules and start with no externally warmed code. Its harness settings still select the measured release.
 * @evidence contracts/testing.md#distinguishing-cases The preload outlives its record if only TTSX variables are cleared. Mixed spellings exercise aliases without relying on the test host's casing.
 * @evidence contracts/testing.md#execution-ownership The unit supplies a private loader with plain environment data. No hook runs and no child starts.
 */
export function test_benchmark_release_isolates_node_settings(): void {
  const load = loadBenchmarkInstallation();
  const preload = "--require=/other/ttsc/register";
  for (const record of [JSON.stringify(["", preload]), undefined]) {
    const env = Object.freeze({
      NODE_OPTIONS: preload,
      Node_Options: "--import=/other/ttsc/hook",
      TTSX_NODE_OPTIONS_RECORD: record,
      NODE_PATH: "/other/modules",
      Node_Path: "/other/modules",
      NODE_COMPILE_CACHE: "/shared",
      Node_Compile_Cache: "/shared",
      TTSC_BENCH_RELEASE: "0.41.2",
    });
    const installation = load({ env });
    for (const variant of ["release", "candidate"] as const) {
      const child = installation.environment(variant);
      assert.equal(
        child.NODE_OPTIONS,
        undefined,
        "inherited the outer Node preload",
      );
      for (const key of Object.keys(env))
        if (key !== "TTSC_BENCH_RELEASE")
          assert.equal(Object.hasOwn(child, key), false, key);
      assert.equal(child.TTSC_BENCH_RELEASE, "0.41.2");
    }
  }
}
