import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Verifies the built WASM reports the release identity of the current build.
 *
 * 1. Boot the already built base artifact with its staged Go runtime bridge.
 * 2. Read the actual version API and compare each field to the build inputs.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual shipped boot entry calls ttscReady and the real linked version method returns the metadata serialized by the joined Node child.
 * @evidence contracts/testing.md#independent-expectations Package manifest, current Git revision and commit date independently identify the candidate. Go's base browser ABI uses js/wasm.
 * @evidence contracts/testing.md#distinguishing-cases Missing readiness, missing staged artifacts, a stale candidate, missing linker stamps and wrong platform fail separately from the input-level linker argument unit.
 * @evidence contracts/testing.md#execution-ownership The utility boundary registers this case separately on a lane with a prepared @ttsc/wasm build. One actual Node process loads the companion runtime and Go WASM.
 * @evidence contracts/e2e.md#necessary-boundary Linker arguments alone cannot establish that the actual published build tree carries a runnable artifact with the intended metadata.
 * @evidence contracts/e2e.md#shared-execution The normal workspace build supplies the existing artifact and shim. This case does not install a consumer or request a new compilation.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Build files are read-only inputs. The child owns the Go global API for one boot and exits after reading it. The parent bounds the attempt and joins the direct child.
 * @evidence contracts/e2e.md#preserved-coverage The direct test_wasm_release_build_arguments_match_metadata owns stable and exact linker input assertions. This scene adds the corresponding actual artifact result.
 */
export function case_wasm_build_stamps_release_metadata(): void {
  const workspace = new URL("../../../../../", import.meta.url);
  const root = new URL("packages/wasm/", workspace);
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd: workspace, encoding: "utf8" }).trim();
  const stdout = execFileSync(
    process.execPath,
    [
      "--eval",
      `const fs = require("node:fs");
       const [shim, artifact] = process.argv.slice(1);
       require(shim);
       globalThis.ttscReady = () => queueMicrotask(() => {
         fs.writeSync(1, JSON.stringify(globalThis.ttsc.version()));
         process.exit(0);
       });
       const go = new globalThis.Go();
       WebAssembly.instantiate(fs.readFileSync(artifact), go.importObject)
         .then(({ instance }) => go.run(instance))
         .catch(error => { console.error(error); process.exit(1); });`,
      fileURLToPath(new URL("dist/wasm_exec.js", root)),
      fileURLToPath(new URL("dist/ttsc.wasm", root)),
    ],
    { encoding: "utf8", timeout: 60_000, windowsHide: true },
  );
  const identity = JSON.parse(stdout);
  const manifest = JSON.parse(
    fs.readFileSync(new URL("package.json", root), "utf8"),
  );
  assert.equal(identity.version, manifest.version);
  assert.match(identity.commit, /^[a-f0-9]{12,64}$/);
  assert.ok(
    git("rev-parse", "HEAD").startsWith(identity.commit),
    identity.commit,
  );
  assert.equal(identity.date, git("show", "-s", "--format=%cI", "HEAD"));
  assert.equal(identity.goos, "js");
  assert.equal(identity.goarch, "wasm");
}
