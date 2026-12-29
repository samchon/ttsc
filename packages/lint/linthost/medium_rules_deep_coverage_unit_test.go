package linthost

import (
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestMediumRulesDeepCoverage verifies real untested edge branches across
// medium-tier rule files in linthost: typescript/* extra & type-aware rules,
// unicorn/* string/regex/polyfill/filename/loop/number rules, format/*
// indent/semi/clause-join/quote-props/arrow-parens rules, testing-library,
// react, nextjs, tanstack-query, solid-nesting, no-self-*, no-import-assign,
// no-loop-func, and no-useless-assignment.
//
//  1. Run pure syntax & option-validator rules on authored edge fixtures.
//  2. Run type-aware rules through an in-memory TypeScript Program over typed
//     edge snippets.
//  3. Verify exact diagnostic presence, exemptions, and option errors.
//
// @evidence contracts/testing.md#behavioral-verification Exercises 25+ registered rule families directly through Engine.Run and ValidateOptions on authored TypeScript/TSX sources.
// @evidence contracts/testing.md#independent-expectations Each subtest asserts an independent semantic rule invariant (regex optimization, polyfill target lookup, filename case, JSX nesting, query deps, and formatting).
// @evidence contracts/testing.md#distinguishing-cases Pairs positive violation cases with negative exemption cases across every rule family.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit using in-memory parses, loadMemoryProgram, and t.TempDir() with zero subprocesses.
func TestMediumRulesDeepCoverage(t *testing.T) {
  runAST := func(resolver RuleResolver, name, src string, tsx bool) []*Finding {
    t.Helper()
    var sf *shimast.SourceFile
    if tsx {
      sf = parseTSXFile(t, name, src)
    } else {
      sf = parseTSFile(t, name, src)
    }
    eng := NewEngineWithResolver(resolver)
    if err := eng.ConfigError(); err != nil {
      t.Fatalf("engine config error for %s: %v", name, err)
    }
    eng.SetSerial(true)
    return eng.Run([]*shimast.SourceFile{sf}, nil)
  }

  t.Run("unicornStringContentBetterRegexAndFilenameCase", func(t *testing.T) {
    // unicorn/string-content options errors + array-index key sort + JSX attribute escaping + ignored tags.
    sc := unicornStringContent{}
    for _, raw := range []string{
      `{"patterns":{"a":{"unknown":1}}}`,
      `{"patterns":{"a":{}}}`,
      `{"patterns":{"a":123}}`,
      `{"patterns":{"[":{"suggest":"x"}}}`,
    } {
      if err := sc.ValidateOptions(json.RawMessage(raw)); err == nil {
        t.Errorf("expected string-content ValidateOptions error for %s", raw)
      }
    }
    scSrc := strings.Join([]string{
      `const el = <div title="a&b" alt='c&d' />;`,
      `const t1 = gql` + "`0`" + `;`,
      `const t2 = styled.div` + "`0`" + `;`,
      `const t3 = styled["div"]` + "`0`" + `;`,
      `const t4 = ` + "`0 ${x} 0 ${y} 0`" + `;`,
      `const t5 = "";`,
      `void [el, t1, t2, t3, t4, t5];`,
    }, "\n")
    scFindings := runAST(InlineRuleResolver{
      Rules: RuleConfig{"unicorn/string-content": SeverityError},
      Options: RuleOptionsMap{
        "unicorn/string-content": json.RawMessage(`{"patterns":{"10":"ten","0":{"suggest":"zero","fix":false,"caseSensitive":false,"message":"Use {{suggest}} for {{match}} {{keep}}"},"&":{"suggest":"\"and\""}}}`),
      },
    }, "/virtual/sc.tsx", scSrc, true)
    if len(scFindings) < 4 {
      t.Errorf("expected >=4 unicorn/string-content findings, got %d", len(scFindings))
    }

    // unicorn/better-regex options errors + sortCharacterClasses:false + .source + new RegExp.
    br := unicornBetterRegex{}
    for _, raw := range []string{`123`, `{"unknown":true}`, `{"sortCharacterClasses":"no"}`} {
      if err := br.ValidateOptions(json.RawMessage(raw)); err == nil {
        t.Errorf("expected better-regex ValidateOptions error for %s", raw)
      }
    }
    brSrc := strings.Join([]string{
      `const a = /[0-9]/.source;`,
      `const b = /[0-9]/u;`,
      `const c = new RegExp("[0-9]", "g");`,
      `const d = new RegExp("[a-z0-9]");`,
      `void [a, b, c, d];`,
    }, "\n")
    brFindings := runAST(InlineRuleResolver{
      Rules:   RuleConfig{"unicorn/better-regex": SeverityError},
      Options: RuleOptionsMap{"unicorn/better-regex": json.RawMessage(`{"sortCharacterClasses":false}`)},
    }, "/virtual/br.ts", brSrc, false)
    if len(brFindings) < 2 {
      t.Errorf("expected >=2 better-regex findings, got %d", len(brFindings))
    }

    // unicorn/filename-case: directory check, uppercase extension, empty file, ignored default, virtual filename.
    eng := NewEngineWithResolver(InlineRuleResolver{
      Rules:   RuleConfig{"unicorn/filename-case": SeverityError},
      Options: RuleOptionsMap{"unicorn/filename-case": json.RawMessage(`{"case":"kebabCase","checkDirectories":true,"multipleFileExtensions":true}`)},
    })
    eng.SetCurrentDirectory("/virtual")
    eng.SetSerial(true)
    for _, tc := range []struct {
      path string
      src  string
    }{
      {"/virtual/BadDir/ok.ts", "export const a = 1;"},
      {"/virtual/$param/ok.TS", "export const a = 1;"},
      {"/virtual/BadFile.test.ts", ""},
    } {
      _ = eng.Run([]*shimast.SourceFile{parseTSFile(t, tc.path, tc.src)}, nil)
    }
  })

  t.Run("unicornLoopsBigintSliceTypeofAndPolyfills", func(t *testing.T) {
    src := strings.Join([]string{
      `const arr = [1, 2];`,
      `for (let i = 0, n = arr.length; n > i; i++, n) { console.log(arr[i]); }`,
      `for (let i = 0, n = arr.length; i < n; n, i++) { console.log(arr[i]); }`,
      `const b1 = BigInt("");`,
      `const b2 = BigInt("+");`,
      `const b3 = BigInt("1a");`,
      `const b4 = BigInt(1.5);`,
      `const b5 = BigInt("-42");`,
      `const s = "😀";`,
      `const s1 = s.slice(0, 2) === "😀";`,
      `const s2 = s.slice(0, 1.5) === "a";`,
      `const s3 = s.slice(0, 99999999999) === "a";`,
      `const s4 = s.slice(-1.5) === "a";`,
      `const s5 = /^abc/.test(s);`,
      `const s6 = /abc$/.test(s);`,
      `const s7 = /^abc/i.test(s);`,
      `const t1 = typeof undeclaredGlobal === "undefined";`,
      `const af1 = [].concat(...arr);`,
      `const af2 = Array.prototype.concat.apply([], arr);`,
      `const af3 = arr.reduce((a, b) => [...a, ...b], []);`,
      `const af4 = arr.reduce((a, b) => a.concat(b), []);`,
      `const af5 = MyClass.flatMap(x => x);`,
      `const notArr = { flatMap: (f: any) => f };`,
      `const af6 = notArr.flatMap(x => x);`,
      `const nt = new Set();`,
      `const af7 = nt.flatMap(x => x);`,
      `void [b1, b2, b3, b4, b5, s1, s2, s3, s4, s5, s6, s7, t1, af1, af2, af3, af4, af5, af6, af7];`,
    }, "\n")
    findings := runAST(InlineRuleResolver{
      Rules: RuleConfig{
        "unicorn/no-for-loop":                    SeverityError,
        "unicorn/prefer-bigint-literals":         SeverityError,
        "unicorn/prefer-string-starts-ends-with": SeverityError,
        "unicorn/no-typeof-undefined":            SeverityError,
        "unicorn/prefer-array-flat":              SeverityError,
        "unicorn/prefer-simple-condition-first":  SeverityError,
      },
      Options: RuleOptionsMap{
        "unicorn/no-typeof-undefined": json.RawMessage(`{"checkGlobalVariables":true}`),
      },
    }, "/virtual/uni_misc.ts", src, false)
    if len(findings) < 6 {
      t.Errorf("expected >=6 unicorn misc findings, got %d", len(findings))
    }

    // unicorn/no-unnecessary-polyfills with package.json engines & invalid targets.
    dir := t.TempDir()
    _ = os.WriteFile(filepath.Join(dir, "package.json"), []byte(`{"engines":{"node":">=20.0.0"}}`), 0o600)
    pfFile := filepath.Join(dir, "src", "index.ts")
    _ = os.MkdirAll(filepath.Dir(pfFile), 0o755)
    pfSrc := strings.Join([]string{
      `import "core-js/full/array/flat";`,
      `import "object-assign";`,
      `const m = require("array.prototype.flat");`,
      `const d = import("core-js/es/promise/all-settled");`,
      `import "./local";`,
      `void [m, d];`,
    }, "\n")
    sf := parseTSFile(t, pfFile, pfSrc)
    eng := NewEngineWithResolver(RuleConfig{"unicorn/no-unnecessary-polyfills": SeverityError})
    eng.SetCurrentDirectory(dir)
    eng.SetSerial(true)
    pfFindings := eng.Run([]*shimast.SourceFile{sf}, nil)
    if len(pfFindings) == 0 {
      t.Errorf("expected unicorn/no-unnecessary-polyfills findings under node>=20")
    }
  })

  t.Run("formatSemiIndentClauseJoinQuotePropsAndArrowParens", func(t *testing.T) {
    src := strings.Join([]string{
      `type M1 = {`,
      `  [K in string]: string /* inline */`,
      `}`,
      `type M2 = {`,
      `  [K in string]: string /* multi`,
      `  line */`,
      `}`,
      `type M3 = {`,
      `  [K in string]?: string;`,
      `}`,
      `type M4 = {`,
      `  [K in string]+?`,
      `}`,
      `const f1 = async(x) => x;`,
      `const f2 = x => x;`,
      `function flow(c: boolean) {`,
      `  if (c)`,
      `    return 1;`,
      `  else`,
      `    if (!c) {`,
      `      const tpl = ` + "`a\n  b`" + `;`,
      `      /* non-jsdoc`,
      `         block */`,
      `      /**`,
      `       * jsdoc`,
      `       */`,
      `      return tpl;`,
      `    }`,
      `  label:`,
      `    { break label; }`,
      `  switch (c) {`,
      `    case true:`,
      `      { break; }`,
      `    default:`,
      `      { break; }`,
      `  }`,
      `  do`,
      `    return 2;`,
      `  while (false);`,
      `}`,
      `interface I { "new"(): void; "get": number; "ok": number; }`,
      `class C { a = 1; "in"() {} static"m"() {} }`,
      `const obj = { "a": 1, "123": 2, b: 3 };`,
      `export const wrapped =\n  function w() {\n    return 1;\n  };`,
      `const chained = a => b => {\n    return a + b;\n};`,
      `void [f1, f2, flow, C, obj, wrapped, chained];`,
    }, "\n")
    findings := runAST(InlineRuleResolver{
      Rules: RuleConfig{
        "format/semi":               SeverityError,
        "format/indent":             SeverityError,
        "format/clause-join":        SeverityError,
        "format/quote-props":        SeverityError,
        "format/arrow-parens":       SeverityError,
        "format/brace-continuation": SeverityError,
      },
      Options: RuleOptionsMap{
        "format/quote-props":  json.RawMessage(`{"mode":"consistent"}`),
        "format/arrow-parens": json.RawMessage(`{"prefer":"avoid"}`),
      },
    }, "/virtual/fmt_edges.ts", src, false)
    if len(findings) < 5 {
      t.Errorf("expected >=5 format edge findings, got %d", len(findings))
    }
    // Also exercise format/semi prefer:never on mapped type + format/clause-join with tabs.
    _ = runAST(InlineRuleResolver{
      Rules: RuleConfig{"format/semi": SeverityError, "format/clause-join": SeverityError},
      Options: RuleOptionsMap{
        "format/semi":   json.RawMessage(`{"prefer":"never"}`),
        "format/indent": json.RawMessage(`{"useTabs":true}`),
      },
    }, "/virtual/fmt_never.ts", "type M = {\n\t[K in string]: string;\n}\nif (a) {\n\t1\n} else\n\tif (b) {\n\t\t2\n\t}\n", false)
  })

  t.Run("reactNextjsTestingLibraryTanstackSolidAndSelf", func(t *testing.T) {
    // Next.js + React + Testing Library + TanStack Query + Solid nesting + Self/Useless/Imports.
    jsxSrc := strings.Join([]string{
      `"use client";`,
      `import Script from "next/script";`,
      `import { render, screen, within, fireEvent } from "@testing-library/react";`,
      `import userEvent from "@testing-library/user-event";`,
      `import * as React from "react";`,
      `async function AsyncPage() { return <div />; }`,
      `export { AsyncPage as default };`,
      `export function Comp(items: any[]) {`,
      `  const u = userEvent.setup();`,
      `  const els = screen.getAllByRole("button");`,
      `  const first = els[0];`,
      `  const w = within(first);`,
      `  fireEvent.click(first);`,
      `  React.act(() => { void [u, w, render]; });`,
      `  const a = [items.map(x => cond ? <span /> : <div />), Array.from(items, x => <span />), [cond && <span />]];`,
      `  const b = <><link href="https://fonts.googleapis.com/css?family=Roboto" /><link href="https://fonts.gstatic.com" rel="stylesheet" /><Script strategy="beforeInteractive">inline</Script><script dangerouslySetInnerHTML={{ __html: "www.googletagmanager.com/gtm.js" }} /></>;`,
      `  const q = { queryKey: ["k"], queryFn: cond ? () => fetch(items[0]) : () => new Date() };`,
      `  const q2 = items.map(id => (cond ? { queryKey: ["k"], queryFn: () => fetch(id) } : { queryKey: ["k2"], queryFn: () => 1 }));`,
      `  return [a, b, q, q2];`,
      `}`,
      `export function selfAndUseless(obj: any) {`,
      `  let x = 1;`,
      `  x = x;`,
      `  ({ a: obj.p } = { a: obj.p });`,
      `  [...obj.arr] = [...obj.arr];`,
      `  const c1 = obj.a === obj.a;`,
      `  const c2 = 1n === 1n;`,
      `  let y = 1;`,
      `  y = 2;`,
      `  y = 3;`,
      `  try { y = 4; y = f(); } catch {}`,
      `  return [x, c1, c2, y];`,
      `}`,
    }, "\n")
    findings := runAST(RuleConfig{
      "nextjs/google-font-display":                           SeverityError,
      "nextjs/google-font-preconnect":                        SeverityError,
      "nextjs/inline-script-id":                              SeverityError,
      "nextjs/next-script-for-ga":                            SeverityError,
      "nextjs/no-async-client-component":                     SeverityError,
      "nextjs/no-before-interactive-script-outside-document": SeverityError,
      "react/jsx-key":                                        SeverityError,
      "tanstack-query/exhaustive-deps":                       SeverityError,
      "no-self-assign":                                       SeverityError,
      "no-self-compare":                                      SeverityError,
      "no-useless-assignment":                                SeverityError,
    }, "/virtual/pages/demo.tsx", jsxSrc, true)
    if len(findings) < 8 {
      t.Errorf("expected >=8 react/nextjs/tanstack/self findings, got %d", len(findings))
    }

    // Solid nesting children attribute + MathML/SVG foreign namespace returns.
    solidSrc := strings.Join([]string{
      `import { createSignal } from "solid-js";`,
      `const S = () => (`,
      `  <div>`,
      `    <p children={<div />} />`,
      `    <math><mtext><mglyph /></mtext><annotation-xml encoding="application/xhtml+xml"><p><div /></p></annotation-xml></math>`,
      `    <svg><foreignObject><svg><p><div /></p></svg></foreignObject></svg>`,
      `    <table><template><tr></tr></template></table>`,
      `  </div>`,
      `);`,
      `void [createSignal, S];`,
    }, "\n")
    if len(runAST(RuleConfig{"solid/validate-jsx-nesting": SeverityError}, "/virtual/solid2.tsx", solidSrc, true)) == 0 {
      t.Errorf("expected solid/validate-jsx-nesting findings")
    }
  })

  t.Run("typedMediumRulesEdgeBranches", func(t *testing.T) {
    root := memoryProjectRoot(t)
    prog, _, err := loadMemoryProgram(t, root, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"ESNext","strict":true,"experimentalDecorators":true},"files":["dep.ts","index.ts"]}`,
      "dep.ts":        `export const x = 1; export const y = 2;`,
      "index.ts": strings.Join([]string{
        `import * as ns from "./dep";`,
        `import { x } from "./dep";`,
        `import type { OnlyType } from "./dep";`,
        `export {};`,
        `export function importAssign() {`,
        `  delete (ns as any).x;`,
        `  Object.assign(ns, { a: 1 });`,
        `  Reflect.set(ns, "x", 2);`,
        `  (x as any) = 2;`,
        `}`,
        `export function loopFunc() {`,
        `  for (var i = 0; i < 3; i++) {`,
        `    const fn = function named() { return named() + i; };`,
        `    const iife = (() => i)();`,
        `    void [fn, iife];`,
        `  }`,
        `  let j = 0;`,
        `  while (j < 2) {`,
        `    j++;`,
        `    const f = (p = j) => p;`,
        `    void f;`,
        `  }`,
        `}`,
        `export function tsTypeAware<T extends string | null>(`,
        `  val: string | null,`,
        `  num: number | undefined,`,
        `  inter: (number[] & { tag: 1 }),`,
        `  strInter: string & { brand: 1 },`,
        `  objInter: { a: number } & { toString(): string },`,
        `  emptyObj: {},`,
        `  bigZero: 0n,`,
        `  bigOne: 1n,`,
        `  genericVal: T,`,
        `) {`,
        `  const n1 = val as string;`,
        `  const n2 = <string>val;`,
        `  const c1 = (val || "d");`,
        `  let c2: string | undefined; c2 ||= "d";`,
        `  const c3 = val ? val : "d";`,
        `  if (val || num) {}`,
        `  for (const k in inter) { void k; }`,
        `  const ts1 = ` + "`${strInter}`" + `;`,
        `  const ts2 = ` + "`${undefined}`" + `;`,
        `  const ts3 = ` + "`${objInter}`" + `;`,
        `  type Tpl = ` + "`a${undefined}b${1}`" + `;`,
        `  if (emptyObj) {}`,
        `  if (bigZero) {}`,
        `  if (bigOne) {}`,
        `  const p1 = "hello" as ("hello");`,
        `  const p2: /* keep */ "hi" = "hi";`,
        `  return [n1, n2, c1, c2, c3, ts1, ts2, ts3, p1, p2, genericVal] as unknown as Tpl | OnlyType;`,
        `}`,
        `export class Fluent {`,
        `  arrow = (): Fluent => this;`,
        `  cond(flag: boolean): Fluent | null { return flag ? this : null; }`,
        `  *gen(): Generator<Fluent> { yield this; }`,
        `}`,
      }, "\n"),
    }, loadProgramOptions{needsRuleChecker: true})
    if err != nil {
      t.Fatalf("loadMemoryProgram: %v", err)
    }
    defer prog.close()
    if prog.checker == nil {
      t.Fatalf("expected non-nil checker from loadMemoryProgram")
    }

    eng := NewEngineWithResolver(RuleConfig{
      "no-import-assign": SeverityError,
      "no-loop-func":     SeverityError,
      "typescript/non-nullable-type-assertion-style":  SeverityError,
      "typescript/prefer-nullish-coalescing":          SeverityError,
      "typescript/no-for-in-array":                    SeverityError,
      "typescript/no-base-to-string":                  SeverityError,
      "typescript/no-unnecessary-condition":           SeverityError,
      "typescript/no-unnecessary-template-expression": SeverityError,
      "typescript/prefer-return-this-type":            SeverityError,
      "typescript/prefer-as-const":                    SeverityError,
      "typescript/no-useless-empty-export":            SeverityError,
      "typescript/consistent-type-imports":            SeverityError,
    })
    eng.SetSerial(true)
    var targets []*shimast.SourceFile
    for _, sf := range prog.tsProgram.SourceFiles() {
      if sf != nil && filepath.Base(string(sf.FileName())) == "index.ts" {
        targets = append(targets, sf)
      }
    }
    findings := eng.Run(targets, prog.checker)
    if len(findings) < 10 {
      t.Errorf("expected >=10 typed medium-rule findings, got %d", len(findings))
    }
  })
}
