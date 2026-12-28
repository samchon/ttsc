import assert from "node:assert/strict";

import { collectExternalPackageNames } from "../../../../packages/playground/src/npm/collectExternalPackageNames";

/**
 * Verifies package discovery tells names and values from the keywords and
 * operators that share their spelling.
 *
 * The search for `from "x"` ended at a binding named `from`, so its package was
 * never installed (samchon/ttsc#3621). A slash after a name outside ASCII, a
 * non-null assertion or a member called like a keyword opened a regex that hid
 * the require behind it.
 *
 * 1. Import and export bindings named `from`, and require the package of each.
 * 2. Divide by a require after such values, also inside a template substitution,
 *    and require the package.
 * 3. Write the same characters where a regex begins, and require that its text
 *    names no package.
 * 4. Cut the source inside a literal, as it stands while a user types, and require
 *    no package from the open part.
 *
 * @evidence contracts/testing.md#behavioral-verification The public collector returns the exact package list of each authored source.
 * @evidence contracts/testing.md#independent-expectations The grammars of ECMAScript and TypeScript decide each row: `from` is an ordinary name, `!` after a value on its line asserts non-null, and `export default` takes an expression.
 * @evidence contracts/testing.md#distinguishing-cases A postfix `!` contrasts with a negation, one on the next line and `!=`; a member `of` with the keyword and with a spread; a name outside ASCII with a space outside ASCII; a declaration after `export default` with an expression; an escape that keeps its character with three that are malformed.
 * @evidence contracts/testing.md#execution-ownership This unit calls one pure function with strings in process.
 */
export const test_collect_external_package_names_tells_names_from_keywords =
  () => {
    const rows: [source: string, packages: string[]][] = [
      ['import { from } from "rxjs";', ["rxjs"]],
      ['import { of, from as start } from "rxjs";', ["rxjs"]],
      ['import from from "x";', ["x"]],
      ['export * as from from "x";', ["x"]],
      ["export { from };\nconst text = 'x';", []],

      ['const 값 = 1; 값 / require("a") / 2;', ["a"]],
      ['const é = 1; `${é / require("a") / 2}`;', ["a"]],
      ['x! / require("a") / 2;', ["a"]],
      ['f()! / require("a") / 2;', ["a"]],
      ['`${x! / require("a") / 2}`;', ["a"]],
      ['x.of / require("a") / 2;', ["a"]],
      ['x?.return / require("a") / 2;', ["a"]],
      ['this.#in / require("a") / 2;', ["a"]],
      ['x.default / require("a") / 2;', ["a"]],

      ['!/require("a")/.test(x);', []],
      ['x\n!/require("a")/.test(y);', []],
      ['if (x) !/require("a")/.test(y);', []],
      ['x != /require("a")/;', []],
      ['return\u00a0/require("a")/;', []],
      ['[...await /require("a")/];', []],
      ['export default /require("a")/;', []],
      ['export default function () {} /require("a")/;', []],
      ['const broken = /[\u2028require("a");', ["a"]],

      ['obj.import("a");', []],
      ['export const load = () => 1\nconst from = "a"', []],
      ['"x" / require("a") / 2;', ["a"]],
      ['0x1F / require("a") / 2;', ["a"]],
      ['({ function: 1 }); if (x) /require("a")/.test(y);', []],
      ['{} /require("a")/;', []],
      ['function f() {} /require("a")/;', []],
      ['"use strict"\nfunction f() {} /require("a")/;', []],

      // A regex that starts too early would swallow the end of a substitution.
      ['`${0x1F / 2} require("ghost") ${1 / 2}`;', []],
      ['`${i++ / 2} require("ghost") ${1 / 2}`;', []],
      ['`${x?.of / 2} require("ghost") ${1 / 2}`;', []],
      ['`${`\\`}`}`; require("a");', ["a"]],

      ['require("\\a\\p");', ["ap"]],
      ['require("\\08"); require("a");', ["a"]],
      ['require("\\7b"); require("a");', ["a"]],
      ['require("\\u12"); require("a");', ["a"]],

      // Text that is still being typed.
      ['import "x', []],
      ['import "x\\', []],
      ['import "\\7', []],
      ["`${x", []],
      ["`${`x", []],
    ];
    for (const [source, packages] of rows)
      assert.deepEqual(
        collectExternalPackageNames(source, []),
        packages,
        `packages of ${JSON.stringify(source)}`,
      );
  };
