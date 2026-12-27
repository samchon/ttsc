import assert from "node:assert/strict";

import { createSandboxRequire } from "../../../../packages/playground/src/sandbox/createSandboxRequire";

/**
 * Verifies a module sees the error code and the `this` that Node.js gives it.
 *
 * Packages load an optional dependency in a `try` and rethrow every error whose
 * code is not MODULE_NOT_FOUND. The sandbox gave no code, so they failed. A
 * top-level `this` was the global object (samchon/ttsc#3622).
 *
 * 1. Load a package that lacks its optional dependency, directly and through
 *    another module, and require it to go on.
 * 2. Load one whose dependency throws, and require the code and the cause.
 * 3. Assign to the top-level `this` and require the export.
 *
 * @evidence contracts/testing.md#behavioral-verification Packed modules run the documented optional-dependency idiom and export what they saw; the outer error is compared by code, cause and message.
 * @evidence contracts/testing.md#independent-expectations Node.js documents MODULE_NOT_FOUND and that `this` of a CommonJS module is `module.exports`.
 * @evidence contracts/testing.md#distinguishing-cases A missing module contrasts with a failing one that has its own code, one without a code and one that throws no Error.
 * @evidence contracts/testing.md#execution-ownership An in-memory pack is evaluated in the unit process; no package is installed.
 */
export const test_create_sandbox_require_reports_errors_and_this_like_node =
  () => {
    const optional = (name: string): string =>
      [
        `try { module.exports = require(${JSON.stringify(name)}); }`,
        "catch (error) {",
        '  if (error.code !== "MODULE_NOT_FOUND") throw error;',
        '  module.exports = "without";',
        "}",
      ].join("\n");
    const load = createSandboxRequire(
      {
        "direct/index.js": optional("absent"),
        "nested/index.js": optional("./needs"),
        "nested/needs.js": 'require("absent");',
        "coded/index.js": optional("./fails"),
        "coded/fails.js":
          'throw Object.assign(new Error("boom"), { code: "E_OWN" });',
        "plain/index.js": 'throw new Error("plain boom");',
        "text/index.js": 'throw "text boom";',
        "self/index.js": "this.own = this === module.exports;",
      },
      { console },
    );
    const failure = (name: string): Error & { code?: unknown } => {
      try {
        load(name);
      } catch (error) {
        assert.ok(error instanceof Error);
        return error;
      }
      return assert.fail(`${name} must throw`);
    };

    assert.equal(failure("absent").code, "MODULE_NOT_FOUND", "outer code");
    assert.equal(load("direct"), "without");
    assert.equal(load("nested"), "without");

    const coded = failure("coded");
    assert.equal(coded.code, "E_OWN");
    assert.match(coded.message, /^evaluating coded\/index\.js: .*boom$/);
    const inner = coded.cause as Error;
    assert.equal((inner.cause as Error).message, "boom");

    const plain = failure("plain");
    assert.equal("code" in plain, false);
    assert.equal((plain.cause as Error).message, "plain boom");
    assert.equal(failure("text").cause, "text boom");

    assert.deepEqual(load("self"), { own: true });
  };
