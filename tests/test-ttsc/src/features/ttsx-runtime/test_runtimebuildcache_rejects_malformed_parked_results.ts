import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies malformed parked results cannot block a usable record or a fresh
 * build. A null result once reached producer policy outside recovery (#3327).
 *
 * 1. Park a build with and without an older record for the same request.
 * 2. Damage one field and refresh the checksum so only the field can refuse it.
 * 3. Request the old input through inline and deferred publication.
 * 4. Require the stored bytes or one fresh build with no malformed seed.
 *
 * @evidence contracts/testing.md#behavioral-verification Real publication and parking create the candidates. Served bytes, build counts and policy calls distinguish fallback from adopting a corrupt job.
 * @evidence contracts/testing.md#independent-expectations The input and producer sequence determine the expected bytes. Only an existing record can serve the earlier producer's text.
 * @evidence contracts/testing.md#distinguishing-cases Required fields, recording state, a rejected check with outputs and a throwing admission policy exercise both publication modes with and without a usable record.
 * @evidence contracts/testing.md#execution-ownership The unit owns one temporary tree and calls the store in process.
 */
export function test_runtimebuildcache_rejects_malformed_parked_results(): void {
  const root = TestProject.tmpdir("ttsx-parked-results-");
  let sequence = 0;
  for (const deferred of [false, true])
    for (const stored of [false, true])
      for (const damage of [
        "null",
        "status",
        "diagnostics",
        "stdout",
        "stderr",
        "recorded",
        "verdict",
        "policy",
      ]) {
        const directory = path.join(root, `store-${++sequence}`);
        let builds = 0;
        let invalidCalls = 0;
        const request = (input: string, defer: boolean): string => {
          const emitDir = path.join(root, `run-${++sequence}`);
          const output = path.join(emitDir, "main.js");
          fs.mkdirSync(emitDir);
          let publication: RuntimeBuildCache.Publication | undefined;
          RuntimeBuildCache.run({
            directory,
            emitDir,
            incremental: true,
            identity: () => "request",
            storable: (result) => {
              if (input === "old" && result?.stdout !== "old") {
                invalidCalls++;
                if (damage === "policy") throw new Error("unreadable policy");
              }
              return result.status === 0;
            },
            admit: () => true,
            replay: (result) =>
              result.stdout === input ? undefined : "main.ts",
            recordParked: (result) => result,
            defer: defer ? (pending) => (publication = pending) : undefined,
            build: (incremental) => {
              if (input === "old")
                assert.equal(incremental!.seedEmit!(), undefined);
              fs.writeFileSync(output, `${input} ${++builds}`, { flag: "wx" });
              fs.writeFileSync(path.join(emitDir, ".ttsc.tsbuildinfo"), "{}");
              return {
                status: 0,
                diagnostics: [],
                stdout: input,
                stderr: "",
                emittedSources: { [output]: [path.join(root, "main.ts")] },
                compilerObservations: {},
              };
            },
          });
          const text = fs.readFileSync(output, "utf8");
          if (input === "new") publication!.park();
          else publication?.abandon();
          return text;
        };
        if (stored) assert.equal(request("old", false), "old 1");
        request("new", true);
        const pending = path.join(
          directory,
          fs.readdirSync(directory).find((name) => name.endsWith(".pending"))!,
        );
        const file = path.join(
          pending,
          fs.readdirSync(pending)[0]!,
          "job.json",
        );
        const job = JSON.parse(fs.readFileSync(file, "utf8"));
        if (damage === "null") job.result = null;
        else if (damage === "recorded") job.recorded = "yes";
        else if (damage === "verdict")
          Object.assign(job.result, { checkFailed: true, status: 1 });
        else if (damage !== "policy") delete job.result[damage];
        delete job.checksum;
        job.checksum = crypto
          .createHash("sha256")
          .update(JSON.stringify(job))
          .digest("hex");
        fs.writeFileSync(file, JSON.stringify(job));

        assert.equal(
          request("old", deferred),
          stored ? "old 1" : "old 2",
          damage,
        );
        assert.equal(builds, 2, damage);
        assert.equal(invalidCalls, damage === "policy" ? 1 : 0, damage);
      }
}
