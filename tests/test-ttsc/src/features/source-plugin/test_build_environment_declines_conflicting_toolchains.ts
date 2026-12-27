import assert from "node:assert/strict";
import path from "node:path";

import { PluginBuildEnvironmentReadings } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentReadings";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies that conflicting Go answers cannot displace a reusable environment.
 * A refused launcher can never supply a cache hit (#3280).
 *
 * 1. Cache a stable local reading.
 * 2. Ask for 64 new environments whose delegated versions disagree.
 * 3. Require the local reading to survive without probes for the refusals.
 *
 * @evidence contracts/testing.md#behavioral-verification The synchronous reader observes installed tool files and asks the authored launcher twice for each delegated selection.
 * @evidence contracts/testing.md#independent-expectations Two different selected versions prove no reusable reading. Filling all 64 slots would evict the local one.
 * @evidence contracts/testing.md#distinguishing-cases Each conflicting reading answers the current request, misses on lookup and consumes no probe or cache slot. The asynchronous worker case covers a missing selection.
 * @evidence contracts/testing.md#execution-ownership One synchronous unit owns two SDK directories and supplies Go answers and clock references in process.
 */
export function test_build_environment_declines_conflicting_toolchains(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-conflict-"));
  const go = new AuthoredGoTool(path.join(root, "launcher"));
  const other = path.join(root, "delegated");
  AuthoredGoTool.install(other);
  const env = { GOENV: "off", TTSC_GO_BINARY: go.binary };
  const stable = { cwd: () => root, env: { ...env, GOTOOLCHAIN: "local" } };
  let probes = 0;
  const clock = () => {
    ++probes;
    return new Map<bigint, bigint>();
  };
  const { read, cached } = PluginBuildEnvironmentReadings;
  const local = go.run(() => read(root, false, undefined, stable, clock));
  assert.equal(cached(root, stable), local);
  const before = probes;
  let answers = 0;
  go.reply = () => ({
    stdout: JSON.stringify({
      GOENV: "off",
      GOROOT: other,
      GOVERSION: ++answers % 2 === 1 ? "go1.28.1" : "go1.28.2",
    }),
  });
  for (let i = 0; i < 64; ++i) {
    const owner = {
      cwd: stable.cwd,
      env: { ...env, GOTOOLCHAIN: "auto", GOFLAGS: `-tags=variant${i}` },
    };
    const result = go.run(() => read(root, false, undefined, owner, clock));
    assert.equal(answers, 2 * (i + 1));
    assert.notEqual(result, local);
    assert.equal(cached(root, owner), undefined);
  }
  assert.equal(
    cached(root, stable),
    local,
    "conflicting toolchains displaced a reusable environment",
  );
  assert.equal(probes, before, "conflicting dispatch requested a clock probe");
}
