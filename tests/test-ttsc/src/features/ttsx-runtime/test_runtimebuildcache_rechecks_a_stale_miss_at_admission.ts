import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a rejected record cannot hide a finished peer build (#3470).
 *
 * 1. Store an old build. In two cases damage another variant's registration.
 * 2. Publish a replacement after the reader refuses the old input and before
 *    it takes admission. Include a park whose job arrived before its outputs.
 * 3. Check the bytes and the producers. A refused replacement still needs a
 *    build. An unchanged miss needs only one proof of the old input.
 *
 * @evidence contracts/testing.md#behavioral-verification The decision callback orders two real store requests at the stale lookup. One row completes the last rename of a parked build there.
 * @evidence contracts/testing.md#independent-expectations Each producer writes its own name. The reader accepts only the peer's current version, so the expected bytes and build counts follow from the inputs.
 * @evidence contracts/testing.md#distinguishing-cases Replacing a record, adding or completing a park, and adding or repairing a registration expose distinct publication paths. Unchanged damage and a stale peer exercise refusal.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary directories. Synchronous in-process producers exercise admission without starting a host or waiting for a timer.
 */
export function test_runtimebuildcache_rechecks_a_stale_miss_at_admission(): void {
  for (const mode of [
    "record",
    "park",
    "finishing",
    "new-set",
    "repaired-set",
    "unchanged",
    "refused",
  ]) {
    const root = TestProject.tmpdir("ttsx-stale-publication-");
    const directory = path.join(root, "store");
    const builds: string[] = [];
    const parked = mode === "park" || mode === "finishing";
    const registered = mode === "new-set" || mode === "repaired-set";
    let stale = 0;
    let published = false;
    let finish: (() => void) | undefined;
    const run = (role: "old" | "other" | "producer" | "reader"): string => {
      const emitDir = path.join(root, role);
      const output = path.join(emitDir, "main.js");
      fs.mkdirSync(emitDir);
      let pending: RuntimeBuildCache.Publication | undefined;
      RuntimeBuildCache.run({
        directory,
        emitDir,
        identity: () => "shared",
        environmentValue: () => (role === "other" ? "off" : "on"),
        admit: () => true,
        replay: (result) => {
          if (result.stdout === role) return undefined;
          if (role === "reader") {
            if (result.stdout === "old") stale++;
            if (result.stdout === "producer" && mode !== "refused")
              return undefined;
          }
          return "main.ts";
        },
        defer:
          parked && (role === "reader" || role === "producer")
            ? (job) => (pending = job)
            : undefined,
        recordParked: (result) => result,
        onDecision: ({ reason }) => {
          if (role !== "reader" || published || reason !== "input-proof-failed")
            return;
          published = true;
          if (finish) finish();
          else if (mode !== "unchanged") run("producer");
        },
        build: () => {
          builds.push(role);
          fs.writeFileSync(output, role, { flag: "wx" });
          return {
            status: 0,
            stdout: role,
            stderr: "",
            diagnostics: [],
            compilerObservations: {},
            emittedSources: { [output]: [path.join(root, "main.ts")] },
            environmentInputs:
              role === "other"
                ? { MODE: "off" }
                : registered && role === "producer"
                  ? { MODE: "on" }
                  : undefined,
          };
        },
      });
      const text = fs.readFileSync(output, "utf8");
      if (role === "producer") pending?.park();
      else pending?.abandon();
      return text;
    };

    run("old");
    const folder = (suffix: string): string =>
      path.join(
        directory,
        fs.readdirSync(directory).find((name) => name.endsWith(suffix))!,
      );
    if (mode === "repaired-set" || mode === "unchanged") {
      run("other");
      const sets = folder(".environment");
      fs.writeFileSync(path.join(sets, fs.readdirSync(sets)[0]!), "{");
    }
    builds.length = 0;
    if (mode === "finishing") {
      run("producer");
      const parks = folder(".pending");
      const outputs = path.join(parks, fs.readdirSync(parks)[0]!, "outputs");
      const held = path.join(root, "before-move");
      fs.renameSync(outputs, held);
      finish = () => fs.renameSync(held, outputs);
    }
    const answer = run("reader");
    assert.equal(published, true, mode);
    assert.equal(stale, 1, mode);
    if (mode === "unchanged" || mode === "refused") {
      assert.deepEqual(
        builds,
        mode === "unchanged" ? ["reader"] : ["producer", "reader"],
      );
      assert.equal(answer, "reader");
    } else {
      assert.deepEqual(
        builds,
        ["producer"],
        "reader compiled over the replacement",
      );
      assert.equal(answer, "producer", mode);
    }
  }
}
