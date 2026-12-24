package graph

import (
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// Verifies named value uses survive their expression position.
//
// 1. Load isolated readers, destructuring and JSX properties with invocation and type-only controls.
// 2. Build checker-resolved relations from one TSX Program.
// 3. Require each actual reader and reject type-only, label and declaration-name dependencies.
// 4. Share one name between a value and a type, and require each use and export to reach the node it means.
//
// @evidence contracts/testing.md#behavioral-verification A name that is both a value and a type must give each use the node of its meaning and export both. Build must record accesses to num, Props.label and Color from every authored reader, while preserving call edges without duplicate accesses and excluding type-only syntax.
// @evidence contracts/testing.md#independent-expectations Each literal function body independently determines whether it reads the named module value or property. Expected relationships are authored pairs rather than a snapshot of the extractor's output.
// @evidence contracts/testing.md#distinguishing-cases Return, arithmetic, condition, array, object, shorthand, template, assignment, anonymous closure, destructured aliases/defaults/parameters, JSX and enum uses contrast declaration names, labels, shadowed locals, type queries and direct calls. Shared names cover either declaration order, `typeof`, import types, both heritage forms, a class that extends a plain constant, a destructured name and a namespace that have no node of their own, a library global and a class of a declaration file that the project augments. Existing tests own ordinary dotted and bracket access, dispatch and external leaves.
// @evidence contracts/testing.md#execution-ownership This Go unit owns a temporary TSX project, loads and closes its compiler Program and calls Build directly; no native binary, installed consumer or agent query is launched.
func TestValueReadsCoverExpressionPositions(t *testing.T) {
  t.Setenv(driver.LinkedPluginsEnv, "")
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"skipLibCheck":true,"strict":true,"target":"ES2022","module":"commonjs","jsx":"preserve"},"include":["src"]}`)
  writeFile(t, filepath.Join(root, "src", "main.tsx"), "declare global { namespace JSX { type Element = unknown; interface IntrinsicElements {} } }\n"+`export const num = 1;
export enum Color { Red }
export interface Props { label: number }
export function Badge(props: Props) { return null; }
export function asArgument() { return String(num); }
export function returned() { return num; }
export function added() { return num + 1; }
export function tested() { if (num) return 1; return 0; }
export function inArray() { return [num]; }
export function inObject() { return { key: num }; }
export function shorthand() { return { num }; }
export function inTemplate() { return `+"`${num}`"+`; }
export function assigned() { const copy = num; return copy; }
export function closure() { return () => num; }
export function dotted(props: Props) { return props.label; }
export function destructured(props: Props) { const { label } = props; return label; }
export function renamed(props: Props) { const { label: renamed = num } = props; return renamed; }
export function parameter({ label }: Props) { return label; }
export function jsxAttribute() { return <Badge label={1} />; }
export function enumMember() { return Color.Red; }
export function enumBracket() { return Color["Red"]; }
export function invoked() { return Badge({ label: 1 }); }
export function onlyTypes(value: typeof num): Props { return { label: value }; }
export type OnlyType = { [num]: typeof num };
export function shadowed() { const num = 2; return num; }
export function labels() { num: for (;;) { break num; } }
export type Price = { amount: number };
export const Price = { free: 0 };
export const Money = { zero: 0 };
export interface Money { amount: number }
export function readPrice() { return Price; }
export function takePrice(input: Price): void {}
export function readMoney() { return Money; }
export function takeMoney(input: Money): void {}
export function queryMoney(input: typeof Money): void {}
export function importMoney(input: import("./main").Money): void {}
export function importQueryMoney(input: typeof import("./main").Money): void {}
export class Coin implements Money { amount = 1; }
interface Shape { side: number }
const Shape = null as unknown as new () => Shape;
export class Square extends Shape {}
const Mixed = null as unknown as new () => Props;
export class Blend extends Mixed {}
export const { Bound } = { Bound: 1 };
export type Bound = { amount: number };
export function readBound() { return Bound; }
export function takeBound(input: Bound): void {}
export namespace Area { export const unit = 1; }
export interface Area { size: number }
export function readArea() { return Area; }
export function takeArea(input: Area): void {}
export function takeError(cause: Error): void {}
export function makeError() { return new Error("made"); }
export function takeLoaded(input: Loaded): void {}
export function makeLoaded() { return new Loaded(); }
declare global { interface Loaded { more: number } }
`)
  writeFile(t, filepath.Join(root, "src", "ambient.d.ts"), "declare class Loaded { size: number }\n")
  prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{})
  if err != nil {
    t.Fatal(err)
  }
  defer func() { _ = prog.Close() }()
  if len(diags) != 0 {
    t.Fatalf("unexpected diagnostics: %v", diags)
  }
  g := Build(prog)
  file := sourceFile(t, prog, "main.tsx").FileName()
  for _, reader := range []string{"asArgument", "returned", "added", "tested", "inArray", "inObject", "shorthand", "inTemplate", "assigned", "closure", "renamed"} {
    if !hasEdge(g, nodeID(string(file), reader, NodeFunction), nodeID(string(file), "num", NodeVariable), EdgeValueAccess) {
      t.Errorf("%s lost num read", reader)
    }
  }
  for _, reader := range []string{"dotted", "destructured", "renamed", "parameter", "jsxAttribute"} {
    if !hasEdge(g, nodeID(string(file), reader, NodeFunction), nodeID(string(file), "Props.label", NodeVariable), EdgeValueAccess) {
      t.Errorf("%s lost Props.label read", reader)
    }
  }
  for _, reader := range []string{"enumMember", "enumBracket"} {
    if !hasEdge(g, nodeID(string(file), reader, NodeFunction), nodeID(string(file), "Color", NodeEnum), EdgeValueAccess) {
      t.Errorf("%s lost enum read", reader)
    }
  }
  for _, reader := range []string{"onlyTypes", "shadowed", "labels"} {
    if hasEdge(g, nodeID(string(file), reader, NodeFunction), nodeID(string(file), "num", NodeVariable), EdgeValueAccess) {
      t.Errorf("%s invented num read", reader)
    }
  }
  if hasEdge(g, nodeID(string(file), "OnlyType", NodeTypeAlias), nodeID(string(file), "num", NodeVariable), EdgeValueAccess) {
    t.Error("type-literal computed name invented a runtime read")
  }
  from, to := nodeID(string(file), "invoked", NodeFunction), nodeID(string(file), "Badge", NodeFunction)
  if !hasEdge(g, from, to, EdgeValueCall) || hasEdge(g, from, to, EdgeValueAccess) {
    t.Error("direct invocation must retain only its call edge")
  }

  // A value and a type of one name are two nodes, and each use has one of them.
  library, ambient := "", ""
  for _, source := range prog.TSProgram.SourceFiles() {
    switch name := string(source.FileName()); {
    case strings.HasSuffix(name, "/lib.es5.d.ts"):
      library = name
    case strings.HasSuffix(name, "/ambient.d.ts"):
      ambient = name
    }
  }
  for _, use := range []struct {
    from       string
    fromKind   NodeKind
    file, name string
    kind       NodeKind
    other      NodeKind
    edge       EdgeKind
  }{
    {"readPrice", NodeFunction, string(file), "Price", NodeVariable, NodeTypeAlias, EdgeValueAccess},
    {"takePrice", NodeFunction, string(file), "Price", NodeTypeAlias, NodeVariable, EdgeTypeRef},
    {"readMoney", NodeFunction, string(file), "Money", NodeVariable, NodeInterface, EdgeValueAccess},
    {"takeMoney", NodeFunction, string(file), "Money", NodeInterface, NodeVariable, EdgeTypeRef},
    {"queryMoney", NodeFunction, string(file), "Money", NodeVariable, NodeInterface, EdgeTypeRef},
    {"importMoney", NodeFunction, string(file), "Money", NodeInterface, NodeVariable, EdgeTypeRef},
    {"importQueryMoney", NodeFunction, string(file), "Money", NodeVariable, NodeInterface, EdgeTypeRef},
    {"Coin", NodeClass, string(file), "Money", NodeInterface, NodeVariable, EdgeHeritage},
    {"Square", NodeClass, string(file), "Shape", NodeInterface, NodeVariable, EdgeHeritage},
    {"Square", NodeClass, string(file), "Shape", NodeVariable, NodeInterface, EdgeValueAccess},
    {"Blend", NodeClass, string(file), "Mixed", NodeVariable, NodeInterface, EdgeHeritage},
    {"takeBound", NodeFunction, string(file), "Bound", NodeTypeAlias, NodeVariable, EdgeTypeRef},
    {"takeArea", NodeFunction, string(file), "Area", NodeInterface, NodeVariable, EdgeTypeRef},
    {"takeError", NodeFunction, library, "Error", NodeInterface, NodeVariable, EdgeTypeRef},
    {"makeError", NodeFunction, library, "Error", NodeVariable, NodeInterface, EdgeValueCall},
    {"takeLoaded", NodeFunction, string(file), "Loaded", NodeInterface, NodeClass, EdgeTypeRef},
    {"makeLoaded", NodeFunction, ambient, "Loaded", NodeClass, NodeInterface, EdgeValueCall},
  } {
    from := nodeID(string(file), use.from, use.fromKind)
    if !hasEdge(g, from, nodeID(use.file, use.name, use.kind), use.edge) || hasEdge(g, from, nodeID(use.file, use.name, use.other), use.edge) {
      t.Errorf("%s: %s edge does not reach only the %s %s", use.from, use.edge, use.kind, use.name)
    }
  }
  // A destructured name and a namespace have no node, and the type is not theirs.
  for from, to := range map[string]string{
    "readBound": nodeID(string(file), "Bound", NodeTypeAlias),
    "readArea":  nodeID(string(file), "Area", NodeInterface),
  } {
    if hasEdge(g, nodeID(string(file), from, NodeFunction), to, EdgeValueAccess) {
      t.Errorf("%s: a value read reaches the type %s", from, to)
    }
  }
  for _, exported := range []struct {
    name string
    kind NodeKind
    want bool
  }{
    {"Price", NodeTypeAlias, true}, {"Price", NodeVariable, true},
    {"Money", NodeInterface, true}, {"Money", NodeVariable, true},
    {"Shape", NodeInterface, false}, {"Shape", NodeVariable, false},
  } {
    id := nodeID(string(file), exported.name, exported.kind)
    if node := g.Nodes[id]; node == nil || node.Exported != exported.want || hasEdge(g, moduleID(string(file)), id, EdgeExports) != exported.want {
      t.Errorf("%s %s: exported is not %v", exported.kind, exported.name, exported.want)
    }
  }
}
