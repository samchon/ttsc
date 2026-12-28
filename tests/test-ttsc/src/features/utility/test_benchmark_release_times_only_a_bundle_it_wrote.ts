import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkPerformanceReleaseHost as Host } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseHost.ts";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a build without a bundle gives no time. The bundle of the build
 * before had the right size and passed for it.
 *
 * 1. Leave a whole bundle, then build without writing one.
 * 2. Write a bundle that lacks most of the project.
 * 3. Write a whole one, and require a time.
 *
 * @evidence contracts/testing.md#behavioral-verification The function that times every bundler build gets a real output file and a build that writes it, or does not.
 * @evidence contracts/testing.md#independent-expectations The harness calls a bundle below 500,000 bytes incomplete, and the sizes lie on both sides of that number.
 * @evidence contracts/testing.md#distinguishing-cases The left bundle is large enough, so only its age tells it from a new one. One byte separates the refused size from the accepted one.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over one file in its own folder. No bundler runs.
 */
export async function test_benchmark_release_times_only_a_bundle_it_wrote(): Promise<void> {
  const output = path.join(TestProject.tmpdir("benchmark-bundle-"), "out.js");
  const write = (size: number) => async () =>
    fs.writeFileSync(output, Buffer.alloc(size, " "));
  await write(500_000)();
  for (const build of [async () => {}, write(499_999)])
    await assert.rejects(
      Host.time(output, build),
      /the bundle lacks most of the project/,
      "timed a bundle that the build did not write",
    );
  assert.ok((await Host.time(output, write(500_000))) >= 0);
}
