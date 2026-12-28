import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describeLintPlugin } from "../../../../../packages/lint/src/createTtscPlugin";
import {
  type ConfigEnvironment,
  digestConfigEnvironment,
} from "../../../../../packages/lint/src/internal/configEnvironment";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { LintConfigCase } from "../internal/LintConfigCase";

const UNLISTED = "^(?:(?:npm|NPM)_.*|PWD)$";
const NAMES = { values: false, unlisted: UNLISTED };
const COPY = { values: true, unlisted: UNLISTED };

/**
 * Verifies that the plugin factory keeps an evaluation while the variables it
 * asked for have the same values, and shares it between packages that differ in
 * other variables (samchon/ttsc#3906).
 *
 * The cache compared files alone, so a config that chooses its contributors by
 * a variable kept those of the first run. The package manager describes each
 * package in the environment, and one key over all of it would evaluate a
 * shared config once for each package.
 *
 * 1. Digest one environment for questions of every kind, by the rules for names of
 *    Windows and of the other systems. Require the authored bytes.
 * 2. Load a config that asks each question, and load it again after a change.
 *    Count the evaluations.
 * 3. Ask the question in a typed base. Require that it decides for both, and the
 *    question with its answer in the record of the native host.
 *
 * @evidence contracts/testing.md#behavioral-verification The factory stores real records and decides on them under another environment, which its evaluator supplies.
 * @evidence contracts/testing.md#independent-expectations Each digest is the SHA-256 of bytes that are spelled out. TestConfigCacheFollowsTheVariablesAConfigAskedFor spells out the same rows for the native host, so neither side can move alone.
 * @evidence contracts/testing.md#distinguishing-cases An absent, an empty and a set variable differ. A name that was asked for contrasts with one in a listing, a listing of names with one of values, and a variable of the script with one of the user.
 * @evidence contracts/testing.md#execution-ownership The evaluator and the environment are supplied, so the case starts no process and changes no variable.
 */
export function test_lint_config_cache_follows_the_variables_a_config_asked_for(): void {
  const environment = {
    CI: "1",
    EMPTY: "",
    Path: "p",
    npm_package_name: "a",
    "=C:": "C:\\x",
    PWD: "/a",
  };
  const root = LintConfigCase.tree({
    "tsconfig.json": "{}\n",
    "base.ts": "export default {};\n",
    "source/entry.txt": "",
  });
  const failures = new TestFailureLedger();
  for (const [name, question, env, platform, bytes] of [
    ["nothing", { reads: [] }, environment, "linux", ""],
    [
      "names",
      { reads: ["EMPTY", "CI", "ABSENT", "CI"] },
      environment,
      "linux",
      "ABSENT\0\0CI\0=1\0EMPTY\0=\0",
    ],
    [
      "a name of the script",
      { reads: ["npm_package_name"] },
      environment,
      "linux",
      "npm_package_name\0=a\0",
    ],
    ["another case", { reads: ["PATH"] }, environment, "linux", "PATH\0\0"],
    [
      "another case on Windows",
      { reads: ["path", "Path"] },
      environment,
      "win32",
      "PATH\0=p\0",
    ],
    [
      "a listing",
      { reads: [], listing: NAMES },
      environment,
      "linux",
      "CI\0EMPTY\0Path\0",
    ],
    [
      "a copy on Windows",
      { reads: [], listing: COPY },
      environment,
      "win32",
      ["CI", "1", "EMPTY", "", "PATH", "p", ""].join("\0"),
    ],
    [
      "a name and a copy",
      { reads: ["PWD"], listing: COPY },
      { B: "2", PWD: "/a", A: "1" },
      "darwin",
      ["PWD", "=/a", "A", "1", "B", "2", ""].join("\0"),
    ],
    [
      "the order of UTF-8",
      { reads: ["\u{10000}", "\uff5e"] },
      {},
      "linux",
      "\uff5e\0\0\u{10000}\0\0",
    ],
    [
      "a letter without a capital",
      { reads: ["stra\u00dfe"] },
      {},
      "win32",
      "STRA\u00dfE\0\0",
    ],
  ] as [
    string,
    ConfigEnvironment,
    NodeJS.ProcessEnv,
    NodeJS.Platform,
    string,
  ][])
    failures.row(`the digest of ${name}`, () =>
      assert.equal(
        digestConfigEnvironment(question, env, platform),
        LintConfigCase.sha256(bytes),
      ),
    );

  const source = path.join(root, "source");
  const first = { npm_package_name: "first", PWD: "/first", FLAG: "" };
  const changes = {
    "no change": first,
    "another script": { ...first, npm_package_name: "second" },
    "another folder": { ...first, PWD: "/second" },
    "another value": { ...first, FLAG: "1" },
    "another variable": { ...first, ADDED: "1" },
  };
  for (const [name, question, expected] of [
    ["nothing", { reads: [] }, []],
    ["the variable", { reads: ["FLAG"] }, ["another value"]],
    [
      "a variable of the script",
      { reads: ["npm_package_name"] },
      ["another script"],
    ],
    ["the names", { reads: [], listing: NAMES }, ["another variable"]],
    [
      "a copy",
      { reads: [], listing: COPY },
      ["another value", "another variable"],
    ],
  ] as [string, ConfigEnvironment, string[]][])
    for (const asker of ["config", "base"] as const) {
      const config = path.join(
        root,
        asker === "config" ? "lint.config.ts" : "lint.config.json",
      );
      const base = path.join(root, "base.ts");
      let evaluations = 0;
      const load = (env: NodeJS.ProcessEnv): number => {
        evaluations = 0;
        const { contributors } = describeLintPlugin(
          LintConfigCase.context(config),
          {
            cached: true,
            env,
            evaluate: (file) => {
              ++evaluations;
              return {
                dependencies: [LintConfigCase.fileRecord(file)],
                entries:
                  file === config && asker === "base"
                    ? [{ configFile: base, chain: [config, base] }]
                    : [{ namespace: "demo", source }],
                environment:
                  file === config && asker === "base"
                    ? { reads: [] }
                    : question,
                value: { rules: {} },
              };
            },
          },
        );
        assert.deepEqual(contributors, [{ name: "demo", source }]);
        return evaluations;
      };
      const whole = asker === "config" ? 1 : 2;
      const write = (label: string): void =>
        fs.writeFileSync(
          config,
          asker === "config"
            ? `// ${label}\n`
            : JSON.stringify({ extends: "./base.ts", label }),
        );
      for (const [change, env] of Object.entries(changes)) {
        const label = `${name} in the ${asker}, ${change}`;
        failures.row(label, () => {
          write(label);
          assert.equal(load(first), whole, "the first load");
          assert.equal(
            load(env),
            expected.includes(change) ? whole : 0,
            "the second load",
          );
        });
      }

      // The native host reads this record, and answers it by itself.
      const label = `${name} in the ${asker}, the record of the native host`;
      failures.row(label, () => {
        write(label);
        const asking = asker === "config" ? config : base;
        load(first);
        const record = path.join(
          os.tmpdir(),
          "ttsc-lint-config-cache",
          `${createHash("sha256")
            .update(["v16", "config-graph", asking, ""].join("\0"))
            .update(fs.readFileSync(asking))
            .digest("hex")}.json`,
        );
        const { digest, ...kept } = JSON.parse(
          fs.readFileSync(record, "utf8"),
        ).environment;
        assert.deepEqual(kept, question);
        assert.equal(digest, digestConfigEnvironment(question, first));
      });
    }
  failures.throwIfFailed("the cache answered under other variables");
}
