import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { environmentDigest } from "../../../../utils/src/internal/environmentDigest";
import { filesHolding } from "../../../../utils/src/internal/filesHolding";

/**
 * Verifies no file of a runtime build holds the value of a variable, while each
 * value still selects its own build.
 *
 * A lint config can read a token, and CI uploads cache folders. The store kept
 * each recorded value, and the text that names a request lists more of them
 * (samchon/ttsc#3916).
 *
 * 1. Build with a token in a recorded variable and in the request, and hand the
 *    build over inline, through its launcher and through a worker.
 * 2. After each step search every file of the store and of the run for the token,
 *    and for its digest.
 * 3. Request the build again and require it with the values themselves.
 * 4. Set the unset variable to an empty text, unset it, and change the token.
 *
 * @evidence contracts/testing.md#behavioral-verification The production cache publishes, parks and serves real folders, and the test reads the bytes of every file it left.
 * @evidence contracts/testing.md#independent-expectations The token is a literal that only the environment and the request contain. `environmentDigest` spells the stored form without product code, and the producer counts its builds.
 * @evidence contracts/testing.md#distinguishing-cases The three ways write a record, a job, a park request and a completion proof. The digest has to be found where the token is not, so a store that dropped the variable fails too. An unset variable and an empty one build apart.
 * @evidence contracts/testing.md#execution-ownership A unit over private folders that starts no process.
 */
export async function test_runtimebuildcache_keeps_no_value_of_a_variable_on_disk(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-values-"));
  const token = "token-of-a-user-5f1c";
  const ledger = new TestFailureLedger();
  let sequence = 0;
  for (const mode of ["inline", "launcher", "worker"] as const)
    await ledger.rowAsync(mode, async () => {
      const home = path.join(root, mode);
      const directory = path.join(home, "runtime-builds");
      const canChange = () => true;
      const admitted: unknown[] = [];
      let builds = 0;
      const searchFiles = (step: string): void => {
        assert.deepEqual(filesHolding(home, token), [], step);
        assert.notDeepEqual(
          filesHolding(home, environmentDigest(token)),
          [],
          `${step}: a file proves the variable`,
        );
      };
      const request = async (values: Record<string, string>) => {
        const generation = (++sequence).toString(16).padStart(32, "0");
        const runDir = path.join(home, "project", generation);
        const emitDir =
          mode === "worker"
            ? path.join(runDir, "deps", "a".repeat(16), `gen-${generation}`)
            : path.join(runDir, "fs", "emit");
        const output = path.join(emitDir, "main.js");
        fs.mkdirSync(emitDir, { recursive: true });
        const reads = { TOKEN: values.TOKEN!, UNSET: values.UNSET ?? null };
        let publication: RuntimeBuildCache.Publication | undefined;
        const result = RuntimeBuildCache.run({
          directory,
          canChange,
          runDir,
          emitDir,
          parkIn: mode === "worker" ? runDir : undefined,
          defer:
            mode === "inline"
              ? undefined
              : (pending) => (publication = pending),
          identity: () =>
            JSON.stringify([["NODE_OPTIONS", `--require ${token}`]]),
          environmentValue: (name) => values[name],
          admit: (stored) => {
            admitted.push(stored.environmentInputs);
            return true;
          },
          replay: () => undefined,
          recordParked: (parked) => parked,
          build: () => {
            fs.writeFileSync(output, `build ${++builds}`);
            return {
              status: 0,
              stdout: "",
              stderr: "",
              diagnostics: [],
              compilerObservations: {},
              environmentInputs: reads,
              emittedSources: { [output]: [path.join(root, "main.ts")] },
            };
          },
        });
        assert.deepEqual(result.environmentInputs, reads);
        assert.deepEqual(admitted.splice(0).at(-1) ?? reads, reads);
        const text = fs.readFileSync(output, "utf8");
        if (mode === "launcher") publication!.park();
        else
          while (publication !== undefined) {
            const step = publication.step();
            if (step === true) break;
            if (step !== false) await step;
          }
        if (mode === "worker") {
          searchFiles("the saved request of a run");
          RuntimeBuildCache.parkRequested(runDir, directory, canChange);
        }
        return text;
      };

      const first = { TOKEN: token };
      assert.equal(await request(first), "build 1");
      searchFiles("a stored build");
      assert.equal(await request(first), "build 1");
      searchFiles("a build served again");

      assert.equal(await request({ TOKEN: token, UNSET: "" }), "build 2");
      assert.equal(await request(first), "build 1", "unset is not empty");
      assert.equal(await request({ TOKEN: "another" }), "build 3");
      assert.equal(await request({ TOKEN: token, UNSET: "" }), "build 2");
      searchFiles("a build per value");
    });
  ledger.throwIfFailed("A stored build kept a value or mixed two of them");
}
