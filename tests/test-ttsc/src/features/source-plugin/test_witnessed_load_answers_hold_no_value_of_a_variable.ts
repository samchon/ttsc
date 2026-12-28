import assert from "node:assert/strict";
import path from "node:path";

import { GoToolResolution } from "../../../../../packages/ttsc/src/plugin/internal/source/GoToolResolution";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { PluginLoadAnswers } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginLoadAnswers";
import { WitnessedLoadAnswers } from "../../../../../packages/ttsc/src/plugin/internal/source/WitnessedLoadAnswers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { environmentDigest } from "../../../../utils/src/internal/environmentDigest";
import { filesHolding } from "../../../../utils/src/internal/filesHolding";

/**
 * Verifies no stored answer of a plugin load holds the value of a variable that
 * its reading observed, while each value still decides whether it is served.
 *
 * CI uploads cache folders. The store kept the search path of the parent and
 * its lookup switch as plain text (samchon/ttsc#3916).
 *
 * 1. Observe a variable directly, and observe both variables of a Windows tool
 *    search. Publish each reading under the variables it saw.
 * 2. Search every file of the store for the values and for their digests.
 * 3. Ask for the answer under the same variables, and with each of them changed,
 *    empty and unset.
 * 4. Store an answer whose rows hold plain values, ask for it, and publish the
 *    reading again.
 *
 * @evidence contracts/testing.md#behavioral-verification addEnvironment and executableSearchBases observe, and WitnessedLoadAnswers writes to and reads from a real store whose bytes the test searches.
 * @evidence contracts/testing.md#independent-expectations The values are literals that only the passed environments contain. `environmentDigest` spells the stored form without product code, and an answer is due only where every variable has its literal again.
 * @evidence contracts/testing.md#distinguishing-cases The digest has to be found where the value is not, so a store that dropped the variable fails too. Unset, empty and changed variables meet recorded texts, an empty one and an unset one, and an old plain row is refused and replaced.
 * @evidence contracts/testing.md#execution-ownership A unit over private folders that starts no process. The system and its variables are passed in, and a batch of current readings carries them to the store.
 */
export function test_witnessed_load_answers_hold_no_value_of_a_variable(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-values-"));
  const token = "token-of-a-user-5f1c";
  const folder = "tools-of-a-user-7e2a";
  const toggle = "NoDefaultCurrentDirectoryInExePath";
  const text = (value: unknown): value is string => typeof value === "string";
  const { read, write } = WitnessedLoadAnswers;

  const ledger = new TestFailureLedger();
  for (const [name, platform, observed] of [
    ["a text", "linux", { TOKEN: token }],
    ["an empty text", "linux", { TOKEN: "" }],
    ["an unset variable", "linux", { TOKEN: undefined }],
    ["a tool search", "win32", { PATH: folder, [toggle]: token }],
    ["a search without switch", "win32", { PATH: folder, [toggle]: undefined }],
    ["a search without a path", "win32", { PATH: undefined, [toggle]: token }],
  ] as [string, NodeJS.Platform, Record<string, string | undefined>][])
    ledger.row(name, () => {
      const cache = path.join(root, name);
      const store = PluginContentIdentities.open({
        projectRoot: root,
        cacheDir: cache,
        env: {},
      });
      assert.ok(store);

      const witness: PluginBuildEnvironmentWitness.Record = new Map();
      if (platform === "win32")
        GoToolResolution.executableSearchBases("go", {}, "C:\\work", witness, {
          env: observed,
          platform,
        });
      else
        PluginBuildEnvironmentWitness.addEnvironment(
          witness,
          "TOKEN",
          observed.TOKEN,
        );
      assert.equal(witness.size, Object.keys(observed).length);

      /** The observations that a process with these variables would take. */
      const readings = (env: NodeJS.ProcessEnv): Map<string, string> => {
        const batch = new Map<string, string>();
        for (const row of witness)
          PluginBuildEnvironmentWitness.holds(
            [row],
            undefined,
            batch,
            undefined,
            { env, platform },
          );
        assert.equal(batch.size, witness.size);
        return batch;
      };
      const publish = (): void =>
        write(
          store,
          "unit",
          "answer",
          "kept",
          witness,
          undefined,
          readings(observed),
        );
      const served = (env: NodeJS.ProcessEnv): string | undefined =>
        read(store, "unit", "answer", text, readings(env))?.value;
      const searchFiles = (step: string): void => {
        for (const value of Object.values(observed)) {
          if (value)
            assert.deepEqual(filesHolding(cache, value), [], `${step}: value`);
          assert.equal(
            filesHolding(cache, environmentDigest(value ?? null)).length,
            1,
            `${step}: digest`,
          );
        }
      };

      publish();
      searchFiles("a published answer");
      assert.equal(served(observed), "kept");
      for (const variable of Object.keys(observed))
        for (const value of ["another", "", undefined])
          assert.equal(
            served({ ...observed, [variable]: value }),
            value === observed[variable] ? "kept" : undefined,
            `${variable} is ${JSON.stringify(value)}`,
          );

      PluginLoadAnswers.write(store, "unit", "answer", {
        value: "old",
        witness: [...witness.keys()].map((key, index) => [
          key,
          JSON.stringify([Object.values(observed)[index] ?? null]),
        ]),
      });
      assert.equal(served(observed), undefined, "a plain row is no proof");
      publish();
      searchFiles("an answer in the place of an old one");
      assert.equal(served(observed), "kept");
    });
  ledger.throwIfFailed("A stored answer kept a value or ignored a variable");
}
