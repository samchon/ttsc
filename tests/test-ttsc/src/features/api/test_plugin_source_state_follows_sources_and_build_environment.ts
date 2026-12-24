import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { collectPluginSourceFiles } from "../../../../../packages/ttsc/src/plugin/internal/source/collectPluginSourceFiles";
import { pluginSourceDigest } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceDigest";
import { pluginSourceFilesSignature } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceFilesSignature";
import { pluginSourceState } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceState";
import { pluginSourceStateHolds } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceStateHolds";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a plugin source state moves with every selected file and with the Go
 * build environment, and with nothing else.
 *
 * Consumers keep a plugin's output while this state holds. A selected file that
 * moved neither the digest nor the metadata signature would keep an outdated
 * binary. A kept environment reading can be behind, so only a new one refutes.
 *
 * 1. Compose states from supplied readings and compare literal digests.
 * 2. Edit each member of a module; compare its digest and metadata signature.
 * 3. Prove a state by an own reading and by a digest the caller vouches for.
 * 4. Prove a literal state under every order of environment readings.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual composer, collector, digest, signature and proof run over an authored module; literal state digests, file lists, true or false proofs and the questions put to the environment reader are asserted.
 * @evidence contracts/testing.md#independent-expectations The SHA-256 values are computed from the stated source=<reading> newline environment=<reading> newline text outside the product. The authored files decide which edit is selected and which is pruned.
 * @evidence contracts/testing.md#distinguishing-cases Each supplied reading moves the state alone and an empty reading is a value. The package's own file, a sibling package, go.mod, a dot directory and a new file move both identities; node_modules moves neither. A supplied old digest keeps the old state and refuses the new one. A first reading that holds asks no second; a first that does not asks once more, and a reading that fails is never an answer.
 * @evidence contracts/testing.md#execution-ownership A unit over private files that starts no process: the environment is supplied. What a build environment consists of is owned by test_pluginsourcestate_holds_only_while_its_go_toolchain_holds.
 */
export function test_plugin_source_state_follows_sources_and_build_environment(): void {
  const failures: Error[] = [];
  const check = (name: string, run: () => void): void => {
    try {
      run();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };

  for (const [sourceDigest, environment, expected] of [
    [
      "source-a",
      "environment-a",
      "8e03f87a755ab52fb13f3b01a0af2089b99ec2c6168caeb67d9b919759feb2ff",
    ],
    [
      "source-b",
      "environment-a",
      "e30496292127777a7df4906e0d6b7b26fa6eed78beec3f4f9e1a893eb28e842d",
    ],
    [
      "source-a",
      "environment-b",
      "d1cf3d5428f6833a2cc89c317e2f3d53dccc0f6693573a28e650633206723372",
    ],
    [
      "",
      "",
      "c774716e312b73891b8f55ac469d954db8b887a6528d339de920f351004a3738",
    ],
  ] as const)
    for (const absent of [
      "does-not-exist/source",
      "another/nonexistent/source",
    ])
      check(`${sourceDigest}, ${environment} in ${absent}`, () => {
        assert.equal(
          pluginSourceState(absent, { sourceDigest, environment }),
          expected,
        );
      });

  const root = TestProject.tmpdir("ttsc-plugin-source-state-");
  const source = path.join(root, "plugin");
  TestProject.writeFiles(source, {
    "go.mod": "module example.com/state\n\ngo 1.26\n",
    "main.go": "package main\n\nfunc main() {}\n",
    "internal/rules/rule.go": "package rules\n",
    ".generated/gen.go": "package generated\n",
    "node_modules/x/ignored.go": "package ignored\n",
  });
  const evidence = PluginContentIdentities.sourceEvidence(
    PluginContentIdentities.mintReference(root),
  );
  const identities = () => ({
    digest: pluginSourceDigest(source),
    signature: pluginSourceFilesSignature(source, evidence)?.signature,
  });
  check("the build's own files are selected in sorted order", () => {
    assert.deepEqual(
      collectPluginSourceFiles(source),
      [
        [".generated", "gen.go"],
        ["go.mod"],
        ["internal", "rules", "rule.go"],
        ["main.go"],
      ].map((parts) => path.join(source, ...parts)),
    );
  });
  for (const [name, selected] of [
    ["main.go", true],
    ["internal/rules/rule.go", true],
    ["go.mod", true],
    [".generated/gen.go", true],
    ["extra.go", true],
    ["node_modules/x/ignored.go", false],
    ["node_modules/x/added.go", false],
  ] as const)
    check(`${name} is ${selected ? "selected" : "pruned"}`, () => {
      const before = identities();
      assert.equal(typeof before.signature, "string");
      fs.appendFileSync(path.join(source, name), "// edited\n");
      const after = identities();
      assert.equal(after.digest !== before.digest, selected, "digest");
      assert.equal(after.signature !== before.signature, selected, "signature");
    });

  check("a supplied digest replaces the proof's own reading", () => {
    const environment = "environment-a";
    const before = pluginSourceDigest(source);
    const state = pluginSourceState(source, { environment });
    const holds = (value: string, sourceDigest?: string) =>
      pluginSourceStateHolds(source, value, {
        readEnvironment: () => environment,
        sourceDigest,
      });
    assert.equal(holds(state), true, "own reading, unchanged");
    assert.equal(holds(state, before), true, "supplied digest, unchanged");
    fs.appendFileSync(path.join(source, "main.go"), "// again\n");
    assert.equal(holds(state), false, "own reading, edited");
    assert.equal(holds(state, before), true, "the caller's old digest");
    const moved = pluginSourceState(source, { environment });
    assert.equal(holds(moved, pluginSourceDigest(source)), true, "new");
    assert.equal(holds(moved, before), false, "new state, old digest");
  });
  // `null` is a reading that fails, as a Go tool that cannot run does.
  for (const [readings, expected] of [
    [["environment-a"], true],
    [["environment-b", "environment-a"], true],
    [["environment-b", "environment-b"], false],
    [["environment-b", ""], false],
    [[null], "go env failed"],
    [["environment-b", null], "go env failed"],
  ] as const)
    check(`environment readings ${JSON.stringify(readings)}`, () => {
      const asked: unknown[][] = [];
      const prove = () =>
        pluginSourceStateHolds(
          source,
          "8e03f87a755ab52fb13f3b01a0af2089b99ec2c6168caeb67d9b919759feb2ff",
          {
            projectRoot: root,
            readEnvironment: (...request) => {
              const reading = readings[asked.push(request) - 1];
              if (typeof reading !== "string") throw new Error("go env failed");
              return reading;
            },
            sourceDigest: "source-a",
          },
        );
      if (typeof expected === "string")
        assert.throws(prove, { message: expected });
      else assert.equal(prove(), expected);
      assert.deepEqual(
        asked,
        [
          [source, false, root],
          [source, true, root],
        ].slice(0, readings.length),
      );
    });
  if (failures.length !== 0)
    throw new AggregateError(failures, "Plugin source states were misjudged");
}
