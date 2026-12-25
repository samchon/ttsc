import { TestUnpluginRuntime } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";

import { E2eProcessTrace } from "../../../../../../utils/src/E2eProcessTrace";
import { createCacheProject } from "../../../../internal/unplugin/internal/transform-project-cache/createCacheProject";
import { projectModules } from "../../../../internal/unplugin/internal/transform-project-cache/projectModules";

/**
 * Verifies the complete transform survives Darwin's high-descriptor spawn edge.
 *
 * On macOS, Node cannot spawn a child once the descriptors it hands over lie
 * above 10,240: the spawn fails with `EBADF`. Runtime probes, descriptor
 * evaluation, the Go build, and the native execution all spawn or open files,
 * so each must survive it.
 *
 * By default macOS allows a process no descriptor above that threshold. The
 * host has to raise `kern.maxfilesperproc` first, as the workflow does.
 *
 * 1. Open descriptors until the last one opened is at least 10,500.
 * 2. Assert that an ordinary spawn fails there.
 * 3. Run a build-scoped transform and assert it succeeds, then close every
 *    descriptor.
 *
 * @evidence contracts/testing.md#behavioral-verification On Darwin descriptors are opened through 10500 and actual build-scoped transform succeeds before reset and descriptor close.
 * @evidence contracts/testing.md#independent-expectations Descriptor numbers, the failure of Node's own spawn and the successful native result make the spawn-capacity boundary observable.
 * @evidence contracts/testing.md#distinguishing-cases High descriptor native host spawn/watch boundary; the failing ordinary spawn shows that the process stands beyond it.
 * @evidence contracts/testing.md#execution-ownership The Darwin compatibility cell raises the kernel's cap and invokes this actor. A host that keeps the cap fails it.
 * @evidence contracts/e2e.md#necessary-boundary Real macOS descriptor population surrounds runtime probes, producer build and native execution, exposing spawn/open failures unavailable through a direct portable unit call.
 * @evidence contracts/e2e.md#shared-execution One single-module project and build scope execute at the high descriptor boundary. Cached native artifacts may skip a cold Go rebuild; success does not certify a cold artifact compilation under the descriptor threshold.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Darwin-only descriptor handles belong to this case; cache reset and reverse descriptor closure run in finally. Tracked roots end at process exit.
 * @evidence contracts/e2e.md#preserved-coverage Retained assertions: On Darwin descriptors are opened through 10500 and actual build-scoped transform succeeds before reset and descriptor close. These tags transfer no portable cases and remove no behavioral checks. Native setup and cleanup limitations above remain explicit.
 */
export async function test_transformttsc_survives_high_darwin_descriptors(): Promise<void> {
  const api = await TestUnpluginRuntime.loadUnpluginApi();
  const project = createCacheProject({ fileCount: 1, graphFanout: 1 });
  const file = projectModules(project.root)[0]!;
  const cache = api.createTtscTransformCache();
  const descriptors: number[] = [];
  try {
    while ((descriptors.at(-1) ?? -1) < 10_500) {
      try {
        descriptors.push(fs.openSync("/dev/null", "r"));
      } catch (error) {
        throw new Error(
          `no descriptor opened above ${descriptors.at(-1)}; raise the cap of one process with "sudo sysctl -w kern.maxfilesperproc=20480"`,
          { cause: error },
        );
      }
    }
    assert.equal(
      (
        E2eProcessTrace.spawnSync("/usr/bin/true", { stdio: "pipe" }).error as
          | NodeJS.ErrnoException
          | undefined
      )?.code,
      "EBADF",
      "an ordinary spawn must fail above the threshold",
    );
    api.beginTtscTransformBuild(cache);
    assert.ok(
      await api.transformTtsc(
        file,
        fs.readFileSync(file, "utf8"),
        api.resolveOptions(),
        undefined,
        cache,
        { addWatchFile: () => undefined },
      ),
      "runtime probes, descriptor evaluation, Go build and native execution must survive high descriptors",
    );
  } finally {
    api.resetTtscTransformCache(cache);
    for (const descriptor of descriptors.reverse()) fs.closeSync(descriptor);
  }
}
