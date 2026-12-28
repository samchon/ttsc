package evidence

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  "sort"
  "strings"
  "testing"
)

/**
 * Verifies TypeScript materialization: type, property, and every documented
 * callable form receive stable public identities.
 *
 * Function syntax is deliberately broader than FunctionDeclaration. The
 * negative twins exclude accessors, private/protected members, and
 * non-exported classes.
 *
 *  1. Parse all supported and adjacent unsupported declaration forms.
 *  2. Collect the target and the kind of every unit.
 *  3. Assert the exact public identity set.
 *
 * @evidence contracts/testing.md#behavioral-verification scanTypeScriptInventory is called on one parsed file and the sorted list of unit targets with their kinds must equal an authored literal list of 30 entries covering interface and object-type members, function declarations and callable consts, class instance/static/field members, namespaces including a dotted one, and a nested class.
 * @evidence contracts/testing.md#independent-expectations The expected list is authored from the contract that every documented callable form and every public member has a stable public address. Absent from it, and therefore asserted absent, are the get accessor, the protected and private members and the non-exported class Internal. The mutable arrow export `mutable` is present, because a mutable variable is still a public property unit; it is not a negative case.
 * @evidence contracts/testing.md#distinguishing-cases Positive forms (declaration, arrow, function expression, parenthesized, as-asserted, satisfies, mutable let, instance/static/field callables, declared function-typed fields) sit beside negatives (accessor, protected, private, non-exported class). Each entry names its kind, so a callable read as a property fails too.
 * @evidence contracts/testing.md#execution-ownership TestTypeScriptMaterializesEveryDocumentedCallableForm runs as a Go unit entry in the native package. scanTypeScriptInventory executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestTypeScriptMaterializesEveryDocumentedCallableForm(t *testing.T) {
  source := `
export interface Shape {
  width: number;
  draw(): void;
}
export type Options = {
  enabled: boolean;
  run(): void;
};
export function declared(): void {}
export const arrow = (): void => {};
export const expression = function (): void {};
export const parenthesized = (() => {});
export const asserted = (() => {}) as () => void;
export const satisfied = (() => {}) satisfies () => void;
export let mutable = (): void => {};
export class Service {
  run(): void {}
  static create(): void {}
  handler = (): void => {};
  static factory = function (): void {};
  declare callback: () => void;
  declare wrapped: (() => void);
  declare static provider: () => void;
  protected hidden(): void {}
  private secret = (): void => {};
  get value(): number { return 1; }
}
export namespace Api {
  export function fetch(): void {}
  export const send = (): void => {};
  export class Client {
    connect(): void {}
    static open(): void {}
  }
}
export namespace Outer.Inner {
  export const nested = (): void => {};
}
class Internal {
  method(): void {}
}
`
  absolute := testSourcePath("api.ts")
  file := shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: absolute},
    source,
    shimcore.ScriptKindTS,
  )
  inventory := scanTypeScriptInventory("src/api.ts", file)
  targets := []string{}
  for _, unit := range inventory.Units {
    targets = append(targets, unit.Target+" "+unit.Symbol)
  }
  sort.Strings(targets)
  want := []string{
    "Api type",
    "Api.Client type",
    "Api.Client.open function",
    "Api.Client.prototype.connect function",
    "Api.fetch function",
    "Api.send function",
    "Options type",
    "Options.enabled property",
    "Options.run function",
    "Outer type",
    "Outer.Inner type",
    "Outer.Inner.nested function",
    "Service type",
    "Service.create function",
    "Service.provider function",
    "Service.factory function",
    "Service.prototype.callback function",
    "Service.prototype.handler function",
    "Service.prototype.run function",
    "Service.prototype.wrapped function",
    "Shape type",
    "Shape.draw function",
    "Shape.width property",
    "arrow function",
    "asserted function",
    "declared function",
    "expression function",
    "mutable property",
    "parenthesized function",
    "satisfied function",
  }
  sort.Strings(want)
  if strings.Join(targets, "\n") != strings.Join(want, "\n") {
    t.Fatalf("TypeScript targets:\n%s\nwant:\n%s", strings.Join(targets, "\n"), strings.Join(want, "\n"))
  }
}
