package graph

import (
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestSignaturesEndWhereTheOwnBodyOpens verifies that the outline of a
// declaration ends at its own body, whatever stands before it.
//
// The first object, array, block or class expression anywhere below the
// declaration ended the outline, so that of `@Mark({...}) class A` stopped inside
// the decorator and that of `function f(o = {})` at the default value
// (samchon/ttsc#3839).
//
//  1. Load a Program whose heads hold such an expression in a decorator, a
//     default parameter and a heritage clause, beside heads without one.
//  2. Project the graph from the loaded text, and require each signature whole.
//  3. Require none where no body opens: for a scalar value, an overload, an
//     interface and an enum.
//
// @evidence contracts/testing.md#behavioral-verification NewDump projects the graph that Build made of one loaded Program, and the signatures are those of the wire.
// @evidence contracts/testing.md#independent-expectations Each signature is the authored text up to the brace, arrow or literal that opens the body, written out by hand.
// @evidence contracts/testing.md#distinguishing-cases Every kind with a body of its own stands with a body-like expression in its head: class, method, field, parameter property, function, function expression and arrow. A decorated field without a body in its value must have no signature, and an empty class one.
// @evidence contracts/testing.md#execution-ownership A temporary project and its Program stay in this Go test process. The outlines of object members belong to TestObjectLiteralMembersRideOnTheSnapshot.
func TestSignaturesEndWhereTheOwnBodyOpens(t *testing.T) {
  t.Setenv(driver.LinkedPluginsEnv, "")
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), fixtureTSConfig)
  writeFile(t, filepath.Join(root, "src", "main.ts"), `declare function Mark(options: object): any;
class Base<T> {}

@Mark({ name: "a" })
export class Marked extends Base<{ id: string }> {
  @Mark({ kind: "scalar" })
  public label = "x";

  @Mark([1])
  public options = { deep: true };

  public constructor(public readonly box = { size: 1 }) {
    super();
  }

  @Mark({ kind: "method" })
  public run(input = { speed: 1 }): void {
    void input;
  }
}
export class Mixed extends (class { value = 1; }) {
  public size = 1;
}
export function defaults(options = { port: 1 }, list = [1]): void {
  void options;
}
export declare function ambient(value: string): void;
export const bound = function (options = {}) { return options; };
export const arrow = (options = {}) => options;
export const called = Mark({ a: 1 });
export const scalar = 1;
export interface Shape { run(): void }
export enum Color { Red = 1 }
`)
  program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{})
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("load project: %v %v", err, diagnostics)
  }
  defer func() { _ = program.Close() }()
  dump, err := NewDump(Build(program), root, "tsconfig.json", nil, SourceTexts(program), DumpOrigin{})
  if err != nil {
    t.Fatal(err)
  }
  signatures := map[string]string{}
  for _, node := range dump.Nodes {
    signatures[node.ID] = node.Signature
  }
  for id, want := range map[string]string{
    "Base:class":              "class Base<T>",
    "Marked:class":            "@Mark({ name: \"a\" })\nexport class Marked extends Base<{ id: string }>",
    "Marked.label:variable":   "",
    "Marked.options:variable": "@Mark([1])\n  public options =",
    "Marked.box:variable":     "public readonly box =",
    "Marked.run:method":       "@Mark({ kind: \"method\" })\n  public run(input = { speed: 1 }): void",
    "Mixed:class":             "export class Mixed extends (class { value = 1; })",
    "defaults:function":       "export function defaults(options = { port: 1 }, list = [1]): void",
    "ambient:function":        "",
    "bound:variable":          "bound = function (options = {})",
    "arrow:variable":          "arrow = (options = {}) =>",
    "called:variable":         "called = Mark(",
    "scalar:variable":         "",
    "Shape:interface":         "",
    "Color:enum":              "",
  } {
    if got, found := signatures["src/main.ts#"+id]; !found || got != want {
      t.Errorf("signature of %s = %q (in the graph: %t), want %q", id, got, found, want)
    }
  }
}
