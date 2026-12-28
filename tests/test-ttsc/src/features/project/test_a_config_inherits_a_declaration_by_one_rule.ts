import {
  extendsSpecifiers,
  inheritDeclaration,
  jsconfigAllowsJavaScript,
} from "../../../../../packages/ttsc/src/internal/tsconfig";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { assert, path } from "../../internal/project-unit";

/**
 * Verifies the one rule by which `ttsc` and `@ttsc/unplugin` decide what a
 * config inherits (samchon/ttsc#3862, samchon/ttsc#3840).
 *
 * Both readers followed `extends` with a copy of the rule, and the copies gave
 * different answers for a `null` and for the name `jsconfig.json`.
 *
 * 1. Ask for an option and for a list under each arrangement of own and
 *    inherited declarations.
 * 2. Carry a cleared value through two configs, and count the bases asked.
 * 3. Ask which configs allow JavaScript by their name.
 * 4. Read each shape that an `extends` value can have.
 *
 * @evidence contracts/testing.md#behavioral-verification The rows call the exported rules that both readers call.
 * @evidence contracts/testing.md#independent-expectations Each answer is written out. It follows from mergeCompilerOptions, parseConfig and getDefaultCompilerOptions of TypeScript-Go.
 * @evidence contracts/testing.md#distinguishing-cases A null differs from an absent value, an option from a list, an own null from an inherited one, and a config that merges from one that stands alone.
 * @evidence contracts/testing.md#execution-ownership The unit computes in process and touches no file. The readers have units of their own over real configs.
 */
export function test_a_config_inherits_a_declaration_by_one_rule(): void {
  const ledger = new TestFailureLedger();

  // The own declaration, the bases with the last one first, and the answers
  // for an option and for a list.
  type Declared = string | null | undefined;
  for (const [own, bases, option, list] of [
    [undefined, [], undefined, undefined],
    ["own", ["base"], "own", "own"],
    [null, ["base"], null, null],
    [undefined, ["last", "first"], "last", "last"],
    [undefined, [undefined, "first"], "first", "first"],
    [undefined, [null, "first"], undefined, "first"],
    [undefined, ["last", null], "last", "last"],
    [undefined, [null], undefined, undefined],
    ["", ["base"], "", ""],
    [undefined, ["", "first"], "", ""],
  ] as [Declared, Declared[], Declared, Declared][])
    ledger.row(`${String(own)} over ${bases.map(String).join()}`, () => {
      assert.equal(inheritDeclaration(own, bases, "option"), option);
      assert.equal(inheritDeclaration(own, bases, "list"), list);
    });

  ledger.row("a null hides from its direct consumer alone", () => {
    const cleared = inheritDeclaration<string>(null, ["base"], "option");
    const direct = inheritDeclaration<string>(
      undefined,
      [cleared, "sibling"],
      "option",
    );
    assert.equal(direct, undefined);
    assert.equal(
      inheritDeclaration<string>(undefined, [direct, "sibling"], "option"),
      "sibling",
    );
  });

  ledger.row("no base is asked behind the one that decides", () => {
    const asked: string[] = [];
    function* bases(): Generator<string | null | undefined> {
      for (const [name, declared] of [
        ["silent", undefined],
        ["cleared", null],
        ["value", "value"],
        ["hidden", "hidden"],
      ] as const) {
        asked.push(name);
        yield declared;
      }
    }
    inheritDeclaration("own", bases(), "option");
    assert.deepEqual(asked.splice(0), []);
    inheritDeclaration(undefined, bases(), "option");
    assert.deepEqual(asked.splice(0), ["silent", "cleared"]);
    inheritDeclaration(undefined, bases(), "list");
    assert.deepEqual(asked, ["silent", "cleared", "value"]);
  });

  // The own `allowJs`, then the answer in a merge and the one alone.
  for (const [declared, merged, alone] of [
    [undefined, true, true],
    [null, false, true],
    [false, false, false],
    [true, false, false],
    ["true", false, false],
  ] as const)
    ledger.row(`jsconfig.json with allowJs ${String(declared)}`, () => {
      const file = path.resolve("project", "jsconfig.json");
      assert.equal(jsconfigAllowsJavaScript(file, declared, true), merged);
      assert.equal(jsconfigAllowsJavaScript(file, declared, false), alone);
    });
  for (const name of ["tsconfig.json", "jsconfig.base.json", "JSCONFIG.json"])
    ledger.row(`${name} has no default`, () => {
      const file = path.resolve("jsconfig.json", name);
      assert.equal(jsconfigAllowsJavaScript(file, undefined, false), false);
    });

  for (const [extended, expected] of [
    [undefined, []],
    [null, []],
    [{ 0: "./a" }, []],
    ["./a", ["./a"]],
    [
      ["./a", 1, null, "./b", ["./c"]],
      ["./a", "./b"],
    ],
  ] as const)
    ledger.row(`extends ${JSON.stringify(extended)}`, () =>
      assert.deepEqual(extendsSpecifiers(extended), expected),
    );

  ledger.throwIfFailed("a config inherits otherwise than the compiler's");
}
