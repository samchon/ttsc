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
 * binary. GOENV can change the effective flags while the variables stay fixed.
 *
 * 1. Compose states from supplied readings and compare literal digests.
 * 2. Edit each member of a module; compare its digest and metadata signature.
 * 3. Prove a state by an own reading and by a digest the caller vouches for.
 * 4. Write GOFLAGS into the GOENV file and prove the old and the new state.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual composer, collector, digest, signature and proof run over an authored module; literal state digests, file lists and true or false proofs are asserted.
 * @evidence contracts/testing.md#independent-expectations The SHA-256 values are computed from the stated source=<reading> newline environment=<reading> newline text outside the product. The authored files decide which edit is selected and which is pruned.
 * @evidence contracts/testing.md#distinguishing-cases Each supplied reading moves the state alone and an empty reading is a value. The package's own file, a sibling package, go.mod, a dot directory and a new file move both identities; node_modules moves neither. A supplied old digest keeps the old state and refuses the new one. Fresh and kept environment readings agree after the GOENV edit.
 * @evidence contracts/testing.md#execution-ownership A unit over private files; the composition rows read no file and start no process, and the proofs query the real Go tool without building a plugin. GOENV is restored in finally.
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

  const goenv = path.join(root, "go.env");
  fs.writeFileSync(goenv, "");
  const previous = process.env.GOENV;
  process.env.GOENV = goenv;
  try {
    check("a supplied digest replaces the proof's own reading", () => {
      const before = pluginSourceDigest(source);
      const state = pluginSourceState(source);
      const holds = (value: string, sourceDigest?: string) =>
        pluginSourceStateHolds(source, value, { sourceDigest });
      assert.equal(holds(state), true, "own reading, unchanged");
      assert.equal(holds(state, before), true, "supplied digest, unchanged");
      fs.appendFileSync(path.join(source, "main.go"), "// again\n");
      assert.equal(holds(state), false, "own reading, edited");
      assert.equal(holds(state, before), true, "the caller's old digest");
      const moved = pluginSourceState(source);
      assert.equal(holds(moved, pluginSourceDigest(source)), true, "new");
      assert.equal(holds(moved, before), false, "new state, old digest");
    });
    check("an environment file moves the state without a variable", () => {
      const before = pluginSourceState(source);
      assert.equal(pluginSourceStateHolds(source, before), true);
      fs.writeFileSync(goenv, "GOFLAGS=-tags=ttsc_goenv_probe\n");
      const fresh = pluginSourceState(source, { env: process.env });
      assert.notEqual(fresh, before);
      assert.equal(pluginSourceState(source), fresh, "the kept reading");
      assert.equal(pluginSourceStateHolds(source, fresh), true);
      assert.equal(pluginSourceStateHolds(source, before), false);
    });
  } finally {
    if (previous === undefined) delete process.env.GOENV;
    else process.env.GOENV = previous;
  }
  if (failures.length !== 0)
    throw new AggregateError(failures, "Plugin source states were misjudged");
}
