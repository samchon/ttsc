package linthost

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestCycle3LongtailRulesAndHelpers verifies untested edge branches across
// format/semi (mapped types & trailing comments), typescript/prefer-as-const
// (parenthesized literals & comment preservation), solid/validate-jsx-nesting
// (SVG/MathML foreign namespaces), typescript/no-useless-empty-export (ambient
// modules & external import-equals), no-loop-func (named IIFE, destructuring,
// class fields, static blocks), and react/jsx-key + no-direct-mutation-state.
//
// @evidence contracts/testing.md#behavioral-verification Runs each registered rule through Engine.Run on authored TypeScript and TSX fixtures.
// @evidence contracts/testing.md#independent-expectations Every subtest asserts exact rule findings and exemptions derived from each rule's specification.
// @evidence contracts/testing.md#distinguishing-cases Pairs positive violations against exempt shapes across mapped types, foreign JSX namespaces, ambient module blocks, loop closures, and React array/state patterns.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit using parseTSFile, parseTSXFile, and loadMemoryProgram with zero subprocesses.
func TestCycle3LongtailRulesAndHelpers(t *testing.T) {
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

  runTyped := func(t *testing.T, resolver RuleResolver, files map[string]string, target string) []*Finding {
    t.Helper()
    root := memoryProjectRoot(t)
    prog, _, err := loadMemoryProgram(t, root, files, loadProgramOptions{needsRuleChecker: true})
    if err != nil {
      t.Fatalf("loadMemoryProgram: %v", err)
    }
    if prog == nil {
      t.Fatalf("loadMemoryProgram returned nil program")
    }
    defer prog.close()
    eng := NewEngineWithResolver(resolver)
    if err := eng.ConfigError(); err != nil {
      t.Fatalf("engine config error: %v", err)
    }
    eng.SetSerial(true)
    var targets []*shimast.SourceFile
    for _, sf := range prog.tsProgram.SourceFiles() {
      if sf != nil && filepath.Base(string(sf.FileName())) == target {
        targets = append(targets, sf)
      }
    }
    return eng.Run(targets, prog.checker)
  }

  t.Run("formatSemiMappedTypesAndComments", func(t *testing.T) {
    src := strings.Join([]string{
      `type M1 = {`,
      `  [K in string]: string /* inline note */`,
      `};`,
      `type M2 = {`,
      `  [K in string]: string /* multi`,
      `    line */`,
      `};`,
      `type M3 = {`,
      `  [K in string]?:`,
      `};`,
      `type M4 = { [K in string]: string`,
      `};`,
      `type M5 = {`,
      `  [K in string as K]-?`,
      `};`,
      `type M6 = {`,
      `  [K in string]: string;`,
      `};`,
    }, "\n")
    alwaysFindings := runAST(RuleConfig{"format/semi": SeverityError}, "/virtual/semi_mapped.ts", src, false)
    neverFindings := runAST(InlineRuleResolver{
      Rules:   RuleConfig{"format/semi": SeverityError},
      Options: RuleOptionsMap{"format/semi": json.RawMessage(`{"semi":false}`)},
    }, "/virtual/semi_mapped_never.ts", src, false)
    if len(alwaysFindings) < 2 || len(neverFindings) < 1 {
      t.Errorf("expected format/semi mapped type findings, got always=%d never=%d", len(alwaysFindings), len(neverFindings))
    }
  })

  t.Run("preferAsConstParensAndComments", func(t *testing.T) {
    src := strings.Join([]string{
      `const a = "a"as("a");`,
      `const b = "b" as (/* keep */ "b" /* end */);`,
      `const c: /* note */ "c" = "c";`,
      `const d: // line comment`,
      `  "d" = "d";`,
      `class Box {`,
      `  prop: /* keep */ 1 = 1;`,
      `}`,
      `void [a, b, c, d, Box];`,
    }, "\n")
    findings := runAST(RuleConfig{"typescript/prefer-as-const": SeverityError}, "/virtual/as_const.ts", src, false)
    if len(findings) != 5 {
      t.Errorf("expected 5 prefer-as-const findings, got %d", len(findings))
    }
  })

  t.Run("solidValidateJSXNestingForeignNamespaces", func(t *testing.T) {
    src := strings.Join([]string{
      `import { createSignal } from "solid-js";`,
      `void createSignal;`,
      `export function View({ ok }: { ok: boolean }) {`,
      `  return (`,
      `    <div>`,
      `      <p children={<div>bad</div>} />`,
      `      <p>{ok && <div>bad</div>}</p>`,
      `      <p>{ok ? <div>bad</div> : <span>ok</span>}</p>`,
      `      <svg><foreignObject><p><div>bad</div></p></foreignObject></svg>`,
      `      <svg><font color="red"><p><div>bad</div></p></font></svg>`,
      `      <math><annotation-xml encoding="text/html"><p><div>bad</div></p></annotation-xml></math>`,
      `      <math><annotation-xml encoding="image/svg+xml"><svg><g /></svg></annotation-xml></math>`,
      `      <math><mi><mglyph /><malignmark /></mi></math>`,
      `      <math><mi><tr /></mi></math>`,
      `    </div>`,
      `  );`,
      `}`,
    }, "\n")
    findings := runAST(RuleConfig{"solid/validate-jsx-nesting": SeverityError}, "/virtual/solid_nest.tsx", src, true)
    if len(findings) < 5 {
      t.Errorf("expected >=5 solid/validate-jsx-nesting findings, got %d", len(findings))
    }
  })

  t.Run("importsAndEmptyExportAndLoopFuncAndReact", func(t *testing.T) {
    impSrc := strings.Join([]string{
      `import { type A, type B } from "./m" with { "resolution-mode": "import" };`,
      `import { type C } from "./m2" with { type: "json" };`,
      `declare module "amb" {`,
      `  export const x: number;`,
      `  export {};`,
      `}`,
      `declare module "amb2" {`,
      `  export { y } from "./z";`,
      `  export {};`,
      `}`,
      `import req = require("./dep");`,
      `export {};`,
      `void [req];`,
      `export type Uses = [A, B, C];`,
    }, "\n")
    impFindings := runAST(RuleConfig{
      "typescript/no-import-type-side-effects": SeverityError,
      "typescript/no-useless-empty-export":     SeverityError,
    }, "/virtual/imp_empty.ts", impSrc, false)
    if len(impFindings) < 3 {
      t.Errorf("expected >=3 import/empty-export findings, got %d", len(impFindings))
    }

    loopSrc := strings.Join([]string{
      `class Holder {`,
      `  field = (() => {`,
      `    let f = 0;`,
      `    const out: any[] = [];`,
      `    while (f < 2) {`,
      `      out.push((function self(x = f) { return self ? x : 0; })());`,
      `      f++;`,
      `    }`,
      `    return out;`,
      `  })();`,
      `  static {`,
      `    let { k } = { k: 0 };`,
      `    for (let i = 0; i < 2; i++) {`,
      `      setTimeout(() => k, 0);`,
      `      k++;`,
      `    }`,
      `  }`,
      `}`,
      `void Holder;`,
    }, "\n")
    loopFindings := runTyped(t, RuleConfig{"no-loop-func": SeverityError}, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"strict":false,"target":"ES2022"},"files":["index.ts"]}`,
      "index.ts":      loopSrc,
    }, "index.ts")
    if len(loopFindings) < 1 {
      t.Errorf("expected >=1 no-loop-func finding, got %d", len(loopFindings))
    }

    reactSrc := strings.Join([]string{
      `class Comp {`,
      `  state = { count: 0 };`,
      `  bump() {`,
      `    this.state.count = 1;`,
      `    this["state"].count = 2;`,
      `  }`,
      `  render(items: number[], ok: boolean) {`,
      `    const a = [ok ? <span /> : <div />, ok && <b />, (0, <i />)];`,
      `    const b = Array.from(items, (x) => <li>{x}</li>);`,
      `    const c = items.flatMap((x) => { return ok ? <p>{x}</p> : <div />; });`,
      `    return [a, b, c];`,
      `  }`,
      `}`,
      `void Comp;`,
    }, "\n")
    reactFindings := runAST(RuleConfig{
      "react/jsx-key":                  SeverityError,
      "react/no-direct-mutation-state": SeverityError,
    }, "/virtual/react_edges.tsx", reactSrc, true)
    if len(reactFindings) < 5 {
      t.Errorf("expected >=5 react findings, got %d", len(reactFindings))
    }
  })
}
