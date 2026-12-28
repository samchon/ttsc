import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the bundler adapters ask Node for a physical path only where the
 * answer never leaves its comparison.
 *
 * On a mapped network drive Node names the share, which no other path of the
 * project does. A record directory was then refused although it was safe. The
 * lookup `nativeRealpath` of `ttsc/path-identity` keeps the drive, and its own
 * unit proves that.
 *
 * 1. Read every source of `@ttsc/unplugin` and `@ttsc/metro` without comments.
 * 2. Require the files that call `realpathSync` to be the authored list.
 *
 * @evidence contracts/testing.md#behavioral-verification The sources of both adapters call the plain lookup in four files and nowhere else, so a new use of it is noticed.
 * @evidence contracts/testing.md#independent-expectations The four files are authored with the reason that admits each. Nothing is derived from the scan.
 * @evidence contracts/testing.md#distinguishing-cases A record, observer or loader path that returns to the plain lookup adds a file, and a scan that reads nothing misses the four.
 * @evidence contracts/testing.md#execution-ownership Unit test: reads the authored sources of two packages. No system can map a drive for a unit, so the choice of the lookup is judged by its call.
 */
export async function test_adapters_name_physical_paths_by_the_shared_lookup(): Promise<void> {
  const packages = path.join(TestProject.WORKSPACE_ROOT, "packages");
  const callers: string[] = [];
  for (const root of ["metro/src", "unplugin/src"])
    for (const name of fs.readdirSync(path.join(packages, root), {
      encoding: "utf8",
      recursive: true,
    })) {
      if (!name.endsWith(".ts")) continue;
      const code = fs
        .readFileSync(path.join(packages, root, name), "utf8")
        .split("\n")
        .filter((line) => !/^\s*(?:\/?\*|\/\/)/.test(line));
      if (code.some((line) => line.includes("realpathSync")))
        callers.push(`${root}/${name.replaceAll("\\", "/")}`);
    }
  const admitted = [
    // Compares two answers of its own.
    "metro/src/core/sameFile.ts",
    // Compares the folders of one walk with each other.
    "unplugin/src/core/discovery/findProjectTsconfigs.ts",
    // Runs on macOS alone, where no path has a drive.
    "unplugin/src/core/transform/tracker/broker/watchBrokerSource.ts",
    // Tells configs apart, and adds a further spelling of the project root.
    "unplugin/src/core/tsconfig/resolveRealPath.ts",
  ];
  assert.deepEqual(callers.sort(), admitted, "files that ask Node directly");
}
