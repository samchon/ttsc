package linthost

import (
  "path"
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestTypeScriptRulesAcceptWhatTheirDocumentationAccepts verifies rules of
// written syntax on the forms their documentation lists and on the nearest
// silent ones (samchon/ttsc#2742, #2759, #2760).
//
// An advice that does not compile, a type that is written around the function,
// a list in natural order and `new Promise<void>()` are the cases that a check of
// one node or a list of names misses.
//
//  1. Run each rule on its reported forms and on their twins.
//  2. Require the exact text of every finding, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed source and returns its findings.
// @evidence contracts/testing.md#independent-expectations Every row is an authored literal decided by the rule's documentation.
// @evidence contracts/testing.md#distinguishing-cases Each reported form stands beside a silent one that differs in one modifier, one annotation or one position.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestTypeScriptRulesAcceptWhatTheirDocumentationAccepts(t *testing.T) {
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {"class-literal-property-style", "class A { get a() { return 1n; } get [Symbol.toStringTag]() { return 'a'; } get ['b']() { return null; } get #c() { return true; } }", []string{"get a() { return 1n; }", "get [Symbol.toStringTag]() { return 'a'; }", "get ['b']() { return null; }", "get #c() { return true; }"}},
    {"class-literal-property-style", "class A extends B { override get a() { return 1; } get b() { return 1; } set ['b'](c) {} get [d]() { return 1; } set [d](c) {} get #e() { return 1; } set #e(c) {} get f() { return [1]; } }", nil},
    {"class-literal-property-style", "class A { get [b]() { return 1; } set [c](d) {} }", []string{"get [b]() { return 1; }"}},
    // The page of the rule counts a negative number as a literal against upstream.
    {"class-literal-property-style", "class A { get a() { return ('b'); } get c() { return (-(1)); } get d() { return (e); } }", []string{"get a() { return ('b'); }", "get c() { return (-(1)); }"}},

    {"explicit-function-return-type", "const a = { b() {} }; const c: D = { e: 1 }, f = [{ g() {} }]; function h() { return () => 1; } function i() { return { j() {} }; } class K { l() { return function () {}; } }", []string{"b() {}", "g() {}", "function h() { return () => 1; }", "function i() { return { j() {} }; }", "j() {}", "l() { return function () {}; }"}},
    {"explicit-function-return-type", "const a: A = { b() {}, c: { d() {} } }; const e = { f() {} } as A, g = <A>{ h() {} }, i = ({ j() {} }) satisfies A; k({ l() {} }); new M({ n() {} }); class O { p: A = { q() {} }; }", nil},
    {"explicit-function-return-type", "function a(): A { return { b() {} }; } const c = (): A => ({ d() {} }); function e(f: A = { g() {} }): void {}", nil},
    {"explicit-function-return-type", "function a() { return (): void => {}; } function b() { return () => (): void => {}; } class C { d() { return (function (): void {}); } }", nil},

    {"no-invalid-void-type", "let a: void; function b(this: void, c: (void)) {} type D = void; type E = string | void; f<void>(); type G<T extends void> = [void]; interface H { i: void } type J = Promise<string | void> | void;", []string{"void", "void", "void", "void", "void", "void", "void", "void", "void", "void", "void"}},
    {"no-invalid-void-type", "function a(): void {} type B = () => (void); interface C { d(): void; [e: string]: void } new Promise<void>(f); new Map<string, void>(); type G = H<void>; class I<T = void> extends J<void> {} type K = void | never | Promise<void>; void 0;", nil},
    {"no-invalid-void-type", "function a(): void; function a(b: 1): 1; function a(b?: 1): 1 | void {} class C { d(): void; d(b?: 1): Promise<1 | void> | void {} }", nil},
    {"no-invalid-void-type", "function a(): void; function b(): 1 | void {} class C { static d(): void; d(): 1 | void {} }", []string{"void", "void"}},

    {"explicit-member-accessibility", "class A { constructor(readonly b, c) {} } class D { public constructor(override e) {} f; static g() {} set h(i) {} }", []string{"constructor(readonly b, c) {}", "readonly b", "override e", "f;", "static g() {}", "set h(i) {}"}},
    {"explicit-member-accessibility", "class A { public constructor(private readonly b, protected c, d) {} #e; private static f() {} static {} } const g = { h() {}, get i() { return 1; } };", nil},

    {"no-array-for-each", "a.forEach(f); a?.b.forEach(f); (c.forEach)(f);", []string{"a.forEach(f)", "a?.b.forEach(f)", "(c.forEach)(f)"}},
    {"no-array-for-each", "React.Children.forEach(a, f); Effect.forEach(a, f); R.forEach(f, a); forEach(f); a.forEach; a.map(f);", nil},
    {"no-explicit-any", "let a: any; let b = c as any[]; type D<T = any> = keyof any;", []string{"any", "any", "any", "any"}},
    {"no-explicit-any", "let any: unknown; any.any; type A = 'any'; type B = C.any;", nil},
    {"no-non-null-assertion", "a!; a!.b; a[0]!();", []string{"a!", "a!", "a[0]!"}},
    {"no-non-null-assertion", "let a!: B; !a; a != b; a?.b; class C { d!: E }", nil},
    {"parameter-properties", "class A { constructor(private a, readonly b = 1, override c) {} }", []string{"private a", "readonly b = 1", "override c"}},
    {"parameter-properties", "class A { constructor(a, b?: C, ...d) {} e(f) {} private g; }", nil},
    {"method-signature-style", "interface A { b(): void; } type C = { d?(): 1 };", []string{"b(): void;", "d?(): 1"}},
    {"method-signature-style", "interface A { b: () => void; get c(): 1; set c(d); (): void; new (): A } class E { f() {} } const g = { h() {} };", nil},
    {"prefer-enum-initializers", "enum A { B, C = 1, 'D' }", []string{"B", "'D'"}},
    {"prefer-enum-initializers", "enum A { B = 1, C = f() } enum D {}", nil},
    {"prefer-literal-enum-member", "enum A { B = 1, C = B, D = 1 << 2, E = f(), F = `a${b}`, G = -b }", []string{"B", "1 << 2", "f()", "`a${b}`", "-b"}},
    {"prefer-literal-enum-member", "enum A { B, C = 1, D = 'd', E = `e`, F = -1, G = +1, H = (2) }", nil},
    {"consistent-type-assertions", "<A>b; b as A; b satisfies A; <const>'c'; b!;", []string{"<A>b", "<const>'c'"}},
    {"consistent-type-definitions", "type A = { b: 1 }; type C = {} | D; type E = D & { f: 1 }; type G = () => void; type H = { [I in J]: 1 }; interface K {}", []string{"type A = { b: 1 };"}},

    {"sort-type-constituents", "type A = 10 | 2; type B = b | A; type C = B & A | D; type E = x10 | x9;", []string{"10 | 2", "b | A", "B & A", "x10 | x9"}},
    {"sort-type-constituents", "type A = 1 | 2 | 10; type B = a | B | c; type C = A & B | D; type E = x9 | x10 | x10a; type F = x1 | X01; type G = a | ab;", nil},
  } {
    engine, err := newRuleSnapshotEngine("typescript/"+row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTS(t, row.source)}, nil) {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }
}

// TestConsistentTypeExportsReadsTheExportedSymbols verifies the rule judges an
// exported name by what it stands for, wherever it is declared
// (samchon/ttsc#2742).
//
//  1. Load one Program with a module of types, one of values and one user file
//     per row.
//  2. Require the reported export declarations of every user file.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on files of a real Program with its checker.
// @evidence contracts/testing.md#independent-expectations The authored declarations decide which names have a value.
// @evidence contracts/testing.md#distinguishing-cases Local, imported and re-exported types stand beside classes, written type exports, merged names and unresolved ones.
// @evidence contracts/testing.md#execution-ownership One Program over texts in memory serves all rows; no command or project folder takes part.
func TestConsistentTypeExportsReadsTheExportedSymbols(t *testing.T) {
  runBesideOthers(t)
  rows := map[string]struct {
    source string
    want   []string
  }{
    "local.ts":    {"interface A {} type B = 1; const c = 1; export { A, B as D }; export { A as E, c };", []string{"export { A, B as D };", "export { A as E, c };"}},
    "imported.ts": {"import { T } from './types'; export { T };", []string{"export { T };"}},
    "again.ts":    {"export { T } from './types'; export * from './types'; export * as n from './types';", []string{"export { T } from './types';", "export * from './types';", "export * as n from './types';"}},
    "values.ts":   {"export class C {} export type V = 1;", nil},
    "silent.ts":   {"import { C } from './values'; interface M {} const M = 1; enum E {} export { C, M, E }; export * from './values'; export { C as F } from './values';", nil},
    "written.ts":  {"import type { T } from './types'; import { C } from './values'; export type { T }; export { type T as U, C }; export type * from './types'; export {};", nil},
    "nothing.ts":  {"export * from './empty';", nil},
    "missing.ts":  {"export { X } from './nowhere'; export * from './nowhere'; export { Y } from './types';", nil},
  }
  files := map[string]string{
    "tsconfig.json": `{"compilerOptions":{"module":"commonjs","strict":true,"target":"ES2022","types":[]},"files":["types.ts","empty.ts","nothing.ts","local.ts","imported.ts","again.ts","values.ts","silent.ts","written.ts","missing.ts"]}`,
    "types.ts":      "export interface T {}\n",
    "empty.ts":      "export {};\n",
  }
  for name, row := range rows {
    files[name] = row.source
  }
  program, _, err := loadMemoryProgram(t, memoryProjectRoot(t), files, loadProgramOptions{forceNoEmit: true, needsRuleChecker: true})
  if err != nil || program == nil || program.checker == nil {
    t.Fatalf("load: program %v, error %v", program != nil, err)
  }
  defer program.close()
  engine, err := newRuleSnapshotEngine("typescript/consistent-type-exports", nil)
  if err != nil {
    t.Fatal(err)
  }
  judged := 0
  for _, file := range program.userSourceFiles() {
    row, ok := rows[path.Base(string(file.FileName()))]
    if !ok {
      continue
    }
    judged++
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{file}, program.checker) {
      got = append(got, file.Text()[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%q reports %q, want %q", row.source, got, row.want)
    }
  }
  if judged != len(rows) {
    t.Errorf("the Program holds %d of %d files", judged, len(rows))
  }
  recordBehavioralWitness(t, "typescript/consistent-type-exports", behavioralWitnessChecker)
}
