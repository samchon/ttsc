import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import { collectExternalPackageNames } from "../../../../packages/playground/src/npm/collectExternalPackageNames";

/**
 * Verifies package discovery tells a block from an object, and so a regular
 * expression behind it from a division.
 *
 * A block behind a string or another literal counted as an object. The regular
 * expression behind the block was then read as code, and the playground asked
 * the registry for a package that only its text names (samchon/ttsc#3816).
 *
 * 1. Put a regular expression behind each construct that ends with a block, and
 *    require that its text names no package.
 * 2. Divide each kind of object, class and function that is a value by a require,
 *    and require the package.
 * 3. Nest templates deeper than a recursive scan can follow, and leave a
 *    parenthesis open inside a substitution. Require the package behind or
 *    inside them.
 *
 * @evidence contracts/testing.md#behavioral-verification The public collector returns the exact package list of each authored source.
 * @evidence contracts/testing.md#independent-expectations The grammars of ECMAScript and TypeScript decide each row: a statement cannot be divided, and a value followed by a slash is.
 * @evidence contracts/testing.md#distinguishing-cases Every literal and every head of a block stands before a brace, and each has a twin where the same brace opens an object. A rule by the previous token fails for one of the two.
 * @evidence contracts/testing.md#execution-ownership This unit calls one pure function with strings in process.
 */
export const test_collect_external_package_names_tells_a_block_from_an_object =
  (): void => {
    const failures = new TestFailureLedger();
    const expect = (name: string, source: string, packages: string[]): void =>
      failures.row(`packages of ${name}`, () =>
        assert.deepEqual(collectExternalPackageNames(source, []), packages),
      );

    // 1.
    for (const block of [
      // The brace follows a value on the line before.
      '"use strict"\n{}',
      "x = 1\n{}",
      "x = `text`\n{}",
      "x = `${y}`\n{}",
      "x = /y/g\n{}",
      "f()\n{}",
      "x = y\n{}",
      "x = [y]\n{}",
      "x++\n{}",
      // A head announces the body.
      "x = () => {}\n",
      "function f(): void {}",
      "function f(): Array<T> {}",
      "function f(): { a: T } {}",
      "function f(x: unknown): x is {} {}",
      "interface A {}",
      "interface A extends B<T> {}",
      "class A<T> {}",
      "class A extends B<T> {}",
      "namespace A {}",
      "enum A {}",
      'declare module "m" {}',
      "export {}",
      "export default async function () {}",
      // A statement holds the block.
      "try {} catch {}",
      "try {} finally {}",
      "label: {}",
      "f(class {}); if (x) {}",
      "switch (x) { case 1: {} }",
    ])
      expect(
        JSON.stringify(block),
        `${block} /require("ghost")/.test(x);`,
        [],
      );
    for (const clause of ["case 1:", "case a ? b : c:", "default:"])
      expect(
        JSON.stringify(`${clause} {}`),
        `switch (x) { ${clause} {} /require("ghost")/.test(x); }`,
        [],
      );
    expect(
      "a negation behind a comment over two lines",
      'x /*\n*/ !/require("ghost")/.test(y);',
      [],
    );

    // 2.
    for (const [before, after] of [
      ["x = {}", ";"],
      ["x = y ? {}", ": z;"],
      ["x = y ? z : {}", ";"],
      ["x = y > {}", ";"],
      ["x = [{}", "];"],
      ["x = { a: {}", "};"],
      ["x = { default: {}", "};"],
      ["x = y as {}", ";"],
      ["export default {}", ";"],
      ["x = class<T> {}", ";"],
      ["x = function (): Array<T> {}", ";"],
      ["x = function (): void {}", ";"],
      ["`${{}", "}`;"],
      ["switch (x) { case {}", ": }"],
    ] as const)
      expect(
        JSON.stringify(before),
        `${before} / require("real") / 2${after}`,
        ["real"],
      );

    // 3.
    const depth = 20_000;
    expect(
      "a require below nested templates",
      "`${".repeat(depth) + 'require("real")' + "}`".repeat(depth),
      ["real"],
    );
    expect(
      "a require behind an open parenthesis",
      '`${f(}`; require("real");',
      ["real"],
    );
    failures.throwIfFailed("a block and an object were confused");
  };
