import assert from "node:assert/strict";

import { createSandboxRequire } from "../../../../packages/playground/src/sandbox/createSandboxRequire";

/**
 * Verifies the sandbox follows Node's target-selection boundaries for exports.
 *
 * Selection and file loading are separate in Node. Arrays may skip invalid,
 * null, and unresolved members, but a valid selected target does not fall
 * through merely because its file is missing. Conditional objects continue
 * after an active nested branch resolves to no target.
 *
 * 1. Exercise missing, invalid, nested-condition, mixed-map, and numeric cases, a
 *    key that no request can name, and targets that are no path.
 * 2. Require each package through the same public sandbox entry point.
 * 3. Assert selection fallback occurs only where Node permits it.
 *
 * @evidence contracts/testing.md#behavioral-verification createSandboxRequire distinguishes target selection from file loading: selected missing target rejects, invalid array member falls back, inactive nested condition yields outer default and bare/mixed/numeric declarations reject.
 * @evidence contracts/testing.md#independent-expectations Node CommonJS package-target semantics determine valid-selection versus invalid-selection fallback; independent populated fallback/main modules carry distinct literal values so accidental private loading fails.
 * @evidence contracts/testing.md#distinguishing-cases Each package holds one decision: selected-but-missing, invalid-then-valid and only-invalid targets, an inactive nested condition in an object and in an array, a bare target, a target that climbs out behind tabs, a mixed map, a numeric condition and a digit key too large to be an array index, a key that no request names, conditions without a subpath, a manifest that is no object, and a name that is no specifier.
 * @evidence contracts/testing.md#execution-ownership This discoverable entry calls the authored sandbox resolver/evaluator on in-memory fixture manifests; its CommonJS module strings run directly without a browser, installation or external process.
 */
export const test_create_sandbox_require_matches_node_export_target_decisions =
  () => {
    const require = createSandboxRequire(
      {
        "missing/package.json": JSON.stringify({
          exports: ["./missing.cjs", "./fallback.cjs"],
        }),
        "missing/fallback.cjs": "module.exports = 'wrong fallback';",
        "invalid/package.json": JSON.stringify({
          exports: ["bare-target", "./fallback.cjs"],
        }),
        "invalid/fallback.cjs": "module.exports = 'valid fallback';",
        "nested/package.json": JSON.stringify({
          exports: {
            require: { browser: "./browser.cjs" },
            default: "./default.cjs",
          },
        }),
        "nested/default.cjs": "module.exports = 'outer default';",
        "bare/package.json": JSON.stringify({
          exports: "bare-target",
          main: "./main.cjs",
        }),
        "bare/main.cjs": "module.exports = 'private main';",
        "mixed/package.json": JSON.stringify({
          exports: { ".": "./index.cjs", require: "./index.cjs" },
        }),
        "mixed/index.cjs": "module.exports = true;",
        "numeric/package.json": JSON.stringify({
          exports: { 0: "./zero.cjs", default: "./default.cjs" },
        }),
        "numeric/default.cjs": "module.exports = true;",
        // One above the largest array index, so it keeps its insertion order.
        "ordered/package.json": JSON.stringify({
          exports: { 4294967295: "./never.cjs", default: "./default.cjs" },
        }),
        "ordered/default.cjs": "module.exports = 'inactive condition';",
        // Node keeps the other keys of a map with a key that no request names.
        "unnamed/package.json": JSON.stringify({
          exports: { ".": "./index.cjs", ".x": "./x.cjs" },
        }),
        "unnamed/index.cjs": "module.exports = 'named';",
        "unnamed/x.cjs": "module.exports = 'unnamed';",
        "conditions/package.json": JSON.stringify({
          exports: { require: "./index.cjs" },
        }),
        "conditions/index.cjs": "module.exports = 'main';",
        "@scope/deep/lib/part.js": "module.exports = 'scoped part';",
        "unmatched/package.json": JSON.stringify({
          exports: {
            require: [{ browser: "./browser.cjs" }],
            default: "./default.cjs",
          },
        }),
        "unmatched/default.cjs": "module.exports = 'after the array';",
        "only-invalid/package.json": JSON.stringify({
          exports: ["bare-target", 7],
        }),
        // A URL drops the tabs, so these segments climb out of the package.
        "tabs/package.json": JSON.stringify({ exports: "./.\t./secret.cjs" }),
        "list/package.json": "[]",
        "broken/package.json": "{",
        "bad%name/package.json": JSON.stringify({ exports: "./index.cjs" }),
      },
      { console },
    );

    assert.throws(
      () => require("missing"),
      /require\("missing"\) is not available/,
      "a selected valid target must not fall through after file lookup fails",
    );
    assert.equal(require("invalid"), "valid fallback");
    assert.equal(require("nested"), "outer default");
    assert.throws(() => require("bare"), /invalid package target/);
    assert.throws(() => require("mixed"), /cannot mix subpath and condition/);
    assert.throws(() => require("numeric"), /numeric exports condition/);
    assert.equal(require("ordered"), "inactive condition");
    assert.equal(require("unnamed"), "named");
    assert.throws(() => require("unnamed/x"), /is not available/);
    assert.equal(require("conditions"), "main");
    assert.throws(
      () => require("conditions/index.cjs"),
      /is not available/,
      "conditions alone export the package and none of its files",
    );
    assert.equal(require("@scope/deep/lib/part"), "scoped part");
    assert.equal(require("unmatched"), "after the array");
    assert.throws(
      () => require("only-invalid"),
      /invalid package target for only-invalid: expected a relative/,
      "the last invalid member decides",
    );
    assert.throws(() => require("tabs"), /invalid package target for tabs/);
    for (const name of ["list", "broken"])
      assert.throws(
        () => require(name),
        new RegExp(`invalid package configuration in ${name}/package\\.json`),
      );
    assert.throws(() => require("bad%name"), /invalid module specifier/);
    for (const name of ["./unnamed", "@scope"])
      assert.throws(() => require(name), /is not available/, name);
  };
