import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a second request leaves a producer free to finish its park.
 *
 * Taking a park request releases admission before the outputs move (#3520).
 *
 * 1. Take a real park request and write only its job.
 * 2. Build, adopt or publish a different output of the same variant, or publish
 *    one in place of a damaged park. Require the job to be the same file with
 *    the same bytes.
 * 3. Complete the interrupted move and reuse its output without building.
 *
 * @evidence contracts/testing.md#behavioral-verification The cache issues the plans and serves the later requests. The fixture separates the two writes of a fresh park.
 * @evidence contracts/testing.md#independent-expectations The incomplete job has no outputs to consume. Its original directory must still accept the producer's rename.
 * @evidence contracts/testing.md#distinguishing-cases A fresh success, a deferred adoption and an inline publication all prune older parks, and a damaged one goes with them. The admission retry unit covers arrival before a build starts.
 * @evidence contracts/testing.md#execution-ownership The discovered unit orders private filesystem operations in one process without a host or timer.
 */
export function test_runtimebuildcache_preserves_unfinished_parks(): void {
  const ledger = new TestFailureLedger();
  const damaged = "publish over a damaged park";
  for (const mode of ["build", "adopt", "publish", damaged])
    ledger.row(mode, () => {
      const root = TestProject.tmpdir("ttsx-parking-");
      const directory = path.join(root, "store");
      const builds: string[] = [];
      let sequence = 0;
      const run = (text: string, inline = false) => {
        const emitDir = path.join(root, String(++sequence));
        const output = path.join(emitDir, "main.js");
        fs.mkdirSync(emitDir);
        let pending: RuntimeBuildCache.Publication | undefined;
        RuntimeBuildCache.run({
          directory,
          emitDir,
          identity: () => "shared",
          admit: () => true,
          replay: (result) => (result.stdout === text ? undefined : "main.ts"),
          recordParked: (result) => result,
          defer: inline ? undefined : (job) => (pending = job),
          build: () => {
            builds.push(text);
            fs.writeFileSync(output, text, { flag: "wx" });
            return {
              status: 0,
              stdout: text,
              stderr: "",
              diagnostics: [],
              compilerObservations: {},
              emittedSources: { [output]: [path.join(root, "main.ts")] },
            };
          },
        });
        assert.equal(fs.readFileSync(output, "utf8"), text);
        return pending;
      };
      const plan = (text: string) => {
        const request = run(text)?.request();
        assert.ok(request?.job);
        return { text, request };
      };
      let first = plan("one");
      let next = "new";
      if (mode !== "build") {
        let second = plan("two");
        // Make the complete park sort first even on a shared clock tick.
        if (first.request.parked > second.request.parked)
          [first, second] = [second, first];
        assert.ok(RuntimeBuildCache.park(second.request));
        next = second.text;
        if (mode === damaged)
          fs.unlinkSync(path.join(second.request.parked, "outputs", "main.js"));
      }
      const { parked, job, outputs } = first.request;
      fs.mkdirSync(parked, { recursive: true });
      fs.writeFileSync(path.join(parked, "job.json"), JSON.stringify(job));
      const unfinished = () => {
        assert.ok(fs.existsSync(parked), "retired an unfinished park");
        const native = (file: string) => {
          const { dev, ino } = fs.lstatSync(file, { bigint: true });
          return { dev, ino };
        };
        return {
          directory: native(parked),
          job: native(path.join(parked, "job.json")),
          names: fs.readdirSync(parked),
          text: fs.readFileSync(path.join(parked, "job.json"), "utf8"),
        };
      };
      const before = unfinished();
      run(next, mode === "publish" || mode === damaged)?.abandon();
      assert.deepEqual(unfinished(), before);
      const expected = ["one", mode === "build" ? "new" : "two"];
      if (mode === damaged) {
        expected.push(next);
        run(next, true);
        assert.deepEqual(
          fs.readdirSync(path.dirname(parked)),
          [path.basename(parked)],
          "only the unfinished park is left",
        );
      }
      assert.deepEqual(builds, expected);
      fs.renameSync(outputs, path.join(parked, "outputs"));
      run(first.text)?.abandon();
      assert.deepEqual(builds, expected);
    });
  ledger.throwIfFailed("unfinished parks");
}
