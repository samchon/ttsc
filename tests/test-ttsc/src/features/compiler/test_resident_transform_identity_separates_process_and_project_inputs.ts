import assert from "node:assert/strict";
import path from "node:path";

import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that only generated utility hosts share a process across manifests.
 *
 * Compiler selection can stay stable when one owner needs another transform
 * policy. The new policy and semantic config must still reach that request.
 *
 * 1. Prepare two generated commands with different owners and snapshots.
 * 2. Check the stable key and the distinct per-request inputs.
 * 3. Change a process input and compare ordinary executable identities.
 *
 * @evidence contracts/testing.md#behavioral-verification Preparation exposes the exact process key and environments consumed by dispatch. Both caller manifests remain intact in argv.
 * @evidence contracts/testing.md#independent-expectations Authored policy names and config paths identify each request. The ordinary host needs its original environment.
 * @evidence contracts/testing.md#distinguishing-cases Generated and ordinary hosts differ in manifest handling. Working directory and a non-request variable remain process inputs.
 * @evidence contracts/testing.md#execution-ownership The compiler unit runner owns a small file for executable identity. Preparation launches no host and builds no native artifact.
 */
export function test_resident_transform_identity_separates_process_and_project_inputs(): void {
  const binary = path.join(
    TestProject.createProject({ "host.cjs": "export {};" }),
    "host.cjs",
  );
  const prepare = (
    owner: string,
    linkedProjects = true,
    cwd = process.cwd(),
    mode = "test",
  ) => {
    const manifest = JSON.stringify([{ name: owner }]);
    const call = {
      binary,
      cwd,
      linkedProjects,
      args: ["--plugins-json=" + manifest],
      env: {
        MODE: mode,
        TTSC_LINKED_PLUGINS_JSON: manifest,
        TTSC_SEMANTIC_CONFIG_PATH: path.resolve(owner + ".json"),
        TTSC_COMPILATION_SNAPSHOT: owner,
      },
    };
    const prepared = ResidentTransformServeHosts.prepare(call);
    assert.ok(prepared);
    assert.deepEqual(call.args, ["--plugins-json=" + manifest]);
    assert.equal(call.env.TTSC_LINKED_PLUGINS_JSON, manifest);
    assert.equal(prepared.environment.TTSC_COMPILATION_SNAPSHOT, owner);
    assert.equal(
      prepared.env.TTSC_LINKED_PLUGINS_JSON,
      linkedProjects ? undefined : manifest,
    );
    if (linkedProjects) {
      assert.equal(
        prepared.environment.TTSC_SEMANTIC_CONFIG_PATH,
        path.resolve(owner + ".json"),
      );
      assert.ok(
        !Object.hasOwn(prepared.environment, "TTSC_LINKED_PLUGINS_JSON"),
      );
    }
    return prepared.key;
  };
  const a = prepare("a");
  assert.equal(a, prepare("b"));
  assert.notEqual(a, prepare("a", true, path.resolve("other")));
  assert.notEqual(a, prepare("a", true, process.cwd(), "production"));
  assert.notEqual(prepare("a", false), prepare("b", false));

  // Windows hands a child these variables of its parent when the environment
  // omits them, and compares names without case. No other system does either.
  const spawner = { APPDATA: "x", PATH: "parent", SYSTEMROOT: "C:\\Windows" };
  const on = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv) =>
    ResidentTransformServeHosts.prepare(
      { args: [], binary, cwd: process.cwd(), env },
      platform,
      spawner,
    )!;
  assert.deepEqual(on("linux", { MODE: "a" }).env, { MODE: "a" });
  const windows = on("win32", { MODE: "a", SYSTEMROOT: "D:\\Other" }).env;
  assert.equal(windows.PATH, "parent");
  assert.equal(windows.SYSTEMROOT, "D:\\Other");
  assert.equal(windows.APPDATA, undefined);
  const ledger = new TestFailureLedger();
  for (const [platform, same] of [
    ["win32", true],
    ["linux", false],
    ["darwin", false],
  ] as const)
    ledger.row(platform, () =>
      assert.equal(
        on(platform, { PATH: "p", mode: "a" }).key ===
          on(platform, { PATH: "p", MODE: "a" }).key,
        same,
      ),
    );
  ledger.throwIfFailed("the letter case of a variable's name");
}
