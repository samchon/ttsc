import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies rejected provenance leaves a clean run for the producer (#3258).
 *
 * 1. Publish dot and parent components in a nested output's path.
 * 2. Check rejection of two spellings of one output on Windows.
 * 3. Reject a missing output and a refusal outside the run before delivery.
 * 4. Reuse a build with a refusal for an unwritten map. Count key scans.
 *
 * @evidence contracts/testing.md#behavioral-verification The store publishes and restores real bytes. The producer checks its destination before writing and a forwarding view counts key scans on the next hit.
 * @evidence contracts/testing.md#independent-expectations Only main.js has archived bytes. A claim that main.js.map was emitted cannot hold, but a diagnostic may name it. Checking membership and relocating need one pass over the provenance keys.
 * @evidence contracts/testing.md#distinguishing-cases Dots inside and outside the root prefix must fail before bundle installation or directory creation. Windows accepts alternate separators for one key but cannot collapse two keys. A valid replacement serves both ways without another build.
 * @evidence contracts/testing.md#execution-ownership The named unit owns the temporary tree and releases the bundle reader. No compiler or program starts.
 */
export function test_runtimebuildcache_validates_provenance_before_delivery(): void {
  for (const bundle of [true, false]) {
    const root = TestProject.tmpdir("ttsx-provenance-");
    const source = path.join(root, "main.ts");
    const decisions: string[] = [];
    let scans = 0;
    let builds = 0;
    const run = (name: string) => {
      const emitDir = path.join(root, name);
      const output = path.join(emitDir, "lib", "main.js");
      fs.mkdirSync(emitDir);
      const result = RuntimeBuildCache.run({
        directory: path.join(root, "store"),
        emitDir,
        bundle,
        identity: () => "request",
        onDecision: ({ outcome, reason }) => decisions.push(reason ?? outcome),
        admit: (record, previous) => {
          if (previous !== emitDir)
            record.emittedSources = new Proxy(record.emittedSources!, {
              ownKeys: (entries) => {
                scans++;
                return Reflect.ownKeys(entries);
              },
            });
          return true;
        },
        replay: () => undefined,
        build: () => {
          assert.deepEqual(
            fs.readdirSync(emitDir),
            [],
            "rejected provenance reached the run",
          );
          builds++;
          fs.mkdirSync(path.dirname(output));
          fs.writeFileSync(output, name);
          const slash = output.replaceAll(path.sep, "/");
          const entry = (base: string) =>
            [base, "lib", "main.js"].join(path.sep);
          const emittedSources: Record<string, string[]> = {};
          if (name === "dot")
            emittedSources[entry(emitDir + path.sep + ".")] = [source];
          else if (name === "parent") {
            const base = [root, "other", "..", name].join(path.sep);
            emittedSources[entry(base)] = [source];
          } else {
            if (name === "aliases") emittedSources[output] = [source];
            emittedSources[slash] = [source];
          }
          if (name === "missing") emittedSources[output + ".map"] = [source];
          let emittedSourceProofFailures: Record<string, string> | undefined;
          if (name === "outside")
            emittedSourceProofFailures = { [path.join(root, "a")]: "outside" };
          if (name === "replacement")
            emittedSourceProofFailures = { [output + ".map"]: "no source" };
          return {
            status: 0,
            stdout: "",
            stderr: "",
            diagnostics: [],
            emittedSources,
            emittedSourceProofFailures,
            compilerObservations: {},
          };
        },
      });
      return { emitDir, output, result };
    };
    try {
      run("dot");
      assert.deepEqual(decisions.splice(0), ["document-missing", "recorded"]);
      const requests = ["parent", "missing", "outside"];
      if (path.sep === "\\") requests.push("aliases");
      requests.push("replacement");
      for (const name of requests) {
        run(name);
        assert.deepEqual(decisions.splice(0), [
          "document-validation-failed",
          "recorded",
        ]);
      }
      scans = 0;
      const { emitDir, output, result } = run("hit");
      assert.deepEqual(decisions, ["reused"]);
      assert.equal(builds, requests.length + 1);
      assert.equal(scans, 1);
      assert.deepEqual(result.emittedSources, { [output]: [source] });
      assert.deepEqual(result.emittedSourceProofFailures, {
        [output + ".map"]: "no source",
      });
      assert.equal(result.bundledOutputs, bundle ? true : undefined);
      const text = bundle
        ? RuntimeEmitBundle.shared(emitDir)!.read(output)
        : fs.readFileSync(output, "utf8");
      assert.equal(text, "replacement");
    } finally {
      RuntimeEmitBundle.release();
    }
  }
}
