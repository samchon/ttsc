import assert from "node:assert/strict";
import fs from "node:fs";

import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import { AuthoredHostProject } from "../../internal/AuthoredHostProject";

/**
 * Verifies how often a load that builds nothing asks the disk for the SDK.
 *
 * An SDK that is no ttsc package is proven file by file, and holds some ten
 * thousand files, so every repeated proof is a delay each command pays. The
 * selection of all packages needs one proof and each finished key a fresh one.
 * The source report of the load shares the last of them.
 *
 * 1. Load a check that lies inside its host, which is one binary, twice.
 * 2. Load a check beside a host that cannot take it, two binaries, twice.
 *
 * @evidence contracts/testing.md#behavioral-verification The loader runs whole over real descriptors, sources, SDK files and cache, and the product's own count of observations is read around the second load.
 * @evidence contracts/testing.md#independent-expectations One proof serves all selections and one each finished key, so the count is one more than the number of binaries.
 * @evidence contracts/testing.md#distinguishing-cases The same check is loaded with one binary and with two over one SDK, so a cost that does not follow the binaries shows.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: Go and the descriptor runtime are answered by `AuthoredHostProject`.
 */
export function test_a_warm_load_proves_the_sdk_once_and_once_for_each_binary(): void {
  const project = new AuthoredHostProject();
  const population = 600;
  for (let index = 0; index < population; ++index)
    fs.writeFileSync(
      project.file(`sdk/src/runtime/unit${index}.go`),
      "package x\n",
    );
  AuthoredGoTool.settle();
  const proofs = (names: readonly string[], binaries: number): number => {
    assert.equal(project.load(names).builds.length, binaries, names.join());
    const start = PluginBuildEnvironmentWitness.observations();
    assert.deepEqual(project.load(names).builds, []);
    return Math.floor(
      (PluginBuildEnvironmentWitness.observations() - start) / population,
    );
  };

  // 1.
  assert.equal(proofs(["check", "host"], 1), 1 + 1);

  // 2.
  assert.equal(proofs(["check", "legacy"], 2), 1 + 2);
}
