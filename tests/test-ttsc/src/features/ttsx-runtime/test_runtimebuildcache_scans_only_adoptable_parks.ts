import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { systemRuntimeRunCanChange } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";
import { TestProject } from "../../../../utils/src/TestProject";
import { environmentDigest } from "../../../../utils/src/internal/environmentDigest";

/**
 * Verifies managed adoption walks a parked tree only to move it (#3552).
 *
 * 1. Park a dependency with a nested output under a known variant.
 * 2. Count visits to the nested directory during valid and stale requests.
 * 3. Change the output or revoke ownership at replay and refuse an inline read.
 *
 * @evidence contracts/testing.md#behavioral-verification The cache writes a receipt, parks a real generation and serves a second run. Its native directory guard counts visits.
 * @evidence contracts/testing.md#independent-expectations A wrong variant or stale input needs no output check. A valid adoption needs one. Distinct producer bytes identify each result.
 * @evidence contracts/testing.md#distinguishing-cases Replay changes the file size or denies the directory before the move. Inline publication must check ownership even without a move.
 * @evidence contracts/testing.md#execution-ownership This unit supplies build and replay callbacks in process over separate temporary stores.
 */
export function test_runtimebuildcache_scans_only_adoptable_parks(): void {
  const visits: number[] = [];
  for (const mode of [
    "variant",
    "stale",
    "valid",
    "changed",
    "revoked",
    "inline",
  ]) {
    const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-park-"));
    const directory = path.join(root, "runtime-builds");
    const source = path.join(root, "main.ts");
    let nested = "";
    let allowed = mode !== "inline";
    let count = 0;
    let builds = 0;
    let recordings = 0;
    const canChange = (folder: string) => {
      if (folder === nested) {
        count++;
        if (!allowed) return false;
      }
      return systemRuntimeRunCanChange(folder, root, []);
    };
    const request = (run: string) => {
      const runDir = path.join(root, "project", run);
      const emitDir = path.join(
        runDir,
        "deps",
        "a".repeat(16),
        "gen-" + "b".repeat(32),
      );
      const output = path.join(emitDir, "deep", "main.js");
      fs.mkdirSync(emitDir, { recursive: true });
      RuntimeBuildCache.run({
        directory,
        runDir,
        emitDir,
        canChange,
        parkIn: run === "second" && mode === "inline" ? undefined : runDir,
        identity: () => "project",
        environmentValue: () => "on",
        admit: () => true,
        recordParked: (result) => {
          recordings++;
          return result;
        },
        replay: () => {
          if (mode === "revoked") allowed = false;
          if (mode === "changed")
            fs.writeFileSync(path.join(nested, "main.js"), "changed bytes");
          return mode === "stale" ? source : undefined;
        },
        build: () => {
          fs.mkdirSync(path.dirname(output));
          fs.writeFileSync(output, `producer ${++builds}`);
          return {
            status: 0,
            stdout: "",
            stderr: "",
            diagnostics: [],
            compilerObservations: {},
            environmentInputs: { MODE: "on" },
            emittedSources: { [output]: [source] },
          };
        },
      });
      return fs.readFileSync(output, "utf8");
    };
    assert.equal(request("first"), "producer 1");
    RuntimeBuildCache.parkRequested(
      path.join(root, "project", "first"),
      directory,
      canChange,
    );
    const pending = path.join(
      directory,
      fs.readdirSync(directory).find((name) => name.endsWith(".pending"))!,
    );
    const parked = path.join(pending, fs.readdirSync(pending)[0]!);
    nested = path.join(parked, "outputs", "deep");
    if (mode === "variant") {
      const file = path.join(parked, "job.json");
      const job = JSON.parse(fs.readFileSync(file, "utf8"));
      delete job.checksum;
      job.result.environmentInputs.MODE = environmentDigest("off");
      job.checksum = crypto
        .createHash("sha256")
        .update(JSON.stringify(job))
        .digest("hex");
      fs.writeFileSync(file, JSON.stringify(job));
    }
    assert.equal(
      request("second"),
      mode === "valid" ? "producer 1" : "producer 2",
      mode,
    );
    assert.equal(recordings, mode === "variant" || mode === "inline" ? 0 : 1);
    assert.equal(fs.existsSync(nested), mode !== "valid", mode);
    visits.push(count);
  }
  assert.deepEqual(
    visits,
    [0, 0, 1, 1, 1, 1],
    "managed park scans must follow variant and input checks",
  );
}
