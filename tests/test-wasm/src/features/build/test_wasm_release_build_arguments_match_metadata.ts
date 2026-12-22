import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";

/**
 * Verifies the WASM build links the package version and the current commit.
 *
 * 1. Read a stamp whose git answers are authored, and one without git.
 * 2. Require one linker assignment for each host field.
 *
 * @evidence contracts/testing.md#behavioral-verification The builder's own buildStamp and createBuildArguments run with authored git answers; the exact stamp, the queries and the complete linker flags are compared.
 * @evidence contracts/testing.md#independent-expectations The manifest bytes supply the version, the test authors commit and date, and the documented host package with its three fields supplies the linker keys.
 * @evidence contracts/testing.md#distinguishing-cases A missing, duplicate or misaddressed assignment changes the flag list. The commit date must come from HEAD, so a build-time date fails; a tarball without git gives the unknown markers.
 * @evidence contracts/testing.md#execution-ownership This discoverable test-wasm entry calls the production CommonJS build adapter and starts no process. case_wasm_build_stamps_release_metadata reads the real metadata from the linked artifact.
 */
export function test_wasm_release_build_arguments_match_metadata(): void {
  const build = createRequire(import.meta.url)(
    "../../../../../packages/wasm/build/build-wasm.cjs",
  ) as {
    buildStamp: (fact: (args: string[]) => string | undefined) => IStamp;
    createBuildArguments: (stamp: IStamp) => string[];
  };
  const { version } = JSON.parse(
    fs.readFileSync(
      new URL("../../../../../packages/wasm/package.json", import.meta.url),
      "utf8",
    ),
  );
  assert.notEqual(version, undefined);

  const queries: string[] = [];
  const stamp = build.buildStamp((args) => {
    queries.push(args.join(" "));
    return args[0] === "rev-parse"
      ? "0123456789ab"
      : "2026-01-02T03:04:05+09:00";
  });
  assert.deepEqual(queries, [
    "rev-parse --short=12 HEAD",
    "show -s --format=%cI HEAD",
  ]);
  assert.deepEqual(stamp, {
    version,
    commit: "0123456789ab",
    date: "2026-01-02T03:04:05+09:00",
  });
  assert.deepEqual(
    build.buildStamp(() => undefined),
    { version, commit: "unknown", date: "unknown" },
  );

  const args = build.createBuildArguments(stamp);
  const host = "github.com/samchon/ttsc/packages/wasm/host.";
  assert.equal(
    args[args.indexOf("-ldflags") + 1],
    `-s -w -X ${host}version=${version} -X ${host}commit=${stamp.commit} -X ${host}date=${stamp.date}`,
  );
}

interface IStamp {
  version: string;
  commit: string;
  date: string;
}
