import assert from "node:assert/strict";

import { packageNameFromSpecifier } from "../../../../packages/playground/src/npm/packageNameFromSpecifier";

/**
 * Verifies a trailing slash names the npm package beside a built-in module.
 *
 * Packages write `require("punycode/")` to load the npm package instead of the
 * deprecated module of Node.js. It was taken for the module, so the package was
 * never installed (samchon/ttsc#3621).
 *
 * 1. Name built-in modules with a trailing slash and require the package.
 * 2. Name them without one, with a subpath and with the `node:` prefix, and
 *    require null.
 *
 * @evidence contracts/testing.md#behavioral-verification The classifier returns the npm name or null for each spelling.
 * @evidence contracts/testing.md#independent-expectations The documentation of the punycode module of Node.js prescribes `require('punycode/')` for the npm package.
 * @evidence contracts/testing.md#distinguishing-cases The trailing slash contrasts with a bare name, a subpath and the prefixed spelling of the same modules, and with an ordinary package.
 * @evidence contracts/testing.md#execution-ownership This unit calls one pure function in process.
 */
export const test_package_name_from_specifier_reads_a_trailing_slash = () => {
  for (const name of ["punycode", "string_decoder", "events"]) {
    assert.equal(
      packageNameFromSpecifier(`${name}/`),
      name,
      `package of ${name}/`,
    );
    for (const builtin of [name, `${name}/x`, `node:${name}`, `node:${name}/`])
      assert.equal(packageNameFromSpecifier(builtin), null, builtin);
  }
  assert.equal(packageNameFromSpecifier("lodash/"), "lodash");
};
