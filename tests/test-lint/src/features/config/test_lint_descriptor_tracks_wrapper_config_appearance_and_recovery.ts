import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestLintPlugin } from "../internal/TestLintPlugin";

/**
 * Verifies the lint descriptor tracks a wrapper config through edits and
 * recovery.
 *
 * The wrapper that names a project decides before the project's own folder. An
 * answer kept from an earlier state would lint by a config that is gone, or
 * pass over one that appeared.
 *
 * 1. Resolve a config in cwd while the disjoint wrapper has no config.
 * 2. Create a wrapper config and verify its precedence and exact fingerprint.
 * 3. Reject an ambiguous wrapper, repair it, then remove its winning config.
 *    Verify the repaired wrapper and restored cwd have different input sets.
 * 4. Name a config that both directories hold, and refuse a name that is none.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual descriptor on one context through every edit and checks which origin contributes observed config paths, hashes and physical paths. An ambiguous wrapper must throw before cwd fallback. A named config must be the only observed input, beside the tsconfig or in the declared project folder, and a name that is no path must throw.
 * @evidence contracts/testing.md#independent-expectations Fixture paths and SHA-256 over authored JSON specify the two origins. A missing wrapper candidate has null content and identity. The competing names determine the ambiguity diagnostic.
 * @evidence contracts/testing.md#distinguishing-cases An absent wrapper, a nearer winner, two candidates in the wrapper and each recovery distinguish stale presence, stale absence and stale failure. Both directories hold the named config, so a wrong base would find a file too. An empty string, a number and null are no names. Plain JSON keeps this case independent of evaluator availability.
 * @evidence contracts/testing.md#execution-ownership The test-lint runner calls the descriptor in process with temporary files and no compiler or evaluator subprocess.
 */
export function test_lint_descriptor_tracks_wrapper_config_appearance_and_recovery(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-lint-wrapper-discovery-")),
  );
  try {
    const cwd = path.join(root, "project");
    const wrapper = path.join(root, "wrapper");
    fs.mkdirSync(cwd);
    fs.mkdirSync(wrapper);
    const projectConfig = path.join(cwd, "lint.config.json");
    const wrapperConfig = path.join(wrapper, "lint.config.json");
    const competingConfig = path.join(wrapper, "ttsc-lint.config.json");
    const projectBytes = '{"rules":{"no-console":"error"}}\n';
    const wrapperBytes = '{"rules":{"no-var":"error"}}\n';
    fs.writeFileSync(projectConfig, projectBytes);
    const context = {
      ...TestLintPlugin.factoryContext({ transform: "@ttsc/lint" }),
      cwd,
      projectRoot: cwd,
      tsconfig: path.join(wrapper, "tsconfig.json"),
    };
    const factory = TestLintPlugin.loadFactory();
    const digest = (bytes: string) =>
      createHash("sha256").update(bytes).digest("hex");
    const checkFallback = () => {
      const descriptor = factory(context);
      assert.ok(descriptor.hostInputs?.includes(wrapperConfig));
      assert.equal(descriptor.hostInputHashes?.[wrapperConfig], null);
      assert.equal(descriptor.hostInputRealpaths?.[wrapperConfig], null);
      assert.equal(
        descriptor.hostInputHashes?.[projectConfig],
        digest(projectBytes),
      );
      assert.equal(
        descriptor.hostInputRealpaths?.[projectConfig],
        projectConfig,
      );
    };
    const checkWrapper = () => {
      const descriptor = factory(context);
      assert.equal(
        descriptor.hostInputHashes?.[wrapperConfig],
        digest(wrapperBytes),
      );
      assert.equal(
        descriptor.hostInputRealpaths?.[wrapperConfig],
        wrapperConfig,
      );
      assert.equal(descriptor.hostInputHashes?.[competingConfig], null);
      assert.equal(descriptor.hostInputs?.includes(projectConfig), false);
    };

    checkFallback();
    fs.writeFileSync(wrapperConfig, wrapperBytes);
    checkWrapper();
    fs.writeFileSync(competingConfig, "{}\n");
    assert.throws(
      () => factory(context),
      /multiple lint config files.*\(lint\.config\.json, ttsc-lint\.config\.json\)/,
    );
    fs.unlinkSync(competingConfig);
    checkWrapper();
    fs.unlinkSync(wrapperConfig);
    checkFallback();

    // A named config is read beside the tsconfig that names it, unless the
    // caller declares where the project is. Nothing else is probed.
    for (const directory of [cwd, wrapper])
      fs.writeFileSync(path.join(directory, "named.json"), "{}\n");
    const name = (configFile: unknown) => ({
      ...context,
      plugin: { transform: "@ttsc/lint", configFile } as Record<
        string,
        unknown
      >,
    });
    assert.deepEqual(factory(name("./named.json")).hostInputs, [
      path.join(wrapper, "named.json"),
    ]);
    assert.deepEqual(
      factory({ ...name("./named.json"), pluginConfigDir: cwd }).hostInputs,
      [path.join(cwd, "named.json")],
    );
    const failures = new TestFailureLedger();
    for (const configFile of ["", 1, null])
      failures.row(JSON.stringify(configFile), () =>
        assert.throws(
          () => factory(name(configFile)),
          /"configFile" must be a non-empty string path/,
        ),
      );
    failures.throwIfFailed("A name that is no path was accepted.");
  } finally {
    fs.rmSync(root, { recursive: true });
  }
}
