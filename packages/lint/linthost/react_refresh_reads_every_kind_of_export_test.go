package linthost

import (
  "encoding/json"
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestReactRefreshReadsEveryKindOfExport verifies react/only-export-components
// tells components from other values in every kind of export.
//
// Fast Refresh reloads the whole page when a module exports a component beside
// something else. The rule knows a component by its name and by the class or the
// expression behind it, so each of them needs a value that only resembles one.
//
//  1. Write a module for each export statement, initializer and option.
//  2. Give one source to every file name the rule accepts or skips.
//  3. Compare the reported texts, in order, and the message they share.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the registered rule on parsed text under an authored file name and returns its findings.
// @evidence contracts/testing.md#independent-expectations The source of eslint-plugin-react-refresh 0.5.8 decides each authored row, and what the compiler emits decides those of a namespace, where upstream reports more.
// @evidence contracts/testing.md#distinguishing-cases Each component stands beside a value of the same syntax with another name, wrapper or argument.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program or a React installation.
func TestReactRefreshReadsEveryKindOfExport(t *testing.T) {
  const (
    rule      = "react/only-export-components"
    component = "export const C = () => <a />; "
    plain     = "export function C() {} export const a = 1;"
    main      = "/virtual/main.tsx"
  )
  for _, row := range []struct {
    file, options, source, message string
    want                           []string
  }{
    {main, "", component + "export const a = 1; export let b; export function c() {} export default d;", reactRefreshNamedExportMessage, []string{"a", "b", "c", "d"}},
    {main, "", component + "export const { a } = b, [d] = e; export * as f from 'g'; export type G = 1; export interface H {}", reactRefreshNamedExportMessage, []string{"{ a }", "[d]"}},
    {main, "", component + "export const A$ = () => <a />, É = () => <a />, a1 = () => <a />, B_1 = () => <a />;", reactRefreshNamedExportMessage, []string{"A$", "É", "a1"}},
    {main, "", "export { a, B, c as default, type d, E as default }; export type { f } from 'g';", reactRefreshNamedExportMessage, []string{"a", "c"}},
    {main, "", "export class D {} export class E extends R { render() {} } export class f extends R { render() {} } export class G extends R { render = 1; } export class H { render() {} } export class I implements R { render() {} }", reactRefreshNamedExportMessage, []string{"D", "f", "G", "H", "I"}},

    // A name of an export list goes by the class or the variable behind it.
    {main, "", component + "const LIMIT = 3; export { LIMIT };", reactRefreshNamedExportMessage, []string{"LIMIT"}},
    {main, "", component + "class D {} export { D };", reactRefreshNamedExportMessage, []string{"D"}},
    {main, "", component + "const d = 1, F = () => <a />; class G extends R { render() {} } export { d as H, F as f, F as default, G as i };", reactRefreshNamedExportMessage, []string{"H", "f"}},
    {main, "", component + "const { D, e } = f; let g, H; interface I {} export { D, e, g, H, I };", reactRefreshNamedExportMessage, []string{"D", "e", "g"}},
    {main, "", "const D = 1; export { D } from 'e'; export const a = 1;", reactRefreshNamedExportMessage, []string{"a"}},

    // What the compiler erases is no export.
    {main, "", component + "export function g(): void; export function g() {}", reactRefreshNamedExportMessage, []string{"g"}},
    {main, "", component + "export declare const h: 1; export declare function i(): void; export declare class J {} export declare enum K {} export declare namespace L { const a: 1; }", "", nil},
    {main, "", "function B(): void; function B() {} export const e = 1;", reactRefreshLocalMessage, []string{"B"}},
    {main, "", "const A = () => <a />; export declare const b: 1;", reactRefreshNoExportMessage, []string{"A"}},
    {main, "", component + "export namespace N { export const a = 1; } export namespace O { export interface P {} namespace Q { type R = 1; } import S = N.a; } export namespace T.U { f(); } export namespace V {}", reactRefreshNamedExportMessage, []string{"N", "T"}},

    {main, "", component + "export const D = memo(E), F = React.memo(forwardRef(function G() {})), H = lazy(i), J = memo(k), L = memo(), M = other(N);", reactRefreshNamedExportMessage, []string{"J", "L", "M"}},
    {main, "", component + "export const D = a ? E : () => <b />, F = a ? G : 1, H = I, J = j, K = function l() {}, M = function () {};", reactRefreshNamedExportMessage, []string{"F", "J", "K"}},
    {main, "", component + "export const D = (memo(E) as any)!, F = memo`a`, G = other`a`, H = connect(a)(I);", reactRefreshNamedExportMessage, []string{"G", "H"}},
    {main, "", component + "export const Item = Menu.Item, D = Menu.item, E = Menu['Item'], F = G<H>, I = j<K>;", reactRefreshNamedExportMessage, []string{"D", "E", "I"}},
    {main, "", component + "export const D = (a, b, c) => 1, E = function (a, b, c) {}, F = (a, b) => 1, G = memo((a, b, c) => 1);", reactRefreshNamedExportMessage, []string{"D", "E"}},
    {main, `{"extraHOCs":["connect","styled"]}`, "export const D = connect(a)(E), F = styled.b`c`, g = 1;", reactRefreshNamedExportMessage, []string{"g"}},
    {main, "", component + "export const X = (createContext)(0), Y = React.createContext(0);", reactRefreshContextMessage, []string{"X", "Y"}},

    {main, "", "export default memo(A); export const b = 1;", reactRefreshNamedExportMessage, []string{"b"}},
    {main, "", "export default (function D() {}); export const a = 1;", reactRefreshNamedExportMessage, []string{"a"}},
    {main, "", component + "export default memo(b);", reactRefreshNamedExportMessage, []string{"memo(b)"}},
    {main, "", component + "export default { a: 1 };", reactRefreshNamedExportMessage, []string{"{ a: 1 }"}},
    {main, "", component + "export default Menu.Item;", reactRefreshNamedExportMessage, []string{"Menu.Item"}},
    {main, "", component + "export default (class D {});", reactRefreshNamedExportMessage, []string{"class D {}"}},
    {main, "", component + "export default 1;", reactRefreshNamedExportMessage, []string{"1"}},
    {main, "", "export default function () {}", reactRefreshAnonymousMessage, []string{"export default function () {}"}},
    {main, "", "export default (function () {});", reactRefreshAnonymousMessage, []string{"export default (function () {});"}},
    {main, "", "export default class {}", reactRefreshAnonymousMessage, []string{"export default class {}"}},
    {main, "", "export default () => <a />;", reactRefreshAnonymousMessage, []string{"export default () => <a />;"}},
    {main, "", "export default memo(() => <a />);", reactRefreshAnonymousMessage, []string{"export default memo(() => <a />);"}},

    {main, "", "export * from 'a'; export type * from 'b';", "This rule can't verify that export * only exports components.", []string{"export * from 'a';"}},
    {main, "", "const A = () => <a />; function B() {} const c = () => <a />; const D = 1; export const e = 1;", reactRefreshLocalMessage, []string{"A", "B"}},
    {main, "", "const A = memo(B); function C() {} function d() {} export type E = 1;", reactRefreshNoExportMessage, []string{"A", "C"}},

    {main, `{"allowConstantExport":true}`, component + "export const a = 'b', c = 1n, d = `e`, f = true, g = false, h = null, i = -1, j = `k${l}`, m = 2 * 3, n = (4 as const), o = {}, p = [], q = r();", reactRefreshNamedExportMessage, []string{"o", "p", "q"}},
    {main, `{"allowConstantExport":true}`, component + "export const a = /b/, c = typeof d, e = void 0, f = !g, h = delete i.j, k = 'l' in m;", "", nil},
    {main, `{"allowConstantExport":true}`, component + "export const a = b || c, d = b && c, e = b ?? c, f = (b, c), g = b = c, h = b += 1, i = ++b, j = b++;", reactRefreshNamedExportMessage, []string{"a", "d", "e", "f", "g", "h", "i", "j"}},
    {main, `{"allowConstantExport":true}`, component + "export default 1;", "", nil},
    {main, `{"allowConstantExport":true}`, component + "export default b || 1;", reactRefreshNamedExportMessage, []string{"b || 1"}},
    {main, `{"allowExportNames":["meta"]}`, component + "export const meta = {}; export function loader() {}", reactRefreshNamedExportMessage, []string{"loader"}},

    {"/virtual/main.jsx", "", plain, reactRefreshNamedExportMessage, []string{"a"}},
    {"/virtual/main.ts", "", plain, "", nil},
    {"/virtual/main.test.tsx", "", plain, "", nil},
    {"/virtual/main.spec.tsx", "", plain, "", nil},
    {"/virtual/main.cy.tsx", "", plain, "", nil},
    {"/virtual/main.stories.tsx", "", plain, "", nil},
    {"/virtual/Main.Stories.tsx", "", plain, reactRefreshNamedExportMessage, []string{"a"}},
    {"/virtual/main.js", "", "import R from 'react'; " + plain, "", nil},
    {"/virtual/main.js", `{"checkJS":true}`, "import R from 'react'; " + plain, reactRefreshNamedExportMessage, []string{"a"}},
    {"/virtual/main.js", `{"checkJS":true}`, "import R from 'preact'; " + plain, "", nil},
    // The compiler reads an extension in any case. The words before it are names.
    {"/virtual/App.TSX", "", plain, reactRefreshNamedExportMessage, []string{"a"}},
    {"/virtual/App.JSX", "", plain, reactRefreshNamedExportMessage, []string{"a"}},
    {"/virtual/App.test.TSX", "", plain, "", nil},
    {"/virtual/App.TS", "", plain, "", nil},
    {"/virtual/App.JS", "", "import R from 'react'; " + plain, "", nil},
    {"/virtual/App.JS", `{"checkJS":true}`, "import R from 'react'; " + plain, reactRefreshNamedExportMessage, []string{"a"}},
    {"/virtual/App.JS", `{"checkJS":true}`, "import R from 'preact'; " + plain, "", nil},
    // The option adds `.js` files, as its page states. Upstream makes it take
    // the `.tsx` files without a React import away.
    {main, `{"checkJS":true}`, plain, reactRefreshNamedExportMessage, []string{"a"}},
  } {
    engine, err := newRuleSnapshotEngine(rule, json.RawMessage(row.options))
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseSourceText(t, row.file, row.source)}, nil) {
      got = append(got, row.source[finding.Pos:finding.End])
      if finding.Message != row.message {
        t.Errorf("%s %s on %q says %q, want %q", row.file, row.options, row.source, finding.Message, row.message)
      }
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s %s on %q reports %q, want %q", row.file, row.options, row.source, got, row.want)
    }
  }
}
