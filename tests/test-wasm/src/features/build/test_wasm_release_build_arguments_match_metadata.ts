import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";

/**
 * Verifies the WASM build inputs identify the package and current commit.
 *
 * 1. Obtain the package version and checkout identity independently.
 * 2. Require one linker assignment per host field and a stable second stamp.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual builder reads package and Git metadata and composes its real Go arguments. This unit checks exact values and repeated stamp reads without calling the build command.
 * @evidence contracts/testing.md#independent-expectations The manifest bytes and Git repository supply the expected version, full revision and commit date. The documented WASM host package and three required fields are literal expected linker keys.
 * @evidence contracts/testing.md#distinguishing-cases A missing, duplicate, stale or misaddressed assignment fails independently of the populated metadata values. Reading twice at an unchanged HEAD detects a time-of-build date.
 * @evidence contracts/testing.md#execution-ownership This discoverable test-wasm entry calls the production CommonJS build adapter. Git supplies read-only metadata. No Go compiler, installed package or WASM host is started. The utility WASM boundary exercises the already linked artifact.
 */
export function test_wasm_release_build_arguments_match_metadata(): void {
  const manifest = new URL(
    "../../../../../packages/wasm/package.json",
    import.meta.url,
  );
  const cwd = new URL("../../../../../", import.meta.url);
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const build = createRequire(import.meta.url)(
    "../../../../../packages/wasm/build/build-wasm.cjs",
  ) as {
    buildArguments: string[];
    buildStamp: () => { version: string; commit: string; date: string };
  };
  const stamp = build.buildStamp();
  assert.equal(
    stamp.version,
    JSON.parse(fs.readFileSync(manifest, "utf8")).version,
  );
  assert.notEqual(stamp.version, "0.0.0-dev");
  assert.match(stamp.commit, /^[a-f0-9]{12,64}$/);
  assert.ok(git("rev-parse", "HEAD").startsWith(stamp.commit));
  assert.equal(stamp.date, git("show", "-s", "--format=%cI", "HEAD"));
  assert.notEqual(stamp.date, "unknown");

  const linkerIndex = build.buildArguments.indexOf("-ldflags");
  assert.ok(linkerIndex >= 0);
  const flags = build.buildArguments[linkerIndex + 1]!.split(" ");
  const host = "github.com/samchon/ttsc/packages/wasm/host.";
  const assignments = flags.filter((flag) => flag.startsWith(host));
  assert.deepEqual(assignments.toSorted(), [
    `${host}commit=${stamp.commit}`,
    `${host}date=${stamp.date}`,
    `${host}version=${stamp.version}`,
  ]);
  for (const assignment of assignments)
    assert.equal(flags[flags.indexOf(assignment) - 1], "-X");
  assert.deepEqual(build.buildStamp(), stamp);
}
