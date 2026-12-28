import assert from "node:assert/strict";
import { builtinModules } from "node:module";

import { packageNameFromSpecifier } from "../../../../packages/playground/src/npm/packageNameFromSpecifier";

/**
 * Verifies playground package names: matches the pinned Node builtin surface.
 *
 * The browser cannot read Node's builtin list at runtime, so this Node-side
 * feature test is the drift guard for the checked-in classifier. A bare builtin
 * must never become an npm registry request merely because a package with the
 * same name exists on the public registry.
 *
 * 1. Compare every ordinary builtin root and subpath against Node's runtime list
 *    in both bare and `node:` spellings.
 * 2. Require null for each prefix-only builtin and its bare name for the npm
 *    package of that name.
 * 3. Require null for a URL and for an unknown `node:` name.
 *
 * @evidence contracts/testing.md#behavioral-verification packageNameFromSpecifier returns null for every ordinary builtin root, its subpath and its node: form, for prefix-only builtins with their prefix, for a URL and for an unknown node: name, and returns the bare name of a prefix-only builtin.
 * @evidence contracts/testing.md#independent-expectations Node's builtinModules at runtime is the reference for the checked-in list; the URL and the unknown node: name are authored inputs that no registry package can answer. No expectation is computed by the classifier.
 * @evidence contracts/testing.md#distinguishing-cases Each prefix-only builtin contrasts its node: form, which is null, with its bare form, which stays an npm name; ordinary builtins are null in both spellings; the URL and the unknown node: name are null without being in the list.
 * @evidence contracts/testing.md#execution-ownership This unit owns the comparison with builtinModules, the URL and the unknown node: name. It calls the source function and Node's API in process; scoped and ordinary package names are owned by test_package_name_from_specifier_rejects_incomplete_scopes_and_keeps_valid_names.
 */
export const test_package_name_from_specifier_matches_node_builtins = () => {
  const roots = [
    ...new Set(
      builtinModules.filter(
        (moduleName) =>
          !moduleName.startsWith("_") &&
          !moduleName.startsWith("node:") &&
          !moduleName.includes("/"),
      ),
    ),
  ];
  for (const root of roots) {
    assert.equal(packageNameFromSpecifier(root), null, `bare ${root}`);
    assert.equal(
      packageNameFromSpecifier(`node:${root}`),
      null,
      `node:${root}`,
    );
    assert.equal(packageNameFromSpecifier(`${root}/promises`), null);
  }

  // Node exposes these only with the `node:` prefix. Their bare spellings stay
  // valid npm requests instead of expanding the checked-in bare builtin set.
  for (const prefixed of builtinModules.filter(
    (moduleName) => moduleName.startsWith("node:") && !moduleName.includes("/"),
  )) {
    const bare = prefixed.slice("node:".length);
    assert.equal(packageNameFromSpecifier(prefixed), null, prefixed);
    assert.equal(packageNameFromSpecifier(bare), bare, bare);
  }

  assert.equal(packageNameFromSpecifier("https://example.com/pkg"), null);
  assert.equal(packageNameFromSpecifier("node:not-a-real-builtin"), null);
};
