import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import path from "node:path";

/**
 * Verifies `ttsx` applies an installed dependency's own root configuration when
 * it transpiles that dependency.
 *
 * `banner-pkg` is installed under `node_modules` with its own tsconfig plugin
 * entry and `banner.config.cjs`. When the consumer's program requires it, the
 * runtime's dependency cache must hold the JavaScript output whose recorded
 * source is the independently resolved package index.ts, carrying that
 * package's banner text. The runtime manifest selects the cache being
 * inspected.
 *
 * 1. Copy the static package into the consumer's `node_modules`.
 * 2. Run `ttsx` on the consumer entry, which requires the package and scans the
 *    dependency cache metadata from the runtime manifest.
 * 3. Assert the printed value and that exactly one package-owned output carries
 *    the package banner; absent or ambiguous source ownership cannot pass.
 *
 * @evidence contracts/testing.md#behavioral-verification A real ttsx run must execute the copied node_modules package, print root-ran and report bannered=true only when one JavaScript output in the selected cache names the independently resolved banner-pkg/index.ts as its singleton source and carries the package banner.
 * @evidence contracts/testing.md#independent-expectations Authored package files determine root-ran and package root banner. The fixture resolves node_modules/banner-pkg/index.ts independently with native realpath, then checks existing emittedSources metadata; it does not derive its expected source from that metadata. Recorded ownership is not independent authentication of compiler provenance or the loaded image.
 * @evidence contracts/testing.md#distinguishing-cases The dependency's own configuration is the positive input and the consumer has no banner config. Unrelated cached index files cannot satisfy the source-path match, and missing or ambiguous matching JavaScript outputs produce bannered=false. Known external-map output remains the ordinary configured-source contrast.
 * @evidence contracts/testing.md#execution-ownership The utility boundary calls this scene against its installed consumer; execution crosses the installed ttsx launcher, native plugin and Node runtime.
 * @evidence contracts/e2e.md#necessary-boundary ttsx dependency transpilation, per-package plugin discovery and the runtime manifest meet only in a real runtime process.
 * @evidence contracts/e2e.md#shared-execution Reuses the installed compiler and launchers; the authored dependency is copied once. Its distinct native dependency compilation and runtime loading use one ttsx entry.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The package is copied only into this scenario's node_modules and the consumer has no ancestor banner configuration. Metadata is read after the actual dependency require; only its singleton independently resolved source output is inspected. The synchronous command result precedes assertions without certifying arbitrary descendant shutdown.
 * @evidence contracts/e2e.md#preserved-coverage Retains the exact root-ran bannered=true output and independent package/config inputs under utility/banner-package on Linux x64 (7.1). runtime.workspace-corpus independently covers the package-root source-owner successor.
 */
export function case_banner_ttsx_discovers_an_installed_package_root_config(
  root: string,
  run: (args: string[]) => SpawnSyncReturns<string>,
): void {
  TestProject.copyDirectory(
    path.join(root, "installed", "banner-pkg"),
    path.join(root, "node_modules", "banner-pkg"),
  );
  const result = run(["--cwd", root, "src/main.ts"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "root-ran bannered=true");
}
