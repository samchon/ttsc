import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { OwnedE2eEntry } from "../batch/OwnedE2eEntry";

/**
 * Verifies the native compiler and OS watcher agree on the selected graph.
 *
 * 1. Copy just the existing topology graph and its response-file sibling.
 * 2. Launch the observer with the pinned compiler used for real emits and
 *    listings.
 * 3. Require its complete verdict and original native retirement receipt.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual corpus runs native compiler listings and emits with production topology subscriptions, waits for real delivery and checks product quietness before the owner can return success.
 * @evidence contracts/testing.md#independent-expectations The existing fixture's authored config, response file and data name the expected source/product/input paths. The native supervisor separately proves the actor and descendants have retired.
 * @evidence contracts/testing.md#distinguishing-cases Retains the source/output, forwarded paths, reference inputs, response changes, config recovery and reachable native alias/case distinctions of nativeCompilerTopologyCorpus in a standalone boundary.
 * @evidence contracts/testing.md#execution-ownership watchBoundaries runs this named export as watch-compiler-topology with the already built toolchain on Windows x64, Linux arm64 and macOS arm64.
 * @evidence contracts/e2e.md#necessary-boundary Native compiler membership and actual OS notification delivery must agree, including two emitted response-selected outputs. The retained source units consume prepared membership and cannot assert that agreement.
 * @evidence contracts/e2e.md#shared-execution One owned observer process reuses the two authored subtrees and the selected native compiler. Its profiles retain their own distinct topology lifetimes; it installs no consumer and builds no Go code.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The tracked allocation owns both graph copies. Unknown native retirement retains the exact allocation. A failed case reports the observer's captured failure diagnostic after native adjudication.
 * @evidence contracts/e2e.md#preserved-coverage Calls the original native topology corpus with both input trees and its original response-file and output observations. Assert zero exit and its explicit success result rather than inferring completion from child disappearance.
 */
export async function test_watch_native_compiler_topology(): Promise<void> {
  const allocated = TestProject.tmpdir("ttsc-native-watch-topology-");
  const root = TestProject.physicalPath(allocated);
  const e2e = path.join(TestProject.WORKSPACE_ROOT, "tests/test-e2e");
  for (const name of ["native-compiler-topology", "native-response-topology"])
    fs.cpSync(
      path.join(e2e, "fixtures/shared/tools", name),
      path.join(root, name),
      {
        recursive: true,
      },
    );
  const project = path.join(root, "native-compiler-topology");
  const result = await OwnedE2eEntry.run({
    entry: path.join(project, "worker.mjs"),
    execArgv: [
      "--import",
      pathToFileURL(
        path.join(
          TestProject.WORKSPACE_ROOT,
          "config/register-typescript-loader.mjs",
        ),
      ).href,
    ],
    args: [
      pathToFileURL(path.join(e2e, "src/batch/nativeCompilerTopologyCorpus.ts"))
        .href,
      project,
      TestProject.TSGO_BINARY,
    ],
    cwd: project,
    env: {
      ...process.env,
      TTSC_BINARY: TestProject.NATIVE_BINARY,
      TTSC_TSGO_BINARY: TestProject.TSGO_BINARY,
    },
    output: "pipe",
    observeRetirement: (state) => {
      if (state === "unknown")
        TestProject.retainTemporaryDirectory(
          allocated,
          "native watch observer retirement is unknown",
        );
    },
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.deepEqual(JSON.parse(result.stdout.toString()), { ok: true });
  // The worker names there what this host could not run.
  process.stderr.write(result.stderr);
}
